import test from 'node:test';
import assert from 'node:assert/strict';
import { parseUrlList, parseBurpSitemap, parseRawHttpRequest, parseRawHttpResponse } from '../../src/core/import-parsers.js';

test('parses and deduplicates URL list entries while ignoring comments', () => {
    assert.deepEqual(parseUrlList('# comment\nhttps://example.com/a\n\nhttps://example.com/a\nhttp://example.org'), [
        'https://example.com/a', 'http://example.org/'
    ]);
});

test('rejects invalid non-empty URL list entries', () => {
    assert.throws(() => parseUrlList('https://example.com\nnot-a-url'), /Invalid URL in input list/);
});

test('extracts and deduplicates URLs from a Burp-style XML sitemap', () => {
    const xml = `<?xml version="1.0"?><items><item><url>https://example.com/a</url></item><item><url>https://example.com/b</url></item></items>`;
    assert.deepEqual(parseBurpSitemap(xml), ['https://example.com/a', 'https://example.com/b']);
});

test('parses origin-form raw HTTP requests and preserves repeated headers', () => {
    const request = parseRawHttpRequest([
        'POST /submit?returnTo=%2Fhome HTTP/1.1', 'Host: example.com',
        'Content-Type: application/json', 'X-Trace: first', 'X-Trace: second', '',
        '{"accountId":"123","profile":{"displayName":"A"}}'
    ].join('\r\n'));
    assert.equal(request.url, 'http://example.com/submit?returnTo=%2Fhome');
    assert.equal(request.method, 'POST');
    assert.deepEqual(request.headers.filter(([name]) => name === 'X-Trace'), [['X-Trace', 'first'], ['X-Trace', 'second']]);
    assert.match(request.body, /accountId/);
});

test('supports HTTPS origin override and validates Host consistency', () => {
    const request = parseRawHttpRequest('GET /account HTTP/1.1\r\nHost: example.com\r\n\r\n', 'https://example.com');
    assert.equal(request.url, 'https://example.com/account');
    assert.throws(() => parseRawHttpRequest('GET /account HTTP/1.1\r\nHost: other.example\r\n\r\n', 'https://example.com'), /does not match/);
});

test('parses raw HTTP responses and preserves multiple Set-Cookie values', () => {
    const response = parseRawHttpResponse([
        'HTTP/1.1 200 OK', 'Content-Type: application/json',
        'Set-Cookie: session=secret; HttpOnly', 'Set-Cookie: preference=dark', '',
        '{"userId":"1","accessToken":"secret"}'
    ].join('\r\n'), 'https://example.com/api');
    assert.equal(response.status, 200);
    assert.equal(response.setCookie.length, 2);
    assert.equal(response.url, 'https://example.com/api');
});
