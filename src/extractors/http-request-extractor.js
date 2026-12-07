const STANDARD_HEADERS = new Set([
    'accept', 'accept-charset', 'accept-encoding', 'accept-language',
    'accept-ranges', 'access-control-request-headers',
    'access-control-request-method', 'authorization', 'cache-control',
    'connection', 'content-length', 'content-md5', 'content-type',
    'date', 'expect', 'forwarded', 'from', 'host', 'if-match',
    'if-modified-since', 'if-none-match', 'if-range', 'if-unmodified-since',
    'max-forwards', 'origin', 'pragma', 'proxy-authorization',
    'range', 'referer', 'te', 'trailer', 'transfer-encoding',
    'upgrade', 'user-agent', 'via', 'warning',
    'dnt', 'sec-fetch-dest', 'sec-fetch-mode', 'sec-fetch-site',
    'sec-fetch-user', 'sec-ch-ua', 'sec-ch-ua-mobile',
    'sec-ch-ua-platform'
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
            direction: 'Request',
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
        addFinding(findings, key, location, testingLocation, extra);

        extractObjectKeys(
            child,
            findings,
            location,
            testingLocation,
            extra
        );
    }
}

function extractCookieNames(value, findings) {
    if (typeof value !== 'string') return;

    for (const item of value.split(';')) {
        const separator = item.indexOf('=');

        if (separator <= 0) continue;

        const name = item.slice(0, separator).trim();

        addFinding(findings, name, 'Cookie', 'Cookie');
    }
}

function extractMultipart(body, contentType, findings) {
    const boundaryMatch = contentType.match(
        /boundary=(?:"([^"]+)"|([^;\s]+))/i
    );

    if (!boundaryMatch) return;

    const boundary = boundaryMatch[1] || boundaryMatch[2];

    for (const part of body.split(`--${boundary}`)) {
        const match = part.match(
            /content-disposition:[^\r\n]*\bname="((?:\\.|[^"])*)"/i
        );

        if (!match) continue;

        const name = match[1]
            .replace(/\\"/g, '"')
            .replace(/\\\\/g, '\\');

        addFinding(findings, name, 'Multipart Form', 'Body');
    }
}

function extractXmlNames(body, findings, location) {
    const elementPattern = /<([A-Za-z_][\w:.-]*)(?=[\s/>])/g;
    const attributePattern =
        /[\s]([A-Za-z_][\w:.-]*)\s*=\s*(?:"[^"]*"|'[^']*')/g;

    let match;

    while ((match = elementPattern.exec(body)) !== null) {
        addFinding(findings, match[1], location, 'Body');
    }

    while ((match = attributePattern.exec(body)) !== null) {
        addFinding(findings, match[1], location, 'Body');
    }
}

function extractGraphqlNames(body, findings) {
    const variablePattern = /\$([_A-Za-z][_0-9A-Za-z]*)\s*:/g;
    const argumentPattern =
        /([_A-Za-z][_0-9A-Za-z]*)\s*:\s*(?:\$[_A-Za-z]|"|'|-?\d|true\b|false\b|null\b)/g;

    let match;

    while ((match = variablePattern.exec(body)) !== null) {
        addFinding(findings, match[1], 'GraphQL Variable', 'Body');
    }

    while ((match = argumentPattern.exec(body)) !== null) {
        addFinding(findings, match[1], 'GraphQL Argument', 'Body');
    }
}

function extractTextPairs(body, findings, location = 'Text Body') {
    const pairPattern =
        /(?:^|[&;,\s])([A-Za-z_][\w.-]*)\s*=\s*(?:\"[^\"]*\"|'[^']*'|[^&;,\s]*)/g;

    let match;

    while ((match = pairPattern.exec(body)) !== null) {
        addFinding(findings, match[1], location, 'Body');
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
                'Request Header Value',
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
        addFinding(findings, match[1], 'Request Header Value', 'Header', { headerName });
    }
}

export function extractHttpRequestDetailed(request, options = {}) {
    const extraction = {
        cookieNames: false,
        headerNames: false,
        headerJsonKeys: false,
        headerValuePairs: false,
        ...options
    };
    const findings = new Map();

    if (!request?.url) return [];

    let url;

    try {
        url = new URL(request.url);
    } catch {
        return [];
    }

    for (const name of url.searchParams.keys()) {
        addFinding(findings, name, 'Query String', 'Query');
    }

    const headers = getHeaderEntries(request.headers);

    for (const [rawName, rawValue] of headers) {
        const name = String(rawName);
        const lowerName = name.toLowerCase();

        const value = Array.isArray(rawValue)
            ? rawValue.join('; ')
            : String(rawValue ?? '');

        if (lowerName === 'cookie') {
            if (extraction.cookieNames) extractCookieNames(value, findings);
            continue;
        }

        if (STANDARD_HEADERS.has(lowerName)) continue;

        if (extraction.headerNames) {
            addFinding(findings, name, 'Request Header', 'Header', { headerName: name });
        }
        if (extraction.headerJsonKeys || extraction.headerValuePairs) {
            extractStructuredHeaderValue(value, findings, name, extraction);
        }
    }

    const body = request.body == null ? '' : String(request.body);

    if (!body) return [...findings.values()];

    const contentTypeEntry = headers.find(
        ([name]) => String(name).toLowerCase() === 'content-type'
    );

    const rawContentType = contentTypeEntry
        ? String(contentTypeEntry[1])
        : '';

    const contentType = rawContentType.toLowerCase();

    if (contentType.includes('application/x-www-form-urlencoded')) {
        for (const name of new URLSearchParams(body).keys()) {
            addFinding(findings, name, 'URL-Encoded Body', 'Body');
        }
    } else if (contentType.includes('multipart/form-data')) {
        extractMultipart(body, rawContentType, findings);
    } else if (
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
                extractTextPairs(line, findings, 'NDJSON Body');
            }
        }
    } else if (
        contentType.includes('json') ||
        contentType.includes('+json')
    ) {
        try {
            const json = JSON.parse(body);

            extractObjectKeys(json, findings, 'JSON Body', 'JSON Body');

            if (json && typeof json.query === 'string') {
                extractGraphqlNames(json.query, findings);
            }
        } catch {
            // Invalid JSON.
        }
    } else if (
        contentType.includes('xml') ||
        contentType.includes('+xml')
    ) {
        extractXmlNames(body, findings, 'XML Body');
    } else if (contentType.includes('graphql')) {
        extractGraphqlNames(body, findings);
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

export function extractHttpRequest(request) {
    return [
        ...new Set(
            extractHttpRequestDetailed(request).map(item => item.name)
        )
    ];
}
