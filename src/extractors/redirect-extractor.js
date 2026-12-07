function addParameter(findings, name, source) {
    if (typeof name !== 'string' || name.length === 0) {
        return;
    }

    if (name.toUpperCase().startsWith('__VIEWSTATE')) {
        return;
    }

    if (!findings.has(name)) {
        findings.set(name, []);
    }

    const records = findings.get(name);

    const exists = records.some(record =>
        record.source.protocol === source.protocol &&
        record.source.direction === source.direction &&
        record.source.location === source.location &&
        record.source.redirectStatus === source.redirectStatus &&
        record.source.redirectUrl === source.redirectUrl
    );

    if (!exists) {
        records.push({
            name,
            source: { ...source },
            testingLocations: ['Query']
        });
    }
}

function extractNestedUrl(value, baseUrl, findings, source) {
    if (typeof value !== 'string' || !value.trim()) {
        return;
    }

    if (!/^(https?:\/\/|\/|\.\.?\/)/i.test(value)) {
        return;
    }

    try {
        const nestedUrl = new URL(value, baseUrl);

        for (const name of nestedUrl.searchParams.keys()) {
            addParameter(findings, name, source);
        }
    } catch {
        // Ignore invalid nested URLs.
    }
}

function extractUrlParameters(value, baseUrl, findings, source) {
    if (typeof value !== 'string' || !value.trim()) {
        return;
    }

    try {
        const url = new URL(value, baseUrl);

        for (const [name, parameterValue] of url.searchParams) {
            addParameter(findings, name, source);

            extractNestedUrl(
                parameterValue,
                url.origin,
                findings,
                source
            );
        }
    } catch {
        // Ignore invalid URLs.
    }
}

function getHeader(headers, headerName) {
    if (!headers || typeof headers !== 'object') {
        return undefined;
    }

    const entry = Object.entries(headers).find(
        ([name]) => name.toLowerCase() === headerName.toLowerCase()
    );

    return entry?.[1];
}

function sameUrl(first, second) {
    if (!first || !second) {
        return false;
    }

    try {
        return new URL(first).href === new URL(second).href;
    } catch {
        return first === second;
    }
}

/**
 * Extracts redirect-related parameter records with their actual
 * discovery source and testing location.
 *
 * The original request URL is intentionally handled by the normal
 * HTTP request extractor in scan-manager.
 */
export function extractRedirectParameterDetails({
    originalUrl,
    finalUrl,
    headers = {},
    redirects = []
} = {}) {
    const findings = new Map();

    for (const redirect of redirects) {
        if (!redirect || typeof redirect !== 'object') {
            continue;
        }

        const redirectUrl = redirect.url || originalUrl;
        const location =
            redirect.location ||
            getHeader(redirect.headers, 'location');

        if (!location) {
            continue;
        }

        extractUrlParameters(
            String(location),
            redirectUrl,
            findings,
            {
                protocol: 'HTTP',
                direction: 'Response',
                location: 'Redirect URL',
                redirectStatus: redirect.status,
                redirectUrl
            }
        );
    }

    // A final URL is a distinct discovery location only if the
    // request actually ended at a different URL.
    if (finalUrl && !sameUrl(originalUrl, finalUrl)) {
        extractUrlParameters(
            finalUrl,
            originalUrl || finalUrl,
            findings,
            {
                protocol: 'HTTP',
                direction: 'Response',
                location: 'Final URL'
            }
        );
    }

    // This also supports manual redirect mode, where no redirect
    // chain is followed and the final response itself contains Location.
    const finalLocation = getHeader(headers, 'location');

    if (finalLocation) {
        extractUrlParameters(
            String(finalLocation),
            finalUrl || originalUrl,
            findings,
            {
                protocol: 'HTTP',
                direction: 'Response',
                location: 'Redirect Location Header'
            }
        );
    }

    return [...findings.values()].flat();
}

/**
 * Backward-compatible names-only API.
 * Includes original URL parameters as older callers expect.
 */
export function extractRedirectParameters(options = {}) {
    const findings = new Map();

    if (options.originalUrl) {
        extractUrlParameters(
            options.originalUrl,
            options.originalUrl,
            findings,
            {
                protocol: 'HTTP',
                direction: 'Request',
                location: 'Redirect Source URL'
            }
        );
    }

    for (const item of extractRedirectParameterDetails(options)) {
        if (!findings.has(item.name)) {
            findings.set(item.name, true);
        }
    }

    return [...findings.keys()];
}
