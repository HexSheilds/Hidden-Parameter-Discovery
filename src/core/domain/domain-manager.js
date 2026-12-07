import { getDomain } from 'tldts';

export function normalizeUrl(value) {
    let url;

    try {
        url = new URL(value);
    } catch {
        throw new Error('Invalid URL. Include http:// or https://');
    }

    if (!['http:', 'https:'].includes(url.protocol)) {
        throw new Error('Only HTTP and HTTPS are supported');
    }

    return url;
}

export function getDomainInfo(url) {
    const hostname = url.hostname.toLowerCase();
    const rootDomain = getDomain(hostname) || hostname;

    return {
        hostname,
        rootDomain
    };
}
