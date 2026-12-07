import test from 'node:test';
import assert from 'node:assert/strict';
import {
    extractRedirectParameters
} from '../../src/extractors/redirect-extractor.js';

test('Original and final URL parameters', () => {
    const result = extractRedirectParameters({
        originalUrl: 'https://example.com/login?returnUrl=%2Fdashboard',
        finalUrl: 'https://example.com/dashboard?sessionId=123'
    });

    assert.ok(result.includes('returnUrl'));
    assert.ok(result.includes('sessionId'));
});

test('Redirect Location header parameters', () => {
    const result = extractRedirectParameters({
        originalUrl: 'https://example.com/login',
        finalUrl: 'https://example.com/login',
        headers: {
            location: 'https://example.com/callback?code=123&state=abc'
        }
    });

    assert.ok(result.includes('code'));
    assert.ok(result.includes('state'));
});

test('Nested redirect URL parameters', () => {
    const result = extractRedirectParameters({
        originalUrl: 'https://example.com/login',
        finalUrl: 'https://example.com/callback?next=%2Fprofile%3FaccountId%3D10'
    });

    assert.ok(result.includes('next'));
    assert.ok(result.includes('accountId'));
});

test('Duplicate redirect parameters are removed', () => {
    const result = extractRedirectParameters({
        originalUrl: 'https://example.com/?customerId=1',
        finalUrl: 'https://example.com/?customerId=2'
    });

    assert.equal(result.filter(name => name === 'customerId').length, 1);
});

test('Empty redirect query parameters are extracted', () => {
    const result = extractRedirectParameters({
        originalUrl: 'https://example.com/login?token=&state=&code=123'
    });

    for (const name of ['token', 'state', 'code']) {
        assert.ok(result.includes(name), `Missing: ${name}`);
    }
});

test('Encoded redirect parameter names are decoded', () => {
    const result = extractRedirectParameters({
        originalUrl: 'https://example.com/login?user%4Eame=test&filter%5Bstatus%5D=active'
    });

    assert.ok(result.includes('userName'));
    assert.ok(result.includes('filter[status]'));
});

test('Unusual redirect parameter names are preserved', () => {
    const result = extractRedirectParameters({
        originalUrl: 'https://example.com/?user.name=1&user%5Bname%5D=2&filter%5Bstatus%5D=3&item%5B%5D=4&param-name=5&user_id=6&x.y.z=7'
    });

    for (const name of [
        'user.name',
        'user[name]',
        'filter[status]',
        'item[]',
        'param-name',
        'user_id',
        'x.y.z'
    ]) {
        assert.ok(result.includes(name), `Missing: ${name}`);
    }
});

test('VIEWSTATE redirect parameters are ignored', () => {
    const result = extractRedirectParameters({
        originalUrl: 'https://example.com/?__VIEWSTATE=abc&__VIEWSTATEGENERATOR=xyz'
    });

    assert.ok(!result.includes('__VIEWSTATE'));
    assert.ok(!result.includes('__VIEWSTATEGENERATOR'));
});

test('Encoded nested redirect URL parameters are extracted', () => {
    const result = extractRedirectParameters({
        originalUrl: 'https://example.com/login',
        finalUrl: 'https://example.com/callback?next=%2Fprofile%3Fuser%255Bname%255D%3Dtest'
    });

    assert.ok(result.includes('next'));
    assert.ok(result.includes('user[name]'));
});
