import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const originalCwd = process.cwd();
const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hpd-config-test-'));
const configDir = path.join(tempDir, 'config');
const configPath = path.join(configDir, 'http.json');

const validConfig = {
    concurrency: 1,
    method: 'GET',
    redirect: 'follow',
    verifyTls: false,
    timeoutMs: 15000,
    delayMs: 0,
    randomDelayMs: 0,
    requestsPerMinute: 60,
    maxRetries: 2,
    extraction: {
        cookieNames: false,
        setCookieNames: false,
        headerNames: false,
        headerJsonKeys: false,
        headerValuePairs: false
    }
};

let loadHttpConfig;

before(async () => {
    await fs.mkdir(configDir, { recursive: true });
    process.chdir(tempDir);

    const moduleUrl = pathToFileURL(
        path.join(originalCwd, 'src/http/http-config.js')
    );

    ({ loadHttpConfig } = await import(moduleUrl.href));
});

after(async () => {
    process.chdir(originalCwd);
    await fs.rm(tempDir, { recursive: true, force: true });
});

async function writeConfig(config) {
    await fs.writeFile(configPath, JSON.stringify(config), 'utf8');
}

test('Valid HTTP configuration is loaded', async () => {
    await writeConfig(validConfig);

    const config = await loadHttpConfig();

    assert.deepEqual(config, validConfig);
});

test('Concurrency must be exactly 1', async () => {
    await writeConfig({ ...validConfig, concurrency: 2 });

    await assert.rejects(loadHttpConfig(), /Concurrency must be 1/);
});

test('Unsupported HTTP methods are rejected', async () => {
    for (const method of ['PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
        await writeConfig({ ...validConfig, method });

        await assert.rejects(
            loadHttpConfig(),
            /Unsupported HTTP method/
        );
    }
});

test('Supported HTTP methods are accepted', async () => {
    for (const method of ['GET', 'HEAD', 'POST']) {
        await writeConfig({ ...validConfig, method });

        const config = await loadHttpConfig();

        assert.equal(config.method, method);
    }
});

test('Invalid redirect modes are rejected', async () => {
    for (const redirect of ['invalid', 'none', 'automatic']) {
        await writeConfig({ ...validConfig, redirect });

        await assert.rejects(
            loadHttpConfig(),
            /Invalid redirect mode/
        );
    }
});

test('Supported redirect modes are accepted', async () => {
    for (const redirect of ['follow', 'manual', 'error']) {
        await writeConfig({ ...validConfig, redirect });

        const config = await loadHttpConfig();

        assert.equal(config.redirect, redirect);
    }
});

test('verifyTls must be a boolean', async () => {
    for (const verifyTls of ['false', 0, 1, null]) {
        await writeConfig({ ...validConfig, verifyTls });

        await assert.rejects(
            loadHttpConfig(),
            /verifyTls must be true or false/
        );
    }
});

test('Both TLS verification boolean values are accepted', async () => {
    for (const verifyTls of [true, false]) {
        await writeConfig({ ...validConfig, verifyTls });

        const config = await loadHttpConfig();

        assert.equal(config.verifyTls, verifyTls);
    }
});

test('Invalid numeric boundaries are rejected', async () => {
    const invalidCases = [
        ['timeoutMs', 0],
        ['timeoutMs', -1],
        ['delayMs', -1],
        ['randomDelayMs', -1],
        ['requestsPerMinute', 0],
        ['requestsPerMinute', -1],
        ['maxRetries', -1]
    ];

    for (const [field, value] of invalidCases) {
        await writeConfig({ ...validConfig, [field]: value });

        await assert.rejects(
            loadHttpConfig(),
            /Invalid HTTP configuration/,
            `${field}=${value} should be rejected`
        );
    }
});

test('Missing numeric configuration fields are rejected', async () => {
    const fields = [
        'timeoutMs',
        'delayMs',
        'randomDelayMs',
        'requestsPerMinute',
        'maxRetries'
    ];

    for (const field of fields) {
        const config = { ...validConfig };
        delete config[field];

        await writeConfig(config);

        await assert.rejects(
            loadHttpConfig(),
            /Invalid HTTP configuration/,
            `${field} must be required`
        );
    }
});

test('Non-numeric configuration values are rejected', async () => {
    const invalidCases = [
        ['timeoutMs', '15000'],
        ['delayMs', '0'],
        ['randomDelayMs', null],
        ['requestsPerMinute', '60'],
        ['maxRetries', '2']
    ];

    for (const [field, value] of invalidCases) {
        await writeConfig({ ...validConfig, [field]: value });

        await assert.rejects(
            loadHttpConfig(),
            /Invalid HTTP configuration/,
            `${field} must be numeric`
        );
    }
});

test('Fractional and non-finite retry counts are rejected', async () => {
    for (const maxRetries of [1.5, Infinity, NaN]) {
        const serialized = JSON.stringify({
            ...validConfig,
            maxRetries
        });

        await fs.writeFile(configPath, serialized, 'utf8');

        await assert.rejects(
            loadHttpConfig(),
            /Invalid HTTP configuration/
        );
    }
});

test('Malformed JSON is rejected', async () => {
    await fs.writeFile(configPath, '{"method": ', 'utf8');

    await assert.rejects(loadHttpConfig(), SyntaxError);
});

test('Missing configuration file is reported', async () => {
    await fs.rm(configPath, { force: true });

    await assert.rejects(loadHttpConfig(), /ENOENT/);
});


test('Extraction source options must be booleans and known', async () => {
    for (const extraction of [
        { cookieNames: 'yes' },
        { headerJsonKeys: 1 },
        { unknownOption: true },
        []
    ]) {
        await writeConfig({ ...validConfig, extraction });
        await assert.rejects(loadHttpConfig(), /extraction/);
    }
});

test('Missing extraction options default to disabled', async () => {
    const config = { ...validConfig };
    delete config.extraction;
    await writeConfig(config);
    const loaded = await loadHttpConfig();
    assert.deepEqual(loaded.extraction, {
        cookieNames: false,
        setCookieNames: false,
        headerNames: false,
        headerJsonKeys: false,
        headerValuePairs: false
    });
});
