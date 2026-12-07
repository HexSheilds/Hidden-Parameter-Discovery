function normalizeUrl(value) {
    let url;
    try { url = new URL(value); } catch { throw new Error('Invalid URL. Include http:// or https://'); }
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only HTTP and HTTPS are supported');
    return url;
}

function decodeXml(value) {
    return String(value)
        .replace(/&amp;/g, '&').replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>').replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'");
}

function normalizeHttpUrl(value, base) {
    try {
        const url = base ? new URL(value, base) : new URL(value);
        if (!['http:', 'https:'].includes(url.protocol)) return null;
        url.hash = '';
        return url.href;
    } catch { return null; }
}

export function parseUrlList(content) {
    const urls = new Set();
    for (const rawLine of String(content).split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const url = normalizeHttpUrl(line);
        if (!url) throw new Error(`Invalid URL in input list: ${line}`);
        urls.add(url);
    }
    if (urls.size === 0) throw new Error('URL input list contains no URLs');
    return [...urls];
}

export function parseBurpSitemap(content) {
    const xml = String(content);
    const urls = new Set();
    const values = [];

    for (const match of xml.matchAll(/<(?:url|loc)\b[^>]*>([\s\S]*?)<\/(?:url|loc)>/gi)) {
        values.push(match[1].replace(/^\s*<!\[CDATA\[/i, '').replace(/\]\]>\s*$/i, '').trim());
    }
    for (const match of xml.matchAll(/\b(?:href|url)\s*=\s*(["'])(https?:\/\/.*?)\1/gi)) {
        values.push(match[2]);
    }

    for (const raw of values) {
        const candidate = decodeXml(raw.trim());
        const url = normalizeHttpUrl(candidate);
        if (url) urls.add(url);
    }
    if (urls.size === 0) throw new Error('No HTTP or HTTPS URLs were found in the sitemap');
    return [...urls];
}

function parseHeaderBlock(lines) {
    const headers = [];
    for (const line of lines) {
        if (/^[ \t]/.test(line) && headers.length) {
            headers[headers.length - 1][1] += ` ${line.trim()}`;
            continue;
        }
        const separator = line.indexOf(':');
        if (separator <= 0) continue;
        headers.push([line.slice(0, separator).trim(), line.slice(separator + 1).trim()]);
    }
    return headers;
}

function parseHttpMessage(raw, kind) {
    const text = String(raw).replace(/^\uFEFF/, '');
    const separatorMatch = /\r?\n\r?\n/.exec(text);
    if (!separatorMatch) throw new Error(`Invalid raw HTTP ${kind}: header/body separator is missing`);
    const separator = separatorMatch.index;
    const headerText = text.slice(0, separator);
    const body = text.slice(separator + separatorMatch[0].length);
    const lines = headerText.split(/\r?\n/);
    const startLine = lines.shift()?.trim() || '';
    return { startLine, headers: parseHeaderBlock(lines), body };
}

export function parseRawHttpRequest(raw, explicitUrl) {
    const parsed = parseHttpMessage(raw, 'request');
    const match = parsed.startLine.match(/^([A-Z!#$%&'*+.^_`|~0-9-]+)\s+(\S+)\s+HTTP\/(\d(?:\.\d)?)$/i);
    if (!match) throw new Error('Invalid HTTP request line');
    const [, method, requestTarget] = match;
    const hostEntry = parsed.headers.find(([name]) => name.toLowerCase() === 'host');
    let url;
    try {
        const base = explicitUrl ? normalizeUrl(explicitUrl) : new URL(`http://${hostEntry?.[1] || ''}`);
        url = /^https?:\/\//i.test(requestTarget) ? new URL(requestTarget) : new URL(requestTarget, base);
    } catch {
        throw new Error('Raw HTTP request must include a valid Host header or absolute URL');
    }
    if (!hostEntry && !/^https?:\/\//i.test(requestTarget)) throw new Error('Raw HTTP request is missing the Host header');
    if (hostEntry) {
        let normalizedHost;
        try { normalizedHost = new URL(`${url.protocol}//${hostEntry[1]}`).host.toLowerCase(); }
        catch { throw new Error('Invalid Host header in raw HTTP request'); }
        if (normalizedHost !== url.host.toLowerCase()) throw new Error('Raw HTTP Host header does not match the supplied request URL');
    }
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only HTTP and HTTPS raw requests are supported');
    return { url: url.href, method: method.toUpperCase(), headers: parsed.headers, body: parsed.body };
}

export function parseRawHttpResponse(raw, url) {
    const parsed = parseHttpMessage(raw, 'response');
    const match = parsed.startLine.match(/^HTTP\/\d(?:\.\d)?\s+(\d{3})(?:\s+(.*))?$/i);
    if (!match) throw new Error('Invalid HTTP response status line');
    if (!url) throw new Error('A URL is required when importing a raw HTTP response');
    return {
        url: normalizeUrl(url).href,
        status: Number(match[1]),
        statusText: match[2] || '',
        headers: Object.fromEntries(parsed.headers),
        setCookie: parsed.headers.filter(([name]) => name.toLowerCase() === 'set-cookie').map(([, value]) => value),
        body: parsed.body,
        redirected: false,
        attempts: 0
    };
}
