const STANDARD_HEADERS = new Set([
    'accept-ranges', 'age', 'allow', 'cache-control', 'connection',
    'content-encoding', 'content-language', 'content-length',
    'content-location', 'content-range', 'content-type', 'date',
    'etag', 'expires', 'last-modified', 'link', 'location',
    'pragma', 'proxy-authenticate', 'retry-after', 'server',
    'trailer', 'transfer-encoding', 'upgrade', 'vary',
    'via', 'warning', 'www-authenticate',
    'access-control-allow-origin', 'access-control-allow-methods',
    'access-control-allow-headers', 'access-control-expose-headers',
    'access-control-max-age', 'access-control-allow-credentials',
    'strict-transport-security', 'content-security-policy',
    'content-security-policy-report-only', 'x-content-type-options',
    'x-frame-options', 'x-xss-protection', 'referrer-policy',
    'permissions-policy'
]);

function addFinding(findings, name, location, testingLocation, extra = {}) {
    if (typeof name !== 'string') return;

    const normalized = name.trim();

    if (!normalized || normalized.toUpperCase().startsWith('__VIEWSTATE')) {
        return;
    }

    const finding = {
        name: normalized,
        source: {
            protocol: 'HTTP',
            direction: 'Response',
            location,
            ...extra
        },
        testingLocations: [testingLocation]
    };

    const key = JSON.stringify(finding);

    if (!findings.has(key)) {
        findings.set(key, finding);
    }
}

function getHeaderEntries(headers) {
    if (!headers) return [];

    if (typeof headers.entries === 'function') {
        return [...headers.entries()];
    }

    if (Array.isArray(headers)) {
        return headers;
    }

    return Object.entries(headers);
}

function extractObjectKeys(
    value,
    findings,
    location,
    testingLocation = 'Body',
    extra = {}
) {
    if (Array.isArray(value)) {
        for (const item of value) {
            extractObjectKeys(
                item,
                findings,
                location,
                testingLocation,
                extra
            );
        }
        return;
    }

    if (!value || typeof value !== 'object') return;

    for (const [key, child] of Object.entries(value)) {
        addFinding(
            findings,
            key,
            location,
            testingLocation,
            extra
        );

        extractObjectKeys(
            child,
            findings,
            location,
            testingLocation,
            extra
        );
    }
}

function extractStructuredHeaderValue(value, findings, headerName, options) {
    if (typeof value !== 'string' || !value.trim()) return;

    const trimmed = value.trim();

    if (options.headerJsonKeys && (
        (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
        (trimmed.startsWith('[') && trimmed.endsWith(']'))
    )) {
        try {
            extractObjectKeys(
                JSON.parse(trimmed),
                findings,
                'Response Header Value',
                'Header',
                { headerName }
            );
            return;
        } catch {
            // Invalid JSON header values are ignored.
        }
    }

    if (!options.headerValuePairs) return;

    const pairPattern =
        /(?:^|[;,&\s])([A-Za-z_][\w.-]*)\s*=\s*("[^"]*"|'[^']*'|[^;,&\s]*)/g;

    let match;

    while ((match = pairPattern.exec(trimmed)) !== null) {
        addFinding(
            findings,
            match[1],
            'Response Header Value',
            'Header',
            { headerName }
        );
    }
}

function extractCookieName(cookie, findings) {
    if (typeof cookie !== 'string') return;

    const firstPart = cookie.split(';', 1)[0];
    const separator = firstPart.indexOf('=');

    if (separator <= 0) return;

    const name = firstPart.slice(0, separator).trim();

    addFinding(findings, name, 'Set-Cookie', 'Cookie');
}

function extractXmlNames(body, findings) {
    const elementPattern = /<([A-Za-z_][\w:.-]*)(?=[\s/>])/g;
    const attributePattern =
        /[\s]([A-Za-z_][\w:.-]*)\s*=\s*(?:"[^"]*"|'[^']*')/g;

    let match;

    while ((match = elementPattern.exec(body)) !== null) {
        addFinding(findings, match[1], 'XML Body', 'Body');
    }

    while ((match = attributePattern.exec(body)) !== null) {
        addFinding(findings, match[1], 'XML Body', 'Body');
    }
}

function extractTextPairs(body, findings) {
    const pairPattern =
        /(?:^|[&;,\s])([A-Za-z_][\w.-]*)\s*=\s*(?:\"[^\"]*\"|'[^']*'|[^&;,\s]*)/g;

    let match;

    while ((match = pairPattern.exec(body)) !== null) {
        addFinding(findings, match[1], 'Text Body', 'Body');
    }
}

export function extractHttpResponseDetailed(response, options = {}) {
    const extraction = {
        setCookieNames: false,
        headerNames: false,
        headerJsonKeys: false,
        headerValuePairs: false,
        ...options
    };
    const findings = new Map();
    const headers = getHeaderEntries(response?.headers);

    for (const [rawName, rawValue] of headers) {
        const name = String(rawName);
        const lowerName = name.toLowerCase();

        if (lowerName === 'set-cookie' || STANDARD_HEADERS.has(lowerName)) continue;

        const value = Array.isArray(rawValue)
            ? rawValue.join('; ')
            : String(rawValue ?? '');

        if (extraction.headerNames) {
            addFinding(findings, name, 'Response Header', 'Header', { headerName: name });
        }
        if (extraction.headerJsonKeys || extraction.headerValuePairs) {
            extractStructuredHeaderValue(value, findings, name, extraction);
        }
    }

    const setCookies = Array.isArray(response?.setCookie)
        ? response.setCookie
        : Array.isArray(response?.setCookies)
            ? response.setCookies
            : [];

    if (extraction.setCookieNames) {
        for (const cookie of setCookies) extractCookieName(cookie, findings);
    }

    if (extraction.setCookieNames && setCookies.length === 0) {
        const entry = headers.find(
            ([name]) => String(name).toLowerCase() === 'set-cookie'
        );

        if (entry) {
            const values = Array.isArray(entry[1])
                ? entry[1]
                : [String(entry[1])];

            for (const cookie of values) {
                extractCookieName(cookie, findings);
            }
        }
    }

    const contentTypeEntry = headers.find(
        ([name]) => String(name).toLowerCase() === 'content-type'
    );

    const contentType = contentTypeEntry
        ? String(contentTypeEntry[1]).toLowerCase()
        : '';

    const body = response?.body == null
        ? ''
        : String(response.body);

    if (!body) return [...findings.values()];

    if (
        contentType.includes('ndjson') ||
        contentType.includes('jsonl')
    ) {
        for (const line of body.split(/\r?\n/)) {
            if (!line.trim()) continue;

            try {
                extractObjectKeys(
                    JSON.parse(line),
                    findings,
                    'NDJSON Body',
                    'Body'
                );
            } catch {
                extractTextPairs(line, findings);
            }
        }
    } else if (
        contentType.includes('json') ||
        contentType.includes('+json')
    ) {
        try {
            extractObjectKeys(
                JSON.parse(body),
                findings,
                'JSON Body',
                'Body'
            );
        } catch {
            // Invalid JSON.
        }
    } else if (
        contentType.includes('xml') ||
        contentType.includes('+xml')
    ) {
        extractXmlNames(body, findings);
    } else if (
        contentType.includes('text/plain') ||
        contentType === ''
    ) {
        let parsedLines = 0;

        for (const line of body.split(/\r?\n/)) {
            if (!line.trim()) continue;

            try {
                extractObjectKeys(
                    JSON.parse(line),
                    findings,
                    'NDJSON Body'
                );
                parsedLines++;
            } catch {
                // Continue.
            }
        }

        if (parsedLines === 0) {
            extractTextPairs(body, findings);
        }
    }

    return [...findings.values()];
}

export function extractHttpResponse(response) {
    return [
        ...new Set(
            extractHttpResponseDetailed(response).map(item => item.name)
        )
    ];
}
