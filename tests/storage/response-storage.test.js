import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { saveHttpResponse } from '../../src/core/storage/response-storage.js';

async function withTempDir(callback) {
    const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), 'hpd-response-')
    );

    try {
        await callback(tempDir);
    } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
    }
}

async function readSavedResponse(tempDir) {
    const body = await fs.readFile(
        path.join(tempDir, 'response-body.txt'),
        'utf8'
    );

    const metadata = JSON.parse(
        await fs.readFile(
            path.join(tempDir, 'http-response.json'),
            'utf8'
        )
    );

    return { body, metadata };
}

test('HTTP response body and metadata are saved', async () => {
    await withTempDir(async tempDir => {
        const response = {
            status: 200,
            statusText: 'OK',
            url: 'https://example.com/',
            redirected: false,
            headers: {
                'content-type': 'text/html',
                server: 'nginx'
            },
            body: '<html><body>test</body></html>',
            attempts: 1
        };

        await saveHttpResponse(tempDir, response);

        const { body, metadata } = await readSavedResponse(tempDir);

        assert.equal(body, response.body);
        assert.equal(metadata.status, 200);
        assert.equal(metadata.statusText, 'OK');
        assert.equal(metadata.url, response.url);
        assert.equal(metadata.redirected, false);
        assert.deepEqual(metadata.headers, response.headers);
        assert.equal(metadata.attempts, 1);
        assert.ok(!Number.isNaN(Date.parse(metadata.receivedAt)));
    });
});

test('Empty HTTP response body is saved correctly', async () => {
    await withTempDir(async tempDir => {
        await saveHttpResponse(tempDir, {
            status: 204,
            statusText: 'No Content',
            url: 'https://example.com/',
            redirected: false,
            headers: {},
            body: '',
            attempts: 1
        });

        const { body } = await readSavedResponse(tempDir);
        assert.equal(body, '');
    });
});

test('Response metadata contains a valid ISO timestamp', async () => {
    await withTempDir(async tempDir => {
        await saveHttpResponse(tempDir, {
            status: 200,
            statusText: 'OK',
            url: 'https://example.com/',
            redirected: false,
            headers: {},
            body: 'test',
            attempts: 2
        });

        const { metadata } = await readSavedResponse(tempDir);

        assert.equal(
            new Date(metadata.receivedAt).toISOString(),
            metadata.receivedAt
        );
    });
});

test('Sensitive response headers and cookie values are redacted', async () => {
    await withTempDir(async tempDir => {
        await saveHttpResponse(tempDir, {
            status: 200,
            statusText: 'OK',
            url: 'https://example.com/',
            redirected: false,
            headers: {
                'content-type': 'application/json',
                'set-cookie': 'sessionId=header-session-secret; Path=/; HttpOnly',
                'authorization': 'Bearer header-auth-secret',
                'proxy-authorization': 'Basic proxy-auth-secret',
                'x-api-key': 'header-api-secret',
                'server': 'nginx'
            },
            setCookie: [
                'csrfToken=cookie-csrf-secret; Path=/; Secure; HttpOnly',
                'refreshToken=cookie-refresh-secret; SameSite=Lax'
            ],
            body: '{"status":"ok"}',
            attempts: 1
        });

        const { metadata } = await readSavedResponse(tempDir);
        const serialized = JSON.stringify(metadata);

        for (const secret of [
            'header-session-secret',
            'header-auth-secret',
            'proxy-auth-secret',
            'header-api-secret',
            'cookie-csrf-secret',
            'cookie-refresh-secret'
        ]) {
            assert.equal(serialized.includes(secret), false, `${secret} leaked`);
        }

        assert.match(metadata.headers['set-cookie'], /sessionId=\[REDACTED\]/);
        assert.match(metadata.headers['set-cookie'], /Path=\//);
        assert.match(metadata.setCookie[0], /csrfToken=\[REDACTED\]/);
        assert.match(metadata.setCookie[0], /HttpOnly/);
        assert.match(metadata.headers.server, /nginx/);
    });
});

test('Sensitive JSON values are redacted without removing parameter names', async () => {
    await withTempDir(async tempDir => {
        const originalBody = JSON.stringify({
            user: {
                username: 'alice',
                password: 'json-password-secret',
                access_token: 'json-access-secret',
                refreshToken: 'json-refresh-secret',
                profile: {
                    email: 'alice@example.com'
                }
            },
            result: 'success'
        });

        await saveHttpResponse(tempDir, {
            status: 200,
            statusText: 'OK',
            url: 'https://example.com/api',
            redirected: false,
            headers: { 'content-type': 'application/json' },
            body: originalBody,
            attempts: 1
        });

        const { body } = await readSavedResponse(tempDir);
        const parsed = JSON.parse(body);

        assert.equal(parsed.user.username, 'alice');
        assert.equal(parsed.user.password, '[REDACTED]');
        assert.equal(parsed.user.access_token, '[REDACTED]');
        assert.equal(parsed.user.refreshToken, '[REDACTED]');
        assert.equal(parsed.user.profile.email, 'alice@example.com');
        assert.equal(parsed.result, 'success');

        assert.equal(body.includes('json-password-secret'), false);
        assert.equal(body.includes('json-access-secret'), false);
        assert.equal(body.includes('json-refresh-secret'), false);
    });
});

test('Sensitive values in plain-text response bodies are redacted', async () => {
    await withTempDir(async tempDir => {
        const originalBody = [
            'status=ok',
            'access_token=text-access-secret',
            'password=text-password-secret',
            'Set-Cookie: sessionId=text-session-secret; Path=/; HttpOnly',
            'Cookie: theme=dark; authToken=text-cookie-secret',
            'Authorization: Bearer text-bearer-secret'
        ].join('\n');

        await saveHttpResponse(tempDir, {
            status: 200,
            statusText: 'OK',
            url: 'https://example.com/',
            redirected: false,
            headers: { 'content-type': 'text/plain' },
            body: originalBody,
            attempts: 1
        });

        const { body } = await readSavedResponse(tempDir);

        for (const secret of [
            'text-access-secret',
            'text-password-secret',
            'text-session-secret',
            'text-cookie-secret',
            'text-bearer-secret'
        ]) {
            assert.equal(body.includes(secret), false, `${secret} leaked`);
        }

        assert.match(body, /access_token=\[REDACTED\]/);
        assert.match(body, /password=\[REDACTED\]/);
        assert.match(body, /sessionId=\[REDACTED\]/);
        assert.match(body, /authToken=\[REDACTED\]/);
        assert.match(body, /Authorization: Bearer \[REDACTED\]/);
        assert.match(body, /theme=\[REDACTED\]/);
        assert.match(body, /status=ok/);
    });
});


test('Sensitive query values in URL headers are redacted', async () => {
    await withTempDir(async tempDir => {
        await saveHttpResponse(tempDir, {
            status: 302,
            statusText: 'Found',
            url: 'https://example.com/next?access_token=url-secret',
            redirected: true,
            headers: {
                location: '/login?token=location-secret&continue=%2Fhome',
                'content-location': 'https://example.com/private?sessionId=session-secret'
            },
            body: '',
            attempts: 1
        });

        const { metadata } = await readSavedResponse(tempDir);
        const serialized = JSON.stringify(metadata);

        for (const secret of ['url-secret', 'location-secret', 'session-secret']) {
            assert.equal(serialized.includes(secret), false, `${secret} leaked`);
        }

        assert.match(metadata.headers.location, /token=\[REDACTED\]/);
        assert.match(metadata.headers.location, /continue=%2Fhome/);
    });
});
