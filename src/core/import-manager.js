import fs from 'node:fs/promises';
import path from 'node:path';
import { normalizeUrl, getDomainInfo } from './domain/domain-manager.js';
import { parseUrlList, parseBurpSitemap, parseRawHttpRequest, parseRawHttpResponse } from './import-parsers.js';
import { createScanStorage, updateScanMetadata } from './storage/scan-storage.js';
import { saveFindings } from './storage/finding-storage.js';
import { saveParameterSources } from './storage/parameter-source-storage.js';
import { savePendingCandidates, recordCandidateObservations } from './storage/candidate-storage.js';
import { correlateParameters } from './correlation/pattern-correlator.js';
import { expandPatterns } from './correlation/pattern-expander.js';
import { extractHttpRequestDetailed } from '../extractors/http-request-extractor.js';
import { extractHttpResponseDetailed } from '../extractors/http-response-extractor.js';
import { extractRedirectParameterDetails } from '../extractors/redirect-extractor.js';
import { extractHtmlForms, extractHtmlLinks, extractHtmlSourceDetails } from '../extractors/html-form-extractor.js';
import { extractJavaScript, extractJavaScriptSource, isApplicationJavaScript } from '../extractors/javascript-extractor.js';
import { loadHttpConfig } from '../http/http-config.js';

const MAX_IMPORT_BYTES = 10 * 1024 * 1024;

function getContentType(headers = {}) {
    const entry = Object.entries(headers).find(([name]) => name.toLowerCase() === 'content-type');
    return entry ? String(entry[1]).toLowerCase() : '';
}

function createHtmlRecords(names, protocol, location, testingLocation) {
    return names.map(name => ({ name, source: { protocol, direction: 'Response', location }, testingLocations: [testingLocation] }));
}

export function extractOfflineResponseRecords(response, extraction = {}) {
    const records = extractHttpResponseDetailed(response, extraction).map(record => ({
        ...record,
        source: { ...record.source, protocol: 'Offline HTTP Response', responseUrl: safeSourceUrl(response.url), responseStatus: response.status }
    }));
    const redirectRecords = extractRedirectParameterDetails({
        originalUrl: response.url,
        finalUrl: response.url,
        headers: response.headers || {},
        redirects: []
    }).map(record => ({
        ...record,
        source: { ...record.source, protocol: 'Offline HTTP Response' }
    }));
    records.push(...redirectRecords);
    const contentType = getContentType(response.headers);
    const body = String(response.body || '');
    if (/(?:text\/html|application\/xhtml\+xml)/i.test(contentType) || /<html\b|<form\b/i.test(body.slice(0, 2048))) {
        records.push(...createHtmlRecords(extractHtmlForms(body), 'Offline HTML', 'Form', 'Body'));
        records.push(...createHtmlRecords(extractHtmlLinks(body, response.url), 'Offline HTML', 'Link URL', 'Query'));
        const details = extractHtmlSourceDetails(body);
        records.push(...createHtmlRecords(details.htmlAttributes, 'Offline HTML', 'Page Source Attributes', 'HTML'));
        records.push(...createHtmlRecords(details.dataAttributes, 'Offline HTML', 'Data Attributes', 'HTML'));
        records.push(...createHtmlRecords(details.metaParameters, 'Offline HTML', 'Meta Tags', 'HTML'));
        records.push(...createHtmlRecords(extractJavaScript(body), 'Offline JavaScript', 'Inline Script', 'JavaScript'));
    } else if (/(?:javascript|ecmascript)/i.test(contentType) && isApplicationJavaScript(body)) {
        records.push(...createHtmlRecords(extractJavaScriptSource(body), 'Offline JavaScript', 'Script Body', 'JavaScript'));
    }
    return records;
}

function safeSourceUrl(value) {
    try {
        const url = new URL(value);
        url.username = '';
        url.password = '';
        for (const key of [...url.searchParams.keys()]) {
            if (/token|secret|password|auth|session|key/i.test(key)) url.searchParams.set(key, '[REDACTED]');
        }
        return `${url.origin}${url.pathname}`;
    } catch { return ''; }
}

async function persistImported(target, records, importType) {
    const url = normalizeUrl(target);
    const safeTarget = safeSourceUrl(url.href);
    const storageUrl = normalizeUrl(safeTarget);
    const storage = await createScanStorage(getDomainInfo(storageUrl), storageUrl.href);
    const findings = [...new Set(records.map(record => record.name).filter(Boolean))];
    const saved = await saveFindings(storage.hostPath, findings);
    const sourceSaved = await saveParameterSources(storage.hostPath, records);
    const reconciliation = await recordCandidateObservations(storage.hostPath, records);
    const allReal = (await fs.readFile(saved.outputPath, 'utf8')).split(/\r?\n/).filter(Boolean);
    const correlation = correlateParameters(allReal);
    const expansion = expandPatterns(correlation);
    const candidates = await savePendingCandidates(storage.hostPath, expansion.candidates);
    await updateScanMetadata(storage.scanPath, {
        status: 'completed', completedAt: new Date().toISOString(), importType,
        findingsCount: findings.length, sourceRecordsCount: records.length,
        imported: true
    });
    return { storage, findings, sourceRecords: records, saved, sourceSaved, reconciliation, candidates };
}

export async function analyzeRawRequestFile(filePath, explicitUrl) {
    const stat = await fs.stat(filePath);
    if (!stat.isFile() || stat.size > MAX_IMPORT_BYTES) throw new Error('Raw request file must be a regular file no larger than 10 MB');
    const request = parseRawHttpRequest(await fs.readFile(filePath, 'utf8'), explicitUrl);
    const config = await loadHttpConfig();
    const records = extractHttpRequestDetailed(request, config.extraction).map(record => ({
        ...record,
        source: { ...record.source, protocol: 'Imported HTTP Request', requestUrl: safeSourceUrl(request.url), requestMethod: request.method }
    }));
    return persistImported(request.url, records, 'raw-http-request');
}

async function loadOfflineResponse(inputPath, explicitUrl) {
    const stat = await fs.stat(inputPath);
    if (stat.isDirectory()) {
        const metadataPath = path.join(inputPath, 'http-response.json');
        const bodyPath = path.join(inputPath, 'response-body.txt');
        const infoPath = path.join(inputPath, 'scan-info.json');
        const [metadataRaw, body] = await Promise.all([fs.readFile(metadataPath, 'utf8'), fs.readFile(bodyPath, 'utf8')]);
        const metadata = JSON.parse(metadataRaw);
        let info = {};
        try { info = JSON.parse(await fs.readFile(infoPath, 'utf8')); } catch { /* optional */ }
        const url = explicitUrl || metadata.url || info.finalUrl || info.targetUrl;
        if (!url) throw new Error('Saved scan does not contain a response URL; provide --url');
        return { ...metadata, url: normalizeUrl(url).href, body };
    }
    if (!stat.isFile() || stat.size > MAX_IMPORT_BYTES) throw new Error('Offline response must be a regular file or saved scan directory (maximum 10 MB)');
    const raw = await fs.readFile(inputPath, 'utf8');
    return parseRawHttpResponse(raw, explicitUrl);
}

export async function analyzeOfflineInput(inputPath, explicitUrl) {
    const response = await loadOfflineResponse(inputPath, explicitUrl);
    const config = await loadHttpConfig();
    const records = extractOfflineResponseRecords(response, config.extraction);
    return persistImported(response.url, records, 'offline-http-response');
}

export async function readUrlInputFile(filePath, kind = 'urls') {
    const stat = await fs.stat(filePath);
    if (!stat.isFile() || stat.size > MAX_IMPORT_BYTES) throw new Error('Input file must be a regular file no larger than 10 MB');
    const content = await fs.readFile(filePath, 'utf8');
    return kind === 'burp-sitemap' ? parseBurpSitemap(content) : parseUrlList(content);
}
