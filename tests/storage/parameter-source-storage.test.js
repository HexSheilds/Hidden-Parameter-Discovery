import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
    saveParameterSources
} from '../../src/core/storage/parameter-source-storage.js';

test('Parameter source storage accumulates sources and testing locations', async () => {
    const hostPath = await fs.mkdtemp(
        path.join(os.tmpdir(), 'hpd-source-storage-')
    );

    try {
        await saveParameterSources(hostPath, [
            {
                name: 'sessionId',
                source: {
                    protocol: 'HTTP',
                    direction: 'Request',
                    location: 'Cookie'
                },
                testingLocations: ['Cookie']
            }
        ]);

        await saveParameterSources(hostPath, [
            {
                name: 'sessionId',
                source: {
                    protocol: 'HTTP',
                    direction: 'Response',
                    location: 'Set-Cookie'
                },
                testingLocations: ['Cookie']
            },
            {
                name: 'sessionId',
                source: {
                    protocol: 'HTTP',
                    direction: 'Request',
                    location: 'Query String'
                },
                testingLocations: ['Query']
            }
        ]);

        const saved = JSON.parse(
            await fs.readFile(
                path.join(hostPath, 'parameter-sources.json'),
                'utf8'
            )
        );

        assert.equal(saved.sessionId.sources.length, 3);

        assert.deepEqual(
            saved.sessionId.testingLocations,
            ['Cookie', 'Query']
        );

        assert.ok(saved.sessionId.sources.some(source =>
            source.direction === 'Request' &&
            source.location === 'Cookie'
        ));

        assert.ok(saved.sessionId.sources.some(source =>
            source.direction === 'Response' &&
            source.location === 'Set-Cookie'
        ));

        assert.ok(saved.sessionId.sources.some(source =>
            source.direction === 'Request' &&
            source.location === 'Query String'
        ));
    } finally {
        await fs.rm(hostPath, { recursive: true, force: true });
    }
});

test('Repeated source records are deduplicated', async () => {
    const hostPath = await fs.mkdtemp(
        path.join(os.tmpdir(), 'hpd-source-dedupe-')
    );

    try {
        const record = {
            name: 'csrfToken',
            source: {
                protocol: 'HTTP',
                direction: 'Response',
                location: 'Set-Cookie'
            },
            testingLocations: ['Cookie']
        };

        await saveParameterSources(hostPath, [record, record]);

        const saved = JSON.parse(
            await fs.readFile(
                path.join(hostPath, 'parameter-sources.json'),
                'utf8'
            )
        );

        assert.equal(saved.csrfToken.sources.length, 1);
        assert.deepEqual(saved.csrfToken.testingLocations, ['Cookie']);
    } finally {
        await fs.rm(hostPath, { recursive: true, force: true });
    }
});

test('Different host directories keep their source inventories isolated', async () => {
    const root = await fs.mkdtemp(
        path.join(os.tmpdir(), 'hpd-host-isolation-')
    );

    const hostA = path.join(root, 'host-a');
    const hostB = path.join(root, 'host-b');

    try {
        await saveParameterSources(hostA, [{
            name: 'onlyHostA',
            source: {
                protocol: 'HTTP',
                direction: 'Request',
                location: 'Query String'
            },
            testingLocations: ['Query']
        }]);

        await saveParameterSources(hostB, [{
            name: 'onlyHostB',
            source: {
                protocol: 'HTTP',
                direction: 'Response',
                location: 'Set-Cookie'
            },
            testingLocations: ['Cookie']
        }]);

        const a = JSON.parse(
            await fs.readFile(path.join(hostA, 'parameter-sources.json'), 'utf8')
        );

        const b = JSON.parse(
            await fs.readFile(path.join(hostB, 'parameter-sources.json'), 'utf8')
        );

        assert.deepEqual(Object.keys(a), ['onlyHostA']);
        assert.deepEqual(Object.keys(b), ['onlyHostB']);
    } finally {
        await fs.rm(root, { recursive: true, force: true });
    }
});

test('Sensitive values are not accepted as source metadata', async () => {
    const hostPath = await fs.mkdtemp(
        path.join(os.tmpdir(), 'hpd-source-no-secrets-')
    );

    try {
        await saveParameterSources(hostPath, [{
            name: 'sessionId',
            source: {
                protocol: 'HTTP',
                direction: 'Request',
                location: 'Cookie',
                headerName: 'Cookie'
            },
            testingLocations: ['Cookie']
        }]);

        const content = await fs.readFile(
            path.join(hostPath, 'parameter-sources.json'),
            'utf8'
        );

        assert.ok(!content.includes('SECRET'));
        assert.ok(!content.includes('abc123'));
        assert.ok(!content.includes('sessionId='));
    } finally {
        await fs.rm(hostPath, { recursive: true, force: true });
    }
});

test('Headless request and response context is retained without query values', async () => {
    const hostPath = await fs.mkdtemp(
        path.join(os.tmpdir(), 'hpd-headless-source-context-')
    );

    try {
        await saveParameterSources(hostPath, [
            {
                name: 'searchTerm',
                source: {
                    protocol: 'Headless HTTP',
                    direction: 'Request',
                    location: 'Query String',
                    requestUrl: 'https://example.test/api/search',
                    requestMethod: 'GET',
                    resourceType: 'xhr'
                },
                testingLocations: ['Query']
            },
            {
                name: 'resultId',
                source: {
                    protocol: 'Headless HTTP',
                    direction: 'Response',
                    location: 'JSON Body',
                    responseUrl: 'https://example.test/api/search',
                    responseStatus: 200
                },
                testingLocations: ['Body']
            }
        ]);

        const saved = JSON.parse(
            await fs.readFile(
                path.join(hostPath, 'parameter-sources.json'),
                'utf8'
            )
        );

        assert.ok(saved.searchTerm.sources.some(source =>
            source.requestUrl === 'https://example.test/api/search' &&
            source.requestMethod === 'GET' &&
            source.resourceType === 'xhr'
        ));
        assert.ok(saved.resultId.sources.some(source =>
            source.responseUrl === 'https://example.test/api/search' &&
            source.responseStatus === 200
        ));
    } finally {
        await fs.rm(hostPath, { recursive: true, force: true });
    }
});


test('Redirect provenance keeps its path but removes query values and credentials', async () => {
    const hostPath = await fs.mkdtemp(
        path.join(os.tmpdir(), 'hpd-redirect-source-safe-')
    );

    try {
        await saveParameterSources(hostPath, [{
            name: 'code',
            source: {
                protocol: 'HTTP',
                direction: 'Response',
                location: 'Redirect URL',
                redirectUrl: 'https://user:pass@example.com/continue?token=private&state=secret#fragment'
            },
            testingLocations: ['Query']
        }]);

        const content = await fs.readFile(
            path.join(hostPath, 'parameter-sources.json'),
            'utf8'
        );
        const saved = JSON.parse(content);
        const redirectUrl = saved.code.sources[0].redirectUrl;

        assert.equal(redirectUrl, 'https://example.com/continue');
        assert.ok(!content.includes('private'));
        assert.ok(!content.includes('secret'));
        assert.ok(!content.includes('user:pass'));
    } finally {
        await fs.rm(hostPath, { recursive: true, force: true });
    }
});
