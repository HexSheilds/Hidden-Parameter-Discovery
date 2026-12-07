/**
 * Removes URL components that can contain credentials or sensitive values
 * before a URL is written to scan metadata or provenance files.
 * Parameter names are recorded separately by the extractors.
 */
export function sanitizeStoredUrl(value) {
    if (typeof value !== 'string' || !value) return '';

    try {
        const url = new URL(value);
        if (!['http:', 'https:'].includes(url.protocol)) return '';

        url.username = '';
        url.password = '';
        url.search = '';
        url.hash = '';

        return `${url.origin}${url.pathname}`;
    } catch {
        return '';
    }
}


export function sanitizeStoredText(value) {
    if (typeof value !== 'string') return value;

    return value.replace(
        /https?:\/\/[^\s"'<>]+/gi,
        url => sanitizeStoredUrl(url)
    );
}
