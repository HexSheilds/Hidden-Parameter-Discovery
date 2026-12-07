import { extractHttpRequestDetailed } from '../extractors/http-request-extractor.js';
import { extractHttpResponseDetailed } from '../extractors/http-response-extractor.js';
import {
    extractHtmlForms,
    extractHtmlLinks,
    extractHtmlSourceDetails
} from '../extractors/html-form-extractor.js';
import {
    extractJavaScript,
    extractJavaScriptSource,
    isApplicationJavaScript,
    isAnalyzableJavaScriptUrl
} from '../extractors/javascript-extractor.js';

const MAX_INSPECTED_RESPONSE_BYTES = 2 * 1024 * 1024;
const NETWORK_IDLE_TIMEOUT_MS = 2500;
const MAX_CAPTURED_REQUESTS = 500;

function isHttpUrl(value) {
    try {
        const url = new URL(value);
        return url.protocol === 'http:' || url.protocol === 'https:';
    } catch {
        return false;
    }
}

function isTargetHost(value, targetHostname) {
    if (!isHttpUrl(value)) return false;

    try {
        return new URL(value).hostname.toLowerCase() ===
            targetHostname.toLowerCase();
    } catch {
        return false;
    }
}

function sourcePath(value) {
    try {
        const url = new URL(value);
        return `${url.origin}${url.pathname}`;
    } catch {
        return '';
    }
}

function toSourceRecords(details, protocol, context = {}) {
    return details.map(item => ({
        ...item,
        source: {
            ...item.source,
            protocol,
            ...context
        }
    }));
}

function createHtmlSourceRecords(names, location, testingLocation) {
    return names.map(name => ({
        name,
        source: {
            protocol: 'Headless HTML',
            direction: 'Response',
            location
        },
        testingLocations: [testingLocation]
    }));
}

function createJavaScriptSourceRecords(names, location) {
    return names.map(name => ({
        name,
        source: {
            protocol: 'Headless JavaScript',
            direction: 'Response',
            location
        },
        testingLocations: ['JavaScript']
    }));
}

function getContentType(headers) {
    const entry = Object.entries(headers || {}).find(
        ([name]) => name.toLowerCase() === 'content-type'
    );
    return entry ? String(entry[1]).toLowerCase() : '';
}

function isInspectableContentType(contentType) {
    return /(?:json|xml|javascript|ecmascript|text\/|x-www-form-urlencoded)/i
        .test(contentType);
}

function mergeHeadersCaseInsensitive(...sources) {
    const merged = new Map();
    for (const source of sources) {
        for (const [name, value] of Object.entries(source || {})) {
            const existing = [...merged.keys()].find(key => key.toLowerCase() === name.toLowerCase());
            if (existing) merged.delete(existing);
            merged.set(name, value);
        }
    }
    return Object.fromEntries(merged);
}

function buildBrowserHeaders(config) {
    const headers = mergeHeadersCaseInsensitive(config.headers || {});

    for (const name of Object.keys(headers)) {
        if (name.toLowerCase() === 'cookie' || name.toLowerCase() === 'user-agent') {
            delete headers[name];
        }
    }

    return headers;
}

function parseCookieHeader(value) {
    if (typeof value !== 'string' || !value.trim()) return [];

    const ignoredAttributes = new Set([
        'path', 'domain', 'expires', 'max-age', 'secure',
        'httponly', 'samesite'
    ]);

    return value.split(';').flatMap(part => {
        const separator = part.indexOf('=');
        if (separator <= 0) return [];

        const name = part.slice(0, separator).trim();
        const cookieValue = part.slice(separator + 1).trim();

        if (!name || ignoredAttributes.has(name.toLowerCase())) return [];
        return [{ name, value: cookieValue }];
    });
}

function wait(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function continueTargetRequest(route, config) {
    const headers = mergeHeadersCaseInsensitive(
        await route.request().allHeaders(),
        buildBrowserHeaders(config)
    );

    if (config.userAgent) headers['user-agent'] = config.userAgent;
    await route.continue({ headers });
}

function createRequestGate(config) {
    let queue = Promise.resolve();
    let lastRequestAt = 0;

    const gate = route => {
        const task = queue.then(async () => {
            const minimumInterval = Math.max(
                config.delayMs || 0,
                60000 / (config.requestsPerMinute || 30)
            );
            const elapsed = Date.now() - lastRequestAt;
            const remaining = minimumInterval - elapsed;

            if (remaining > 0) await wait(remaining);

            const randomDelay = config.randomDelayMs || 0;
            if (randomDelay > 0) {
                await wait(Math.floor(Math.random() * randomDelay));
            }

            lastRequestAt = Date.now();
            await continueTargetRequest(route, config);
        });

        queue = task.catch(() => {});
        return task;
    };

    gate.flush = () => queue;
    return gate;
}

async function getRequestHeaders(request) {
    try {
        if (typeof request.allHeaders === 'function') {
            return await request.allHeaders();
        }
        return await request.headers();
    } catch {
        return {};
    }
}

async function getResponseHeaders(response) {
    try {
        if (typeof response.allHeaders === 'function') {
            return await response.allHeaders();
        }
        return await response.headers();
    } catch {
        return {};
    }
}

async function inspectResponseBody(response, contentType) {
    if (!isInspectableContentType(contentType)) return '';

    try {
        const headers = await getResponseHeaders(response);
        const length = Number(headers['content-length']);

        if (Number.isFinite(length) && length > MAX_INSPECTED_RESPONSE_BYTES) {
            return '';
        }

        const body = await response.text();
        if (Buffer.byteLength(body, 'utf8') > MAX_INSPECTED_RESPONSE_BYTES) {
            return '';
        }
        return body;
    } catch {
        return '';
    }
}

/**
 * Run a read-only Firefox browser pass and return parameter findings plus provenance.
 * `browserType` is injectable to keep this module testable without a real browser.
 */
export async function runHeadlessAnalysis({ url, config, browserType }) {
    if (!url || !config) {
        throw new TypeError('Headless analysis requires a URL and HTTP config');
    }

    let playwrightFirefox = browserType;

    if (!playwrightFirefox) {
        try {
            ({ firefox: playwrightFirefox } = await import('playwright'));
        } catch {
            throw new Error(
                'Headless mode requires Playwright. Run: npm install --no-save playwright && npx playwright install firefox'
            );
        }
    }

    const target = new URL(url);
    const browser = await playwrightFirefox.launch({ headless: true });
    let context;

    const sourceRecords = [];
    const findings = new Set();
    const pendingTasks = [];
    const seenRequests = new WeakSet();
    let capturedRequests = 0;
    let capturedResponses = 0;
    let skippedExternalHost = 0;
    let javascriptResponses = 0;

    const addRecords = records => {
        for (const record of records) {
            if (!record?.name) continue;
            findings.add(record.name);
            sourceRecords.push(record);
        }
    };

    try {
        context = await browser.newContext({
            userAgent: config.userAgent,
            ignoreHTTPSErrors: config.verifyTls === false
        });

        const cookieHeader = Object.entries(config.headers || {}).find(
            ([name]) => name.toLowerCase() === 'cookie'
        )?.[1] || config.cookies;
        const cookies = parseCookieHeader(cookieHeader).map(cookie => ({
            ...cookie,
            url: target.origin
        }));
        if (cookies.length > 0) {
            await context.addCookies(cookies);
        }

        const page = await context.newPage();
        const gateRequest = createRequestGate(config);
        await page.route('**/*', async route => {
            if (!isTargetHost(route.request().url(), target.hostname)) {
                await route.continue();
                return;
            }

            const resourceType = route.request().resourceType();
            if (resourceType === 'xhr' || resourceType === 'fetch') {
                await gateRequest(route);
            } else {
                await continueTargetRequest(route, config);
            }
        });
        page.setDefaultNavigationTimeout(config.timeoutMs || 15000);
        page.setDefaultTimeout(config.timeoutMs || 15000);

        page.on('request', request => {
            if (!isTargetHost(request.url(), target.hostname)) {
                skippedExternalHost++;
                return;
            }
            if (seenRequests.has(request)) return;
            seenRequests.add(request);

            if (capturedRequests >= MAX_CAPTURED_REQUESTS) return;
            capturedRequests++;

            const task = (async () => {
                const headers = await getRequestHeaders(request);
                const requestUrl = request.url();
                const requestMethod = request.method();
                const details = extractHttpRequestDetailed({
                    url: requestUrl,
                    method: requestMethod,
                    headers,
                    body: request.postData() || ''
                }, config.extraction);
                addRecords(toSourceRecords(details, 'Headless HTTP', {
                    requestUrl: sourcePath(requestUrl),
                    requestMethod,
                    resourceType: typeof request.resourceType === 'function'
                        ? request.resourceType()
                        : 'unknown'
                }));
            })();
            pendingTasks.push(task);
        });

        page.on('response', response => {
            if (!isTargetHost(response.url(), target.hostname)) return;

            const task = (async () => {
                const headers = await getResponseHeaders(response);
                const contentType = getContentType(headers);
                const body = await inspectResponseBody(response, contentType);
                let setCookie = headers['set-cookie']
                    ? (Array.isArray(headers['set-cookie'])
                        ? headers['set-cookie']
                        : [headers['set-cookie']])
                    : [];

                try {
                    if (typeof response.headersArray === 'function') {
                        const headerArray = await response.headersArray();
                        const separateCookies = headerArray
                            .filter(header => header.name.toLowerCase() === 'set-cookie')
                            .map(header => header.value);
                        if (separateCookies.length > 0) setCookie = separateCookies;
                    }
                } catch {
                    // Fall back to the combined header representation.
                }

                const details = extractHttpResponseDetailed({
                    headers,
                    setCookie,
                    body
                }, config.extraction);
                addRecords(toSourceRecords(details, 'Headless HTTP', {
                    responseUrl: sourcePath(response.url()),
                    responseStatus: typeof response.status === 'function'
                        ? response.status()
                        : null
                }));
                capturedResponses++;

                if (/(?:text\/html|application\/xhtml\+xml)/i.test(contentType) && body) {
                    const htmlForms = extractHtmlForms(body);
                    const htmlLinks = extractHtmlLinks(body, response.url());
                    const htmlDetails = extractHtmlSourceDetails(body);
                    const inlineNames = extractJavaScript(body);

                    addRecords(createHtmlSourceRecords(
                        htmlForms,
                        'Network HTML Forms',
                        'Body'
                    ));
                    addRecords(createHtmlSourceRecords(
                        htmlLinks,
                        'Network HTML Links',
                        'Query'
                    ));
                    addRecords(createHtmlSourceRecords(
                        htmlDetails.htmlAttributes,
                        'Network HTML Form Attributes',
                        'HTML'
                    ));
                    addRecords(createHtmlSourceRecords(
                        htmlDetails.dataAttributes,
                        'Network HTML Data Attributes',
                        'HTML'
                    ));
                    addRecords(createHtmlSourceRecords(
                        htmlDetails.metaParameters,
                        'Network HTML Meta Tags',
                        'HTML'
                    ));
                    addRecords(createJavaScriptSourceRecords(
                        inlineNames,
                        'Network HTML Inline Script'
                    ));
                }

                if (
                    /(?:javascript|ecmascript)/i.test(contentType) &&
                    isAnalyzableJavaScriptUrl(response.url()) &&
                    body &&
                    isApplicationJavaScript(body)
                ) {
                    const names = extractJavaScriptSource(body);
                    addRecords(createJavaScriptSourceRecords(
                        names,
                        'Network Script Response'
                    ));
                    javascriptResponses++;
                }
            })();
            pendingTasks.push(task);
        });

        const navigationResponse = await page.goto(url, {
            waitUntil: 'domcontentloaded',
            timeout: config.timeoutMs || 15000
        });

        // Allow ordinary client-side rendering and short API calls to settle.
        try {
            await page.waitForLoadState('networkidle', {
                timeout: NETWORK_IDLE_TIMEOUT_MS
            });
        } catch {
            // Long polling and analytics must not block discovery indefinitely.
        }

        await gateRequest.flush();
        try {
            await page.waitForLoadState('networkidle', {
                timeout: NETWORK_IDLE_TIMEOUT_MS
            });
        } catch {
            // Some applications keep background requests active.
        }
        await Promise.allSettled(pendingTasks);

        const finalUrl = page.url();
        const renderedHtml = isTargetHost(finalUrl, target.hostname)
            ? await page.content()
            : '';
        const forms = extractHtmlForms(renderedHtml);
        const links = extractHtmlLinks(renderedHtml, page.url());
        const htmlDetails = extractHtmlSourceDetails(renderedHtml);
        const inlineJavaScript = extractJavaScript(renderedHtml);

        addRecords(createHtmlSourceRecords(forms, 'Rendered DOM Forms', 'Body'));
        addRecords(createHtmlSourceRecords(links, 'Rendered DOM Links', 'Query'));
        addRecords(createHtmlSourceRecords(
            htmlDetails.htmlAttributes,
            'Rendered DOM Form Attributes',
            'HTML'
        ));
        addRecords(createHtmlSourceRecords(
            htmlDetails.dataAttributes,
            'Rendered DOM Data Attributes',
            'HTML'
        ));
        addRecords(createHtmlSourceRecords(
            htmlDetails.metaParameters,
            'Rendered DOM Meta Tags',
            'HTML'
        ));
        addRecords(createJavaScriptSourceRecords(
            inlineJavaScript,
            'Rendered DOM Inline Script'
        ));

        return {
            findings: [...findings],
            sourceRecords,
            stats: {
                navigationStatus: navigationResponse?.status?.() ?? null,
                finalUrl,
                capturedRequests,
                capturedResponses,
                skippedExternalHost,
                javascriptResponses,
                renderedHtmlBytes: Buffer.byteLength(renderedHtml, 'utf8')
            }
        };
    } finally {
        if (context) {
            try {
                await context.close();
            } catch {
                // Continue to close the browser process.
            }
        }
        try {
            await browser.close();
        } catch {
            // Preserve the original scan error if browser shutdown also fails.
        }
    }
}
