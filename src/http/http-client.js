import { Agent } from 'undici';

const MAX_REDIRECTS = 20;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function removeHeaders(headers, names) {
    for (const name of names) {
        for (const existing of Object.keys(headers)) {
            if (existing.toLowerCase() === name.toLowerCase()) {
                delete headers[existing];
            }
        }
    }
}

function getHeader(headers, name) {
    const entry = Object.entries(headers).find(
        ([key]) => key.toLowerCase() === name.toLowerCase()
    );

    return entry?.[1];
}

function responseHeadersToObject(headers) {
    const result = {};

    for (const [name, value] of headers.entries()) {
        result[name] = value;
    }

    return result;
}

function getSetCookieHeaders(headers) {
    if (typeof headers.getSetCookie === 'function') {
        return headers.getSetCookie();
    }

    const value = headers.get('set-cookie');
    return value ? [value] : [];
}

function normalizeRequestError(error, signal, timeoutMs) {
    if (
        signal?.aborted ||
        error?.name === 'AbortError' ||
        error?.name === 'TimeoutError'
    ) {
        return new Error(
            `HTTP request timed out after ${timeoutMs}ms`
        );
    }

    const errorCode = error?.cause?.code || error?.code || '';

    if (
        errorCode === 'CERT_HAS_EXPIRED' ||
        errorCode.startsWith('CERT_')
    ) {
        return new Error(
            `TLS certificate verification failed: ${error.message}. ` +
            'If you trust this target, set verifyTls to false in config/http.json.'
        );
    }

    return error;
}

function removeBodyHeaders(headers) {
    removeHeaders(headers, [
        'content-encoding',
        'content-language',
        'content-length',
        'content-location',
        'content-type',
        'transfer-encoding'
    ]);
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

export class HttpClient {
    constructor(config) {
        this.config = config;
        this.queue = Promise.resolve();
        this.lastRequestAt = 0;

        this.dispatcher = config.verifyTls === false
            ? new Agent({
                connect: {
                    rejectUnauthorized: false
                }
            })
            : undefined;
    }

    wait(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    async waitBeforeRequest() {
        const minimumInterval = Math.max(
            this.config.delayMs || 0,
            60000 / (this.config.requestsPerMinute || 30)
        );

        const elapsed = Date.now() - this.lastRequestAt;
        const remaining = minimumInterval - elapsed;

        if (remaining > 0) {
            await this.wait(remaining);
        }

        const randomDelay = this.config.randomDelayMs || 0;

        if (randomDelay > 0) {
            await this.wait(Math.floor(Math.random() * randomDelay));
        }

        this.lastRequestAt = Date.now();
    }

    getRetryDelay(response) {
        const retryAfter = response.headers.get('retry-after');

        if (!retryAfter) {
            return 1000;
        }

        const seconds = Number(retryAfter);

        if (Number.isFinite(seconds)) {
            return Math.max(0, seconds * 1000);
        }

        const retryDate = Date.parse(retryAfter);

        if (!Number.isNaN(retryDate)) {
            return Math.max(0, retryDate - Date.now());
        }

        return 1000;
    }

    buildHeaders(options = {}) {
        const headers = mergeHeadersCaseInsensitive(
            { 'User-Agent': this.config.userAgent },
            this.config.headers,
            options.headers
        );

        if (
            this.config.cookies &&
            !getHeader(headers, 'cookie')
        ) {
            headers.Cookie = this.config.cookies;
        }

        return headers;
    }

    getRequestBody(method, options) {
        if (method === 'GET' || method === 'HEAD') {
            return undefined;
        }

        if (options.body !== undefined) {
            return options.body;
        }

        return this.config.body;
    }

    async fetchHop(url, options, timeoutMs) {
        await this.waitBeforeRequest();

        const controller = new AbortController();

        const timeout = setTimeout(() => {
            controller.abort(
                new Error(`Request timeout after ${timeoutMs}ms`)
            );
        }, timeoutMs);

        try {
            const requestOptions = {
                method: options.method,
                headers: options.headers,
                redirect: 'manual',
                signal: controller.signal
            };

            if (options.body !== undefined) {
                requestOptions.body = options.body;
            }

            if (this.dispatcher) {
                requestOptions.dispatcher = this.dispatcher;
            }

            const response = await fetch(url, requestOptions);

            // The timeout intentionally remains active while the caller
            // consumes the response body.
            return {
                response,
                signal: controller.signal,
                cleanup: () => clearTimeout(timeout)
            };
        } catch (error) {
            clearTimeout(timeout);
            throw normalizeRequestError(
                error,
                controller.signal,
                timeoutMs
            );
        }
    }

    async execute(url, options = {}) {
        const initialMethod = String(
            options.method || this.config.method || 'GET'
        ).toUpperCase();

        const timeoutMs =
            options.timeoutMs || this.config.timeoutMs || 15000;

        const maxRetries =
            options.maxRetries ?? this.config.maxRetries ?? 0;

        const redirect =
            options.redirect || this.config.redirect || 'follow';

        if (!['follow', 'manual', 'error'].includes(redirect)) {
            throw new Error(`Invalid redirect mode: ${redirect}`);
        }

        const initialBody = this.getRequestBody(
            initialMethod,
            options
        );

        let lastError;

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            let currentUrl = new URL(url).href;
            let method = initialMethod;
            let body = initialBody;
            let headers = this.buildHeaders(options);

            const redirects = [];
            let retryRequest = false;
            let activeHop = null;

            try {
                for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
                    activeHop = await this.fetchHop(
                        currentUrl,
                        {
                            method,
                            body,
                            headers
                        },
                        timeoutMs
                    );

                    const response = activeHop.response;

                    if (
                        (response.status === 429 ||
                            response.status === 503) &&
                        attempt < maxRetries
                    ) {
                        const retryDelay = this.getRetryDelay(response);

                        await response.arrayBuffer();

                        activeHop.cleanup();
                        activeHop = null;

                        await this.wait(retryDelay);

                        retryRequest = true;
                        break;
                    }

                    const location = response.headers.get('location');

                    const isRedirect =
                        REDIRECT_STATUSES.has(response.status) &&
                        Boolean(location);

                    if (isRedirect && redirect === 'error') {
                        await response.arrayBuffer();

                        activeHop.cleanup();
                        activeHop = null;

                        const error = new Error(
                            `Redirect encountered but redirect mode is "error": ${currentUrl}`
                        );

                        error.nonRetryable = true;
                        throw error;
                    }

                    if (isRedirect && redirect === 'follow') {
                        if (hop === MAX_REDIRECTS) {
                            await response.arrayBuffer();

                            activeHop.cleanup();
                            activeHop = null;

                            const error = new Error(
                                `Maximum redirect limit (${MAX_REDIRECTS}) exceeded`
                            );

                            error.nonRetryable = true;
                            throw error;
                        }

                        let nextUrl;

                        try {
                            nextUrl = new URL(location, currentUrl);
                        } catch {
                            await response.arrayBuffer();

                            activeHop.cleanup();
                            activeHop = null;

                            const error = new Error(
                                `Invalid redirect Location header: ${location}`
                            );

                            error.nonRetryable = true;
                            throw error;
                        }

                        if (
                            nextUrl.protocol !== 'http:' &&
                            nextUrl.protocol !== 'https:'
                        ) {
                            await response.arrayBuffer();

                            activeHop.cleanup();
                            activeHop = null;

                            const error = new Error(
                                `Unsupported redirect protocol: ${nextUrl.protocol}`
                            );

                            error.nonRetryable = true;
                            throw error;
                        }

                        // Preserve intermediate response headers and
                        // Set-Cookie values for discovery and provenance.
                        redirects.push({
                            url: currentUrl,
                            status: response.status,
                            statusText: response.statusText,
                            location,
                            headers: responseHeadersToObject(response.headers),
                            setCookie: getSetCookieHeaders(response.headers)
                        });

                        await response.arrayBuffer();

                        activeHop.cleanup();
                        activeHop = null;

                        const previousUrl = new URL(currentUrl);

                        if (previousUrl.origin !== nextUrl.origin) {
                            removeHeaders(headers, [
                                'authorization',
                                'proxy-authorization',
                                'cookie'
                            ]);
                        }

                        if (
                            response.status === 303 &&
                            method !== 'GET' &&
                            method !== 'HEAD'
                        ) {
                            method = 'GET';
                            body = undefined;
                            removeBodyHeaders(headers);
                        } else if (
                            (response.status === 301 ||
                                response.status === 302) &&
                            method === 'POST'
                        ) {
                            method = 'GET';
                            body = undefined;
                            removeBodyHeaders(headers);
                        }

                        currentUrl = nextUrl.href;
                        continue;
                    }

                    const bodyText = await response.text();

                    const responseHeaders =
                        responseHeadersToObject(response.headers);

                    const setCookie =
                        getSetCookieHeaders(response.headers);

                    activeHop.cleanup();
                    activeHop = null;

                    return {
                        status: response.status,
                        statusText: response.statusText,
                        url: currentUrl,
                        redirected: redirects.length > 0,
                        redirects,
                        headers: responseHeaders,
                        setCookie,
                        body: bodyText,
                        attempts: attempt + 1
                    };
                }

                if (retryRequest) {
                    continue;
                }

                throw new Error('HTTP redirect processing failed');
            } catch (error) {
                const wasAborted = activeHop?.signal.aborted;

                activeHop?.cleanup();
                activeHop = null;

                lastError = wasAborted
                    ? new Error(
                        `HTTP request timed out after ${timeoutMs}ms`
                    )
                    : error;

                if (error.nonRetryable) {
                    throw error;
                }

                if (attempt < maxRetries) {
                    await this.wait(1000);
                    continue;
                }
            }
        }

        throw lastError || new Error('HTTP request failed');
    }

    request(url, options = {}) {
        const task = this.queue.then(
            () => this.execute(url, options)
        );

        this.queue = task.catch(() => {});

        return task;
    }

    async close() {
        await this.queue;

        if (this.dispatcher) {
            await this.dispatcher.close();
        }
    }
}
