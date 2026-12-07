import test from 'node:test';
import assert from 'node:assert/strict';

import { getArguments } from '../../src/cli/arguments.js';

test('returns interactive mode when no arguments are provided', () => {
    assert.deepEqual(getArguments([]), {
        help: false,
        version: false,
        headless: false,
        target: null,
        headers: {},
        urlsFile: null,
        burpSitemapFile: null,
        rawRequestFile: null,
        offlinePath: null,
        urlOverride: null
    });
});

test('accepts a direct target URL', () => {
    assert.deepEqual(
        getArguments(['https://example.com']),
        {
            help: false,
            version: false,
            headless: false,
            target: 'https://example.com',
            headers: {},
            urlsFile: null,
            burpSitemapFile: null,
            rawRequestFile: null,
            offlinePath: null,
            urlOverride: null
        }
    );
});

test('supports help aliases', () => {
    assert.equal(getArguments(['--help']).help, true);
    assert.equal(getArguments(['-h']).help, true);
});

test('supports version aliases', () => {
    assert.equal(getArguments(['--version']).version, true);
    assert.equal(getArguments(['-v']).version, true);
});

test('rejects unknown options', () => {
    assert.throws(
        () => getArguments(['--unknown']),
        /Unknown option/
    );
});

test('rejects multiple target URLs', () => {
    assert.throws(
        () => getArguments([
            'https://example.com',
            'https://example.org'
        ]),
        /Only one target URL/
    );
});

test('rejects combining help and version', () => {
    assert.throws(
        () => getArguments(['--help', '--version']),
        /cannot be used together/
    );
});

test('rejects combining help with a target', () => {
    assert.throws(
        () => getArguments(['--help', 'https://example.com']),
        /cannot be combined/
    );
});

test('rejects non-array arguments', () => {
    assert.throws(
        () => getArguments('https://example.com'),
        /Arguments must be an array/
    );
});

test('accepts headless mode with one target URL', () => {
    assert.deepEqual(
        getArguments(['--headless', 'https://example.com']),
        {
            help: false,
            version: false,
            headless: true,
            target: 'https://example.com',
            headers: {},
            urlsFile: null,
            burpSitemapFile: null,
            rawRequestFile: null,
            offlinePath: null,
            urlOverride: null
        }
    );
});

test('requires a target URL when headless mode is selected', () => {
    assert.throws(
        () => getArguments(['--headless']),
        /requires a target URL/
    );
});


test('accepts one or more custom headers for a target', () => {
    assert.deepEqual(
        getArguments([
            '--headless',
            'https://example.com',
            '--header',
            'X-Api-Key: abc:123',
            '--header=Accept-Language: en-US'
        ]),
        {
            help: false,
            version: false,
            headless: true,
            target: 'https://example.com',
            headers: {
                'X-Api-Key': 'abc:123',
                'Accept-Language': 'en-US'
            },
            urlsFile: null,
            burpSitemapFile: null,
            rawRequestFile: null,
            offlinePath: null,
            urlOverride: null
        }
    );
});

test('rejects malformed custom headers', () => {
    assert.throws(
        () => getArguments(['https://example.com', '--header', 'MissingColon']),
        /Name: value/
    );
    assert.throws(
        () => getArguments(['https://example.com', '--header', 'Bad Header: value']),
        /Invalid custom header name/
    );
});

test('does not allow overriding browser-managed headers', () => {
    for (const header of ['User-Agent: custom', 'Host: example.com', 'Content-Length: 1']) {
        assert.throws(
            () => getArguments(['https://example.com', '--header', header]),
            /managed by the HTTP client or browser/
        );
    }
});

test('custom headers require a target URL', () => {
    assert.throws(
        () => getArguments(['--header', 'X-Test: value']),
        /requires a target URL/
    );
});


test('supports URL list, Burp sitemap, raw request and offline modes', () => {
    assert.equal(getArguments(['--urls', 'urls.txt']).urlsFile, 'urls.txt');
    assert.equal(getArguments(['--burp-sitemap', 'site.xml']).burpSitemapFile, 'site.xml');
    assert.equal(getArguments(['--raw-request', 'request.txt']).rawRequestFile, 'request.txt');
    assert.deepEqual(getArguments(['--offline', 'response.txt', '--url', 'https://example.com']), {
        help: false, version: false, headless: false, target: null, headers: {},
        urlsFile: null, burpSitemapFile: null, rawRequestFile: null,
        offlinePath: 'response.txt', urlOverride: 'https://example.com'
    });
});

test('allows headless and custom headers with URL list mode', () => {
    const options = getArguments(['--headless', '--urls', 'urls.txt', '--header', 'X-Test: value']);
    assert.equal(options.headless, true);
    assert.equal(options.urlsFile, 'urls.txt');
    assert.equal(options.headers['X-Test'], 'value');
});

test('rejects conflicting import modes and incompatible flags', () => {
    assert.throws(() => getArguments(['--urls', 'urls.txt', '--offline', 'response.txt']), /Choose only one input mode/);
    assert.throws(() => getArguments(['--offline', 'response.txt', '--headless']), /cannot be combined/);
    assert.throws(() => getArguments(['--url', 'https://example.com']), /only be used with --offline/);
});

test('merges repeated custom headers case-insensitively using the last value', () => {
    const options = getArguments(['https://example.com', '--header', 'X-Trace: first', '--header', 'x-trace: second']);
    assert.deepEqual(options.headers, { 'x-trace': 'second' });
});
