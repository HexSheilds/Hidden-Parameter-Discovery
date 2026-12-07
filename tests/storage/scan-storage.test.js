import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
    createScanStorage,
    updateScanMetadata
} from '../../src/core/storage/scan-storage.js';

const originalCwd = process.cwd();
const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hpd-scan-storage-'));

before(() => {
    process.chdir(tempDir);
});

after(async () => {
    process.chdir(originalCwd);
    await fs.rm(tempDir, { recursive: true, force: true });
});

test('Scan storage creates the expected directory structure', async () => {
    const storage = await createScanStorage(
        {
            hostname: 'www.example.com',
            rootDomain: 'example.com'
        },
        'https://www.example.com/'
    );

    assert.equal(
        storage.rootPath,
        path.join(tempDir, 'results', 'example.com')
    );

    assert.equal(
        storage.hostPath,
        path.join(tempDir, 'results', 'example.com', 'www.example.com')
    );

    assert.ok(storage.scanPath.startsWith(storage.hostPath));

    const scanInfo = JSON.parse(
        await fs.readFile(
            path.join(storage.scanPath, 'scan-info.json'),
            'utf8'
        )
    );

    assert.equal(scanInfo.rootDomain, 'example.com');
    assert.equal(scanInfo.hostname, 'www.example.com');
    assert.equal(scanInfo.targetUrl, 'https://www.example.com/');
    assert.equal(scanInfo.status, 'initialized');
    assert.ok(!Number.isNaN(Date.parse(scanInfo.startedAt)));
});

test('Different hosts receive separate storage directories', async () => {
    const first = await createScanStorage(
        {
            hostname: 'www.example.com',
            rootDomain: 'example.com'
        },
        'https://www.example.com/'
    );

    const second = await createScanStorage(
        {
            hostname: 'api.example.com',
            rootDomain: 'example.com'
        },
        'https://api.example.com/'
    );

    assert.notEqual(first.hostPath, second.hostPath);
    assert.equal(first.rootPath, second.rootPath);
});

test('Different root domains receive separate storage directories', async () => {
    const first = await createScanStorage(
        {
            hostname: 'www.example.com',
            rootDomain: 'example.com'
        },
        'https://www.example.com/'
    );

    const second = await createScanStorage(
        {
            hostname: 'www.example.org',
            rootDomain: 'example.org'
        },
        'https://www.example.org/'
    );

    assert.notEqual(first.rootPath, second.rootPath);
});

test('Scan metadata can be updated without losing existing fields', async () => {
    const storage = await createScanStorage(
        {
            hostname: 'example.com',
            rootDomain: 'example.com'
        },
        'https://example.com/'
    );

    const updated = await updateScanMetadata(storage.scanPath, {
        status: 'completed',
        findingsCount: 25,
        httpStatus: 200
    });

    assert.equal(updated.status, 'completed');
    assert.equal(updated.findingsCount, 25);
    assert.equal(updated.httpStatus, 200);
    assert.equal(updated.hostname, 'example.com');
    assert.equal(updated.targetUrl, 'https://example.com/');

    const saved = JSON.parse(
        await fs.readFile(
            path.join(storage.scanPath, 'scan-info.json'),
            'utf8'
        )
    );

    assert.deepEqual(saved, updated);
});

test('Updating metadata preserves fields not included in the update', async () => {
    const storage = await createScanStorage(
        {
            hostname: 'example.com',
            rootDomain: 'example.com'
        },
        'https://example.com/'
    );

    await updateScanMetadata(storage.scanPath, {
        status: 'failed'
    });

    const metadata = JSON.parse(
        await fs.readFile(
            path.join(storage.scanPath, 'scan-info.json'),
            'utf8'
        )
    );

    assert.equal(metadata.status, 'failed');
    assert.equal(metadata.rootDomain, 'example.com');
    assert.equal(metadata.hostname, 'example.com');
});


test('scan metadata strips credentials, query strings, and fragments from URLs', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'hpd-scan-metadata-safe-'));

    try {
        const storage = await createScanStorage(
            { hostname: 'example.com', rootDomain: 'example.com' },
            'https://user:pass@example.com/start?access_token=secret&id=1#fragment'
        );

        await updateScanMetadata(storage.scanPath, {
            finalUrl: 'https://example.com/final?sessionId=private#token',
            headless: {
                finalUrl: 'https://example.com/rendered?auth=private',
                capturedRequests: 2
            }
        });

        const metadata = JSON.parse(await fs.readFile(
            path.join(storage.scanPath, 'scan-info.json'),
            'utf8'
        ));

        assert.equal(metadata.targetUrl, 'https://example.com/start');
        assert.equal(metadata.finalUrl, 'https://example.com/final');
        assert.equal(metadata.headless.finalUrl, 'https://example.com/rendered');
        assert.equal(metadata.headless.capturedRequests, 2);
        assert.ok(!JSON.stringify(metadata).includes('secret'));
        assert.ok(!JSON.stringify(metadata).includes('private'));
        assert.ok(!JSON.stringify(metadata).includes('user:pass'));
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});
