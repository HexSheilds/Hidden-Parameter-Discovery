import fs from 'node:fs/promises';
import path from 'node:path';
import { sanitizeStoredUrl } from './safe-url.js';

const REDACTED = '[REDACTED]';

const SENSITIVE_NAME =
    /(?:token|secret|password|passwd|authorization|api[-_]?key|access[-_]?key|private[-_]?key|client[-_]?secret|session(?:[-_]?id)?|credential|jwt)/i;

function isSensitiveName(name) {
    return SENSITIVE_NAME.test(String(name));
}

function redactCookieHeader(value, setCookie = false) {
    if (typeof value !== 'string') {
        return value;
    }

    const parts = value.split(';');

    if (parts.length === 0) {
        return value;
    }

    // Only the first name=value pair is the cookie itself.
    const first = parts[0];
    const separator = first.indexOf('=');

    if (separator <= 0) {
        return REDACTED;
    }

    const name = first.slice(0, separator).trim();

    parts[0] = `${name}=${REDACTED}`;

    // A Set-Cookie header contains one cookie. A Cookie request header
    // may contain multiple cookies, so redact every name=value pair.
    if (!setCookie) {
        for (let index = 1; index < parts.length; index++) {
            const part = parts[index];
            const equals = part.indexOf('=');

            if (equals <= 0) continue;

            const attributeName = part.slice(0, equals).trim();

            parts[index] = `${attributeName}=${REDACTED}`;
        }
    }

    return parts.join(';');
}

function sanitizeHeaderValue(name, value) {
    const lowerName = String(name).toLowerCase();

    if (lowerName === 'set-cookie') {
        if (Array.isArray(value)) {
            return value.map(item => redactCookieHeader(String(item), true));
        }

        return redactCookieHeader(String(value), true);
    }

    if (lowerName === 'cookie') {
        if (Array.isArray(value)) {
            return value.map(item => redactCookieHeader(String(item)));
        }

        return redactCookieHeader(String(value));
    }

    if (isSensitiveName(lowerName) || lowerName === 'proxy-authorization') {
        return REDACTED;
    }

    if (typeof value === 'string') {
        return sanitizeTextBody(value);
    }

    return value;
}

function sanitizeHeaders(headers) {
    if (!headers || typeof headers !== 'object') {
        return {};
    }

    return Object.fromEntries(
        Object.entries(headers).map(([name, value]) => [
            name,
            sanitizeHeaderValue(name, value)
        ])
    );
}

function sanitizeJsonValue(value) {
    if (Array.isArray(value)) {
        return value.map(sanitizeJsonValue);
    }

    if (!value || typeof value !== 'object') {
        return value;
    }

    const sanitized = {};

    for (const [key, child] of Object.entries(value)) {
        sanitized[key] = isSensitiveName(key)
            ? REDACTED
            : sanitizeJsonValue(child);
    }

    return sanitized;
}

function sanitizeTextBody(body) {
    let sanitized = String(body);

    // Authorization values embedded in text.
    sanitized = sanitized.replace(
        /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/-]+=*/gi,
        `$1 ${REDACTED}`
    );

    // Set-Cookie lines: preserve cookie name and attributes, redact value.
    sanitized = sanitized.replace(
        /(\bset-cookie\s*:\s*)([^\r\n]+)/gi,
        (_, prefix, value) => `${prefix}${redactCookieHeader(value, true)}`
    );

    // JSON-style key/value pairs in text bodies.
    sanitized = sanitized.replace(
        /("(?:[^"\\]|\\.)*"\s*:\s*)("(?:\\.|[^"\\])*"|[^,\s}\]]+)/g,
        (match, prefix, value) => {
            const keyMatch = prefix.match(/^"((?:[^"\\]|\\.)*)"/);

            if (!keyMatch || !isSensitiveName(keyMatch[1])) {
                return match;
            }

            return `${prefix}"${REDACTED}"`;
        }
    );

    // Query-string and form-style key=value pairs.
    sanitized = sanitized.replace(
        /(^|[?&;\r\n]\s*)([A-Za-z_][\w.-]*)=([^&;\r\n]*)/g,
        (match, prefix, name) => {
            if (!isSensitiveName(name)) {
                return match;
            }

            return `${prefix}${name}=${REDACTED}`;
        }
    );

    // Cookie header lines embedded in plain-text responses.
    sanitized = sanitized.replace(
        /(\bcookie\s*:\s*)([^\r\n]+)/gi,
        (_, prefix, value) => `${prefix}${redactCookieHeader(value)}`
    );

    return sanitized;
}

function sanitizeHtmlFields(body) {
    return body.replace(/<input\b[^>]*>/gi, tag => {
        const nameMatch = tag.match(/\b(?:name|id)\s*=\s*(["'])(.*?)\1/i);

        if (!nameMatch || !isSensitiveName(nameMatch[2])) {
            return tag;
        }

        return tag.replace(
            /(\bvalue\s*=\s*)(["'])(.*?)\2/i,
            `$1"${
                REDACTED
            }"`
        );
    }).replace(
        /(<textarea\b[^>]*>)([\s\S]*?)(<\/textarea\s*>)/gi,
        (match, opening, value, closing) => {
            const nameMatch = opening.match(
                /\b(?:name|id)\s*=\s*(["'])(.*?)\1/i
            );

            return nameMatch && isSensitiveName(nameMatch[2])
                ? `${opening}${REDACTED}${closing}`
                : match;
        }
    );
}

function sanitizeUrl(value) {
    return sanitizeStoredUrl(value);
}

function sanitizeResponseBody(body) {
    if (body == null || body === '') {
        return body ?? '';
    }

    const text = String(body);

    // Preserve JSON structure while masking sensitive property values.
    try {
        const parsed = JSON.parse(text);
        return JSON.stringify(sanitizeJsonValue(parsed), null, 2);
    } catch {
        return sanitizeHtmlFields(sanitizeTextBody(text));
    }
}

export async function saveHttpResponse(scanPath, response) {
    const safeBody = sanitizeResponseBody(response.body);

    await fs.writeFile(
        path.join(scanPath, 'response-body.txt'),
        safeBody,
        'utf8'
    );

    const metadata = {
        status: response.status,
        statusText: response.statusText,
        url: sanitizeUrl(response.url),
        redirected: response.redirected,
        headers: sanitizeHeaders(response.headers),
        setCookie: Array.isArray(response.setCookie)
            ? response.setCookie.map(cookie =>
                redactCookieHeader(String(cookie), true)
            )
            : [],
        attempts: response.attempts,
        receivedAt: new Date().toISOString()
    };

    await fs.writeFile(
        path.join(scanPath, 'http-response.json'),
        JSON.stringify(metadata, null, 2),
        'utf8'
    );
}
