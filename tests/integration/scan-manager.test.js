import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
    savePendingCandidates,
    listCandidates
} from '../../src/core/storage/candidate-storage.js';

const execFileAsync = promisify(execFile);

const projectRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../..'
);

async function createEnvironment() {
    const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), 'hpd-integration-')
    );

    await fs.mkdir(path.join(tempDir, 'config'), {
        recursive: true
    });

    return tempDir;
}

async function writeConfig(tempDir, config) {
    await fs.writeFile(
        path.join(tempDir, 'config', 'http.json'),
        typeof config === 'string'
            ? config
            : JSON.stringify(config)
    );
}

function createConfig(overrides = {}) {
    return {
        userAgent: 'HiddenParameterDiscovery-Test/1.0',
        headers: {
            Accept: '*/*'
        },
        cookies: '',
        method: 'GET',
        timeoutMs: 5000,
        concurrency: 1,
        delayMs: 0,
        randomDelayMs: 0,
        requestsPerMinute: 60000,
        maxRetries: 0,
        redirect: 'follow',
        verifyTls: false,
        ...overrides
    };
}

async function runScanInChild(tempDir, target) {
    const scanManagerUrl = pathToFileURL(
        path.join(projectRoot, 'src/core/scan-manager.js')
    ).href;

    const script = `
        import { runScan } from ${JSON.stringify(scanManagerUrl)};

        try {
            await runScan(${JSON.stringify(target)});
        } catch (error) {
            console.error('EXPECTED_SCAN_ERROR:', error.message);
        }
    `;

    return execFileAsync(
        process.execPath,
        ['--input-type=module', '-e', script],
        {
            cwd: tempDir,
            timeout: 30000,
            maxBuffer: 5 * 1024 * 1024
        }
    );
}

async function readFindings(tempDir) {
    const hostPath = path.join(
        tempDir,
        'results',
        '127.0.0.1',
        '127.0.0.1'
    );

    const content = await fs.readFile(
        path.join(hostPath, 'parameters.txt'),
        'utf8'
    );

    return {
        hostPath,
        findings: content.split(/\r?\n/).filter(Boolean)
    };
}

async function readScanMetadata(hostPath) {
    const entries = await fs.readdir(hostPath);

    const scanDirectories = entries
        .filter(name => name.startsWith('scan-'))
        .sort();

    return Promise.all(
        scanDirectories.map(async name => ({
            directory: name,
            metadata: JSON.parse(
                await fs.readFile(
                    path.join(hostPath, name, 'scan-info.json'),
                    'utf8'
                )
            )
        }))
    );
}

async function startServer(handler) {
    const server = http.createServer(handler);

    await new Promise(resolve => {
        server.listen(0, '127.0.0.1', resolve);
    });

    return {
        server,
        port: server.address().port
    };
}

async function stopServer(server) {
    if (!server.listening) return;

    await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
    });
}

test('Full scan extracts and accumulates parameters from real HTTP responses', async () => {
    const tempDir = await createEnvironment();

    const { server, port } = await startServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');

        if (url.pathname === '/start') {
            res.writeHead(302, {
                Location: '/page?redirectParameter=2',
                'Set-Cookie': 'redirectCsrf=intermediate-secret; Path=/; HttpOnly'
            });
            res.end();
            return;
        }

        if (url.pathname === '/page') {
            res.writeHead(200, {
                'Content-Type': 'text/html'
            });

            res.end(`
                <!doctype html>
                <html>
                    <body>
                        <form>
                            <input name="formParameter">
                        </form>

                        <a href="/next?linkParameter=1">Next</a>

                        <script>
                            const inlineParameter = 'value';
                        </script>

                        <script src="/app.js"></script>
                    </body>
                </html>
            `);
            return;
        }

        if (url.pathname === '/app.js') {
            res.writeHead(200, {
                'Content-Type': 'application/javascript'
            });

            res.end(`
                const externalParameter = 'value';
                const externalSettings = {
                    externalObjectKey: true
                };
            `);
            return;
        }

        if (url.pathname === '/json') {
            res.writeHead(200, {
                'Content-Type': 'application/json'
            });

            res.end(JSON.stringify({
                jsonResponseKey: {
                    nestedResponseKey: true
                }
            }));
            return;
        }

        res.writeHead(404);
        res.end();
    });

    try {
        await writeConfig(tempDir, createConfig());

        await runScanInChild(
            tempDir,
            `http://127.0.0.1:${port}/start?queryParameter=1`
        );

        await runScanInChild(
            tempDir,
            `http://127.0.0.1:${port}/json?jsonQueryParameter=1`
        );

        const { hostPath, findings } = await readFindings(tempDir);

        const expected = [
            'queryParameter',
            'redirectParameter',
            'redirectCsrf',
            'formParameter',
            'linkParameter',
            'inlineParameter',
            'externalParameter',
            'externalObjectKey',
            'jsonQueryParameter',
            'jsonResponseKey',
            'nestedResponseKey'
        ];

        for (const name of expected) {
            assert.ok(
                findings.includes(name),
                `Expected parameter not found: ${name}`
            );
        }

        const sources = JSON.parse(
            await fs.readFile(
                path.join(hostPath, 'parameter-sources.json'),
                'utf8'
            )
        );

        assert.ok(sources.redirectParameter);

        assert.ok(
            sources.redirectParameter.sources.some(source =>
                source.protocol === 'HTTP' &&
                source.direction === 'Response' &&
                source.location === 'Redirect URL' &&
                source.redirectStatus === 302
            ),
            'Redirect query parameter must retain its actual redirect source'
        );

        assert.ok(sources.redirectCsrf);

        assert.ok(
            sources.redirectCsrf.sources.some(source =>
                source.protocol === 'HTTP' &&
                source.direction === 'Response' &&
                source.location === 'Set-Cookie'
            ),
            'Set-Cookie from an intermediate redirect response must be extracted'
        );

        assert.ok(
            sources.redirectCsrf.testingLocations.includes('Cookie')
        );

        const sourceContent = await fs.readFile(
            path.join(hostPath, 'parameter-sources.json'),
            'utf8'
        );

        assert.ok(
            !sourceContent.includes('intermediate-secret'),
            'Intermediate Set-Cookie value must not be persisted'
        );

        const scans = await readScanMetadata(hostPath);

        assert.equal(scans.length, 2);

        for (const scan of scans) {
            assert.equal(scan.metadata.status, 'completed');
        }
    } finally {
        await stopServer(server);

        await fs.rm(tempDir, {
            recursive: true,
            force: true
        });
    }
});

test('POST scan sends and extracts URL-encoded body parameters', async () => {
    const tempDir = await createEnvironment();

    let receivedBody = '';

    const { server, port } = await startServer(async (req, res) => {
        const chunks = [];

        for await (const chunk of req) {
            chunks.push(chunk);
        }

        receivedBody = Buffer.concat(chunks).toString();

        res.writeHead(200, {
            'Content-Type': 'application/json'
        });

        res.end(JSON.stringify({
            postResponseKey: true
        }));
    });

    try {
        await writeConfig(
            tempDir,
            createConfig({
                method: 'POST',
                headers: {
                    Accept: '*/*',
                    'Content-Type': 'application/x-www-form-urlencoded'
                },
                body: 'postBodyParameter=value&emptyPostParameter='
            })
        );

        await runScanInChild(
            tempDir,
            `http://127.0.0.1:${port}/submit?postQueryParameter=1`
        );

        assert.equal(
            receivedBody,
            'postBodyParameter=value&emptyPostParameter='
        );

        const { findings } = await readFindings(tempDir);

        for (const name of [
            'postQueryParameter',
            'postBodyParameter',
            'emptyPostParameter',
            'postResponseKey'
        ]) {
            assert.ok(
                findings.includes(name),
                `Expected POST parameter not found: ${name}`
            );
        }
    } finally {
        await stopServer(server);

        await fs.rm(tempDir, {
            recursive: true,
            force: true
        });
    }
});


test('POST scan sends and extracts multipart form-data parameters', async () => {
    const tempDir = await createEnvironment();

    const boundary = '----HPD-Integration-Boundary';
    const body = [
        `--${boundary}`,
        'Content-Disposition: form-data; name="multipartUser"',
        '',
        'multipartUserValueSecret',
        `--${boundary}`,
        'Content-Disposition: form-data; name="csrfToken"',
        '',
        'multipartCsrfSecret',
        `--${boundary}`,
        'Content-Disposition: form-data; name="upload"; filename="private-upload-name.txt"',
        'Content-Type: application/octet-stream',
        '',
        'FILE_CONTENT_SECRET',
        `--${boundary}--`,
        ''
    ].join('\r\n');

    let receivedBody = '';
    let receivedContentType = '';

    const { server, port } = await startServer(async (req, res) => {
        const chunks = [];

        for await (const chunk of req) {
            chunks.push(chunk);
        }

        receivedBody = Buffer.concat(chunks).toString();
        receivedContentType = req.headers['content-type'] || '';

        res.writeHead(200, {
            'Content-Type': 'application/json'
        });

        res.end(JSON.stringify({
            multipartResponseKey: true
        }));
    });

    try {
        await writeConfig(
            tempDir,
            createConfig({
                method: 'POST',
                headers: {
                    Accept: '*/*',
                    'Content-Type': `multipart/form-data; boundary="${boundary}"`
                },
                body
            })
        );

        await runScanInChild(
            tempDir,
            `http://127.0.0.1:${port}/submit?multipartQueryParameter=1`
        );

        assert.equal(receivedBody, body);
        assert.match(receivedContentType, /multipart\/form-data/i);
        assert.match(receivedContentType, /boundary=/i);

        const { hostPath, findings } = await readFindings(tempDir);

        for (const name of [
            'multipartQueryParameter',
            'multipartUser',
            'csrfToken',
            'upload',
            'multipartResponseKey'
        ]) {
            assert.ok(
                findings.includes(name),
                `Expected multipart parameter not found: ${name}`
            );
        }

        for (const forbidden of [
            'multipartUserValueSecret',
            'multipartCsrfSecret',
            'private-upload-name.txt',
            'FILE_CONTENT_SECRET'
        ]) {
            assert.ok(
                !findings.includes(forbidden),
                `Sensitive value or filename leaked into parameters.txt: ${forbidden}`
            );
        }

        const sourceContent = await fs.readFile(
            path.join(hostPath, 'parameter-sources.json'),
            'utf8'
        );

        const sourceData = JSON.parse(sourceContent);
        const serializedSources = JSON.stringify(sourceData);

        for (const name of ['multipartUser', 'csrfToken', 'upload']) {
            assert.ok(
                serializedSources.includes(name),
                `Missing multipart provenance for ${name}`
            );
        }

        assert.ok(
            serializedSources.includes('Multipart Form'),
            'Multipart source location was not recorded'
        );

        assert.ok(
            serializedSources.includes('Body'),
            'Body testing location was not recorded'
        );

        for (const forbidden of [
            'multipartUserValueSecret',
            'multipartCsrfSecret',
            'private-upload-name.txt',
            'FILE_CONTENT_SECRET'
        ]) {
            assert.ok(
                !sourceContent.includes(forbidden),
                `Sensitive multipart data leaked into parameter-sources.json: ${forbidden}`
            );
        }
    } finally {
        await stopServer(server);

        await fs.rm(tempDir, {
            recursive: true,
            force: true
        });
    }
});

test('Scan metadata is marked failed when HTTP configuration loading fails', async () => {
    const tempDir = await createEnvironment();

    const { server, port } = await startServer((req, res) => {
        res.writeHead(200);
        res.end('OK');
    });

    try {
        await writeConfig(tempDir, '{ invalid json');

        await runScanInChild(
            tempDir,
            `http://127.0.0.1:${port}/failure`
        );

        const hostPath = path.join(
            tempDir,
            'results',
            '127.0.0.1',
            '127.0.0.1'
        );

        const scans = await readScanMetadata(hostPath);

        assert.equal(scans.length, 1);
        assert.equal(scans[0].metadata.status, 'failed');
        assert.ok(scans[0].metadata.error);
        assert.ok(scans[0].metadata.completedAt);
    } finally {
        await stopServer(server);

        await fs.rm(tempDir, {
            recursive: true,
            force: true
        });
    }
});

test('HTTP scan stores complete source and testing-location provenance', async () => {
    const tempDir = await createEnvironment();

    const secrets = [
        'request-cookie-secret',
        'csrf-cookie-secret'
    ];

    let receivedCookie = '';
    let receivedCustomHeader = '';
    let receivedBody = '';

    const { server, port } = await startServer(async (req, res) => {
        receivedCookie = req.headers.cookie || '';
        receivedCustomHeader = req.headers['x-custom-data'] || '';

        const chunks = [];

        for await (const chunk of req) {
            chunks.push(chunk);
        }

        receivedBody = Buffer.concat(chunks).toString();

        res.writeHead(200, {
            'Content-Type': 'application/json',
            'Set-Cookie': [
                `csrfToken=${secrets[1]}; Path=/; HttpOnly; Secure`,
                'refreshToken=another-secret; Path=/; SameSite=Lax'
            ]
        });

        res.end(JSON.stringify({
            responseParameter: true,
            nestedResponseObject: {
                nestedResponseParameter: true
            }
        }));
    });

    try {
        await writeConfig(
            tempDir,
            createConfig({
                method: 'POST',
                cookies: `sessionId=${secrets[0]}; theme=dark`,
                headers: {
                    Accept: '*/*',
                    'Content-Type': 'application/json',
                    'X-Custom-Data': JSON.stringify({
                        headerParameter: true,
                        nestedHeaderObject: {
                            nestedHeaderParameter: true
                        }
                    })
                },
                body: JSON.stringify({
                    bodyParameter: true,
                    nestedBodyObject: {
                        nestedBodyParameter: true
                    }
                })
            })
        );

        await runScanInChild(
            tempDir,
            `http://127.0.0.1:${port}/submit?queryParameter=1`
        );

        assert.ok(receivedCookie.includes('sessionId='));
        assert.ok(receivedCustomHeader.includes('headerParameter'));
        assert.ok(receivedBody.includes('bodyParameter'));

        const { hostPath, findings } = await readFindings(tempDir);

        const sourcePath = path.join(
            hostPath,
            'parameter-sources.json'
        );

        const sources = JSON.parse(
            await fs.readFile(sourcePath, 'utf8')
        );

        const expectedNames = [
            'queryParameter',
            'sessionId',
            'theme',
            'X-Custom-Data',
            'headerParameter',
            'nestedHeaderParameter',
            'bodyParameter',
            'nestedBodyParameter',
            'csrfToken',
            'refreshToken',
            'responseParameter',
            'nestedResponseParameter'
        ];

        for (const name of expectedNames) {
            assert.ok(
                findings.includes(name),
                `Missing parameter in parameters.txt: ${name}`
            );

            assert.ok(
                sources[name],
                `Missing source record for parameter: ${name}`
            );
        }

        function hasSource(name, direction, location, headerName) {
            return sources[name].sources.some(source =>
                source.protocol === 'HTTP' &&
                source.direction === direction &&
                source.location === location &&
                (headerName === undefined ||
                    source.headerName === headerName)
            );
        }

        assert.ok(
            hasSource('queryParameter', 'Request', 'Query String')
        );

        assert.ok(
            hasSource('sessionId', 'Request', 'Cookie')
        );

        assert.ok(
            hasSource('csrfToken', 'Response', 'Set-Cookie')
        );

        assert.ok(
            hasSource('refreshToken', 'Response', 'Set-Cookie')
        );

        assert.ok(
            hasSource('X-Custom-Data', 'Request', 'Request Header')
        );

        assert.ok(
            hasSource(
                'headerParameter',
                'Request',
                'Request Header Value',
                'X-Custom-Data'
            )
        );

        assert.ok(
            hasSource(
                'nestedHeaderParameter',
                'Request',
                'Request Header Value',
                'X-Custom-Data'
            )
        );

        assert.ok(
            hasSource('bodyParameter', 'Request', 'JSON Body')
        );

        assert.ok(
            hasSource('responseParameter', 'Response', 'JSON Body')
        );

        assert.ok(
            sources.sessionId.testingLocations.includes('Cookie')
        );

        assert.ok(
            sources.csrfToken.testingLocations.includes('Cookie')
        );

        assert.ok(
            sources.headerParameter.testingLocations.includes('Header')
        );

        assert.ok(
            sources.bodyParameter.testingLocations.includes('JSON Body')
        );

        assert.ok(
            sources.responseParameter.testingLocations.includes('Body')
        );

        const sourceContent = await fs.readFile(sourcePath, 'utf8');

        for (const secret of secrets) {
            assert.ok(
                !sourceContent.includes(secret),
                'Sensitive Cookie value leaked into parameter-sources.json'
            );
        }

        assert.ok(
            !sourceContent.includes('another-secret'),
            'Set-Cookie value leaked into parameter-sources.json'
        );

        const parameterContent = await fs.readFile(
            path.join(hostPath, 'parameters.txt'),
            'utf8'
        );

        for (const secret of [...secrets, 'another-secret']) {
            assert.ok(
                !parameterContent.includes(secret),
                'Sensitive value leaked into parameters.txt'
            );
        }

        assert.equal(
            parameterContent.split(/\r?\n/).filter(Boolean).length,
            findings.length
        );

        const scans = await readScanMetadata(hostPath);

        assert.equal(scans.length, 1);
        assert.equal(scans[0].metadata.status, 'completed');
    } finally {
        await stopServer(server);

        await fs.rm(tempDir, {
            recursive: true,
            force: true
        });
    }
});

test('HTML source discovery persists findings with exact provenance', async () => {
    const tempDir = await createEnvironment();

    const { server, port } = await startServer((req, res) => {
        res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8'
        });

        res.end(`
            <!doctype html>
            <html>
                <head>
                    <meta name="csrf-param" content="metaCsrfParameter">
                </head>
                <body>
                    <input
                        name="standaloneControlName"
                        id="standaloneControlId"
                    >

                    <div data-param="dataAttributeParameter"></div>
                </body>
            </html>
        `);
    });

    try {
        await writeConfig(tempDir, createConfig());

        await runScanInChild(
            tempDir,
            `http://127.0.0.1:${port}/html-source`
        );

        const { hostPath, findings } = await readFindings(tempDir);

        const expected = [
            'standaloneControlName',
            'standaloneControlId',
            'dataAttributeParameter',
            'metaCsrfParameter'
        ];

        for (const name of expected) {
            assert.ok(
                findings.includes(name),
                `Expected HTML source parameter not found: ${name}`
            );
        }

        const sourceData = JSON.parse(
            await fs.readFile(
                path.join(hostPath, 'parameter-sources.json'),
                'utf8'
            )
        );

        const expectedSources = [
            {
                name: 'standaloneControlName',
                location: 'Page Source Attributes'
            },
            {
                name: 'standaloneControlId',
                location: 'Page Source Attributes'
            },
            {
                name: 'dataAttributeParameter',
                location: 'Data Attributes'
            },
            {
                name: 'metaCsrfParameter',
                location: 'Meta Tags'
            }
        ];

        for (const expectedSource of expectedSources) {
            const record = sourceData[expectedSource.name];

            assert.ok(
                record,
                `Missing source record: ${expectedSource.name}`
            );

            assert.ok(
                record.sources.some(source =>
                    source.protocol === 'HTML' &&
                    source.direction === 'Response' &&
                    source.location === expectedSource.location
                ),
                `Incorrect HTML provenance for ${expectedSource.name}`
            );

            assert.ok(
                record.testingLocations.includes('HTML'),
                `Missing HTML testing location for ${expectedSource.name}`
            );
        }

        const scans = await readScanMetadata(hostPath);

        assert.equal(scans.length, 1);
        assert.equal(scans[0].metadata.status, 'completed');
    } finally {
        await stopServer(server);

        await fs.rm(tempDir, {
            recursive: true,
            force: true
        });
    }
});


test('real scan promotes an existing pending candidate and records HTTP query provenance', async () => {
    const tempDir = await createEnvironment();

    const { server, port } = await startServer((req, res) => {
        res.writeHead(200, {
            'Content-Type': 'text/plain'
        });
        res.end('integration test');
    });

    try {
        await writeConfig(tempDir, createConfig());

        const hostPath = path.join(
            tempDir,
            'results',
            '127.0.0.1',
            '127.0.0.1'
        );

        await savePendingCandidates(hostPath, [
            'integrationObservedParam'
        ]);

        await runScanInChild(
            tempDir,
            `http://127.0.0.1:${port}/candidate?integrationObservedParam=test`
        );

        const { findings } = await readFindings(tempDir);

        assert.ok(
            findings.includes('integrationObservedParam'),
            'The real parameter must be saved'
        );

        const candidates = await listCandidates(hostPath);
        const candidate = candidates.find(
            item => item.name === 'integrationObservedParam'
        );

        assert.ok(candidate, 'The candidate must still exist');
        assert.equal(candidate.status, 'discovered');
        assert.equal(candidate.observations.length, 1);

        assert.equal(
            candidate.observations[0].source.protocol,
            'HTTP'
        );
        assert.equal(
            candidate.observations[0].source.direction,
            'Request'
        );
        assert.equal(
            candidate.observations[0].source.location,
            'Query String'
        );

        assert.deepEqual(
            candidate.observations[0].testingLocations,
            ['Query']
        );

        const sources = JSON.parse(
            await fs.readFile(
                path.join(hostPath, 'parameter-sources.json'),
                'utf8'
            )
        );

        assert.ok(sources.integrationObservedParam);
        assert.ok(
            sources.integrationObservedParam.sources.some(source =>
                source.protocol === 'HTTP' &&
                source.direction === 'Request' &&
                source.location === 'Query String'
            ),
            'The parameter source inventory must contain HTTP Query String provenance'
        );

        const scans = await readScanMetadata(hostPath);

        assert.equal(scans.length, 1);
        assert.equal(scans[0].metadata.status, 'completed');
    } finally {
        await stopServer(server);
        await fs.rm(tempDir, {
            recursive: true,
            force: true
        });
    }
});
