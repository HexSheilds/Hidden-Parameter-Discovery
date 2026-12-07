import fs from 'node:fs/promises';
import path from 'node:path';
import { sanitizeStoredUrl, sanitizeStoredText } from './safe-url.js';

function safeName(value) {
    return value.replace(/[^a-zA-Z0-9._-]/g, '_');
}

export async function createScanStorage(domainInfo, targetUrl) {
    const { hostname, rootDomain } = domainInfo;

    const rootPath = path.join(
        process.cwd(),
        'results',
        safeName(rootDomain)
    );

    const hostPath = path.join(
        rootPath,
        safeName(hostname)
    );

    const scanId = new Date()
        .toISOString()
        .replace(/[:.]/g, '-');

    const scanPath = path.join(hostPath, `scan-${scanId}`);

    await fs.mkdir(scanPath, { recursive: true });

    const metadata = {
        scanId,
        rootDomain,
        hostname,
        targetUrl: sanitizeStoredUrl(targetUrl),
        startedAt: new Date().toISOString(),
        status: 'initialized'
    };

    await fs.writeFile(
        path.join(scanPath, 'scan-info.json'),
        JSON.stringify(metadata, null, 2),
        'utf8'
    );

    return {
        rootPath,
        hostPath,
        scanPath,
        metadata
    };
}

export async function updateScanMetadata(scanPath, updates) {
    const metadataPath = path.join(scanPath, 'scan-info.json');

    const content = await fs.readFile(metadataPath, 'utf8');
    const metadata = JSON.parse(content);

    const safeUpdates = { ...updates };

    for (const field of ['targetUrl', 'finalUrl']) {
        if (safeUpdates[field] !== undefined) {
            safeUpdates[field] = sanitizeStoredUrl(safeUpdates[field]);
        }
    }

    if (typeof safeUpdates.error === 'string') {
        safeUpdates.error = sanitizeStoredText(safeUpdates.error);
    }

    if (safeUpdates.headless && typeof safeUpdates.headless === 'object') {
        safeUpdates.headless = { ...safeUpdates.headless };
        if (safeUpdates.headless.finalUrl !== undefined) {
            safeUpdates.headless.finalUrl = sanitizeStoredUrl(safeUpdates.headless.finalUrl);
        }
    }

    Object.assign(metadata, safeUpdates);

    await fs.writeFile(
        metadataPath,
        JSON.stringify(metadata, null, 2),
        'utf8'
    );

    return metadata;
}
