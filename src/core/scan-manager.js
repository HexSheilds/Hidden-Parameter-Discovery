import fs from 'node:fs/promises';
import path from 'node:path';
import { normalizeUrl, getDomainInfo } from './domain/domain-manager.js';
import { createScanStorage, updateScanMetadata } from './storage/scan-storage.js';
import { saveHttpResponse } from './storage/response-storage.js';
import { saveFindings } from './storage/finding-storage.js';
import { saveParameterSources } from './storage/parameter-source-storage.js';
import {
    savePendingCandidates,
    recordCandidateObservations
} from './storage/candidate-storage.js';
import { correlateParameters } from './correlation/pattern-correlator.js';
import { expandPatterns } from './correlation/pattern-expander.js';

import { extractHttpRequestDetailed } from '../extractors/http-request-extractor.js';

import {
    extractHtmlForms,
    extractHtmlLinks,
    extractHtmlSourceDetails
} from '../extractors/html-form-extractor.js';

import { extractHttpResponseDetailed } from '../extractors/http-response-extractor.js';
import { extractRedirectParameterDetails } from '../extractors/redirect-extractor.js';

import {
    extractJavaScript,
    extractJavaScriptSource,
    extractJavaScriptUrls,
    isApplicationJavaScript
} from '../extractors/javascript-extractor.js';

import { loadHttpConfig } from '../http/http-config.js';
import { HttpClient } from '../http/http-client.js';
import { runHeadlessAnalysis } from '../http/headless-browser.js';
import { sanitizeStoredUrl, sanitizeStoredText } from './storage/safe-url.js';

function createSourceRecords(names, source, testingLocation) {
    return names.map(name => ({
        name,
        source,
        testingLocations: [testingLocation]
    }));
}

export async function runScan(target, options = {}) {
    const headlessEnabled = options.headless === true;
    const url = normalizeUrl(target);
    const domainInfo = getDomainInfo(url);
    const storage = await createScanStorage(domainInfo, url.href);

    let client;

    console.log('\n========== SCAN STARTED ==========');
    console.log(`[DOMAIN] ${domainInfo.rootDomain}`);
    console.log(`[HOST]   ${domainInfo.hostname}`);
    console.log(`[TARGET] ${sanitizeStoredUrl(url.href)}`);

    try {
        const config = await loadHttpConfig();
        config.headers = {
            ...(config.headers || {}),
            ...(options.headers || {})
        };
        client = new HttpClient(config);

        console.log('[HTTP] Sending request...');

        const response = await client.request(url.href);

        await saveHttpResponse(storage.scanPath, response);

        const requestMethod = String(config.method || 'GET').toUpperCase();
        const requestHeaders = client.buildHeaders();

        const requestBody =
            requestMethod === 'GET' || requestMethod === 'HEAD'
                ? ''
                : config.body ?? '';

        const requestDetails = extractHttpRequestDetailed({
            url: url.href,
            method: requestMethod,
            headers: requestHeaders,
            body: requestBody
        }, config.extraction);

        const responseDetails = extractHttpResponseDetailed(response, config.extraction);

        // Intermediate redirect responses are also discovery sources.
        const redirectResponseDetails = (response.redirects || [])
            .flatMap(redirect => extractHttpResponseDetailed(redirect, config.extraction));

        const requestParameters = [
            ...new Set(requestDetails.map(item => item.name))
        ];

        const responseParameters = [
            ...new Set([
                ...responseDetails.map(item => item.name),
                ...redirectResponseDetails.map(item => item.name)
            ])
        ];

        const redirectParameterDetails = extractRedirectParameterDetails({
            originalUrl: url.href,
            finalUrl: sanitizeStoredUrl(response.url),
            headers: response.headers,
            redirects: response.redirects || []
        });

        const redirectParameters = [
            ...new Set(redirectParameterDetails.map(item => item.name))
        ];

        const contentTypeEntry = Object.entries(response.headers || {}).find(
            ([name]) => name.toLowerCase() === 'content-type'
        );

        const contentType = contentTypeEntry
            ? String(contentTypeEntry[1]).toLowerCase()
            : '';

        const isHtml =
            contentType.includes('text/html') ||
            contentType.includes('application/xhtml+xml');

        const htmlParameters = isHtml
            ? extractHtmlForms(response.body)
            : [];

        const htmlLinkParameters = isHtml
            ? extractHtmlLinks(response.body, response.url)
            : [];

        const htmlSourceDetails = isHtml
            ? extractHtmlSourceDetails(response.body)
            : {
                htmlAttributes: [],
                dataAttributes: [],
                metaParameters: []
            };

        const inlineJavaScriptParameters = isHtml
            ? extractJavaScript(response.body)
            : [];

        const scriptUrls = isHtml
            ? extractJavaScriptUrls(response.body, response.url)
            : [];

        const externalJavaScriptParameters = new Set();

        let externalScriptsFetched = 0;
        let externalScriptsAnalyzed = 0;
        let externalScriptsSkipped = 0;

        console.log(`[JAVASCRIPT] Candidate files: ${scriptUrls.length}`);

        for (const scriptUrl of scriptUrls) {
            try {
                console.log(`[JAVASCRIPT] Fetching: ${sanitizeStoredUrl(scriptUrl)}`);

                const scriptResponse = await client.request(scriptUrl, {
                    method: 'GET'
                });

                if (
                    scriptResponse.status < 200 ||
                    scriptResponse.status >= 300
                ) {
                    console.log(
                        `[JAVASCRIPT] HTTP ${scriptResponse.status}: skipped`
                    );
                    continue;
                }

                externalScriptsFetched++;

                if (!isApplicationJavaScript(scriptResponse.body)) {
                    externalScriptsSkipped++;
                    console.log('[JAVASCRIPT] Tracking script skipped');
                    continue;
                }

                externalScriptsAnalyzed++;

                const names = extractJavaScriptSource(scriptResponse.body);

                for (const name of names) {
                    externalJavaScriptParameters.add(name);
                }
            } catch (error) {
                console.log(`[JAVASCRIPT] Failed: ${sanitizeStoredText(error.message)}`);
            }
        }

        let headlessResult = null;

        if (headlessEnabled) {
            console.log('[HEADLESS] Launching Firefox and observing same-host traffic...');
            headlessResult = await runHeadlessAnalysis({
                url: url.href,
                config
            });
            console.log(
                `[HEADLESS] Requests: ${headlessResult.stats.capturedRequests}, ` +
                `responses: ${headlessResult.stats.capturedResponses}`
            );
        }

        const findings = [
            ...new Set([
                ...requestParameters,
                ...responseParameters,
                ...redirectParameters,
                ...htmlParameters,
                ...htmlLinkParameters,
                ...htmlSourceDetails.htmlAttributes,
                ...htmlSourceDetails.dataAttributes,
                ...htmlSourceDetails.metaParameters,
                ...inlineJavaScriptParameters,
                ...externalJavaScriptParameters,
                ...(headlessResult?.findings || [])
            ])
        ];

        const saved = await saveFindings(
            storage.hostPath,
            findings
        );

        // Correlation and expansion use only real parameters from this host.
        const realParametersContent = await fs.readFile(
            path.join(storage.hostPath, 'parameters.txt'),
            'utf8'
        );

        const realParameters = realParametersContent
            .split(/\r?\n/)
            .filter(Boolean);

        const correlation = correlateParameters(realParameters);
        const expansion = expandPatterns(correlation);

        const candidatesSaved = await savePendingCandidates(
            storage.hostPath,
            expansion.candidates
        );

        const sourceRecords = [
            ...requestDetails,
            ...responseDetails,
            ...redirectResponseDetails,

            ...redirectParameterDetails,

            ...createSourceRecords(
                htmlParameters,
                {
                    protocol: 'HTML',
                    direction: 'Response',
                    location: 'Form'
                },
                'Body'
            ),

            ...createSourceRecords(
                htmlLinkParameters,
                {
                    protocol: 'HTML',
                    direction: 'Response',
                    location: 'Link URL'
                },
                'Query'
            ),

            ...createSourceRecords(
                htmlSourceDetails.htmlAttributes,
                {
                    protocol: 'HTML',
                    direction: 'Response',
                    location: 'Page Source Attributes'
                },
                'HTML'
            ),

            ...createSourceRecords(
                htmlSourceDetails.dataAttributes,
                {
                    protocol: 'HTML',
                    direction: 'Response',
                    location: 'Data Attributes'
                },
                'HTML'
            ),

            ...createSourceRecords(
                htmlSourceDetails.metaParameters,
                {
                    protocol: 'HTML',
                    direction: 'Response',
                    location: 'Meta Tags'
                },
                'HTML'
            ),

            ...createSourceRecords(
                inlineJavaScriptParameters,
                {
                    protocol: 'JavaScript',
                    direction: 'Response',
                    location: 'Inline Script'
                },
                'JavaScript'
            ),

            ...createSourceRecords(
                [...externalJavaScriptParameters],
                {
                    protocol: 'JavaScript',
                    direction: 'Response',
                    location: 'External Script'
                },
                'JavaScript'
            ),

            ...(headlessResult?.sourceRecords || [])
        ];

        const sourceSaved = await saveParameterSources(
            storage.hostPath,
            sourceRecords
        );

        const candidateReconciliation = await recordCandidateObservations(
            storage.hostPath,
            sourceRecords
        );

        await updateScanMetadata(storage.scanPath, {
            status: 'completed',
            completedAt: new Date().toISOString(),
            httpStatus: response.status,
            finalUrl: sanitizeStoredUrl(response.url),
            redirectsCount: (response.redirects || []).length,
            findingsCount: findings.length,
            sourceRecordsCount: sourceRecords.length,
            headless: headlessEnabled ? headlessResult.stats : null
        });

        console.log('\n========== SCAN RESULT ==========');
        console.log(`[STATUS]              ${response.status}`);
        console.log(`[FINAL URL]           ${sanitizeStoredUrl(response.url)}`);
        console.log(`[REDIRECTED]          ${response.redirected}`);
        console.log(`[ATTEMPTS]            ${response.attempts}`);
        console.log(`[BODY SIZE]           ${Buffer.byteLength(response.body ?? '')} bytes`);
        console.log(`[HTTP REQUEST]        ${requestParameters.length}`);
        console.log(`[HTTP RESPONSE]       ${responseParameters.length}`);
        console.log(`[REDIRECT PARAMS]     ${redirectParameters.length}`);
        console.log(`[HTML FORMS]          ${htmlParameters.length}`);
        console.log(`[HTML LINKS]          ${htmlLinkParameters.length}`);
        console.log(`[HTML SOURCE ATTRS]   ${htmlSourceDetails.htmlAttributes.length}`);
        console.log(`[HTML DATA ATTRS]     ${htmlSourceDetails.dataAttributes.length}`);
        console.log(`[HTML META PARAMS]    ${htmlSourceDetails.metaParameters.length}`);
        console.log(`[INLINE JAVASCRIPT]   ${inlineJavaScriptParameters.length}`);
        console.log(`[EXTERNAL JS FILES]   ${externalScriptsFetched}/${scriptUrls.length}`);
        console.log(`[EXTERNAL JS ANALYZED] ${externalScriptsAnalyzed}`);
        console.log(`[EXTERNAL JS SKIPPED] ${externalScriptsSkipped}`);
        console.log(`[EXTERNAL JS PARAMS]  ${externalJavaScriptParameters.size}`);
        console.log(`[SCAN FINDINGS]       ${findings.length}`);
        console.log(`[HOST TOTAL]          ${saved.total}`);
        console.log(`[PENDING CANDIDATES] ${candidatesSaved.total}`);
        console.log(`[NEWLY DISCOVERED]    ${candidateReconciliation.newlyDiscovered}`);
        console.log(`[OBSERVATIONS ADDED]  ${candidateReconciliation.observed}`);
        if (headlessResult) {
            console.log(`[HEADLESS FINDINGS]   ${headlessResult.findings.length}`);
            console.log(`[HEADLESS REQUESTS]   ${headlessResult.stats.capturedRequests}`);
            console.log(`[HEADLESS RESPONSES]  ${headlessResult.stats.capturedResponses}`);
            console.log(`[HEADLESS FINAL URL]  ${sanitizeStoredUrl(headlessResult.stats.finalUrl)}`);
        }
        console.log(`[SOURCE RECORDS]      ${sourceSaved.total}`);
        console.log(`[PARAMETERS FILE]     ${saved.outputPath}`);
        console.log(`[SOURCES FILE]        ${sourceSaved.outputPath}`);
        console.log(`[SCAN OUTPUT]         ${storage.scanPath}`);
        console.log('=================================\n');

        return {
            success: true,
            storage,
            findings,
            sourceRecords,
            headless: headlessResult?.stats || null
        };
    } catch (error) {
        await updateScanMetadata(storage.scanPath, {
            status: 'failed',
            completedAt: new Date().toISOString(),
            error: error.message
        });

        throw error;
    } finally {
        if (client && typeof client.close === 'function') {
            await client.close();
        }
    }
}
