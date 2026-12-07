import test from 'node:test';
import assert from 'node:assert/strict';
import { extractHttpRequest } from '../../src/extractors/http-request-extractor.js';

test('HTTP Query parameters', () => {
    const result = extractHttpRequest({
        url: 'https://example.com/?customerId=10&pageNumber=2'
    });

    assert.deepEqual(result.sort(), ['customerId', 'pageNumber']);
});

test('URL encoded body', () => {
    const result = extractHttpRequest({
        url: 'https://example.com/',
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'emailAddress=test&verificationCode=123'
    });

    assert.ok(result.includes('emailAddress'));
    assert.ok(result.includes('verificationCode'));
});

test('Nested JSON body', () => {
    const result = extractHttpRequest({
        url: 'https://example.com/',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            profile: { customerId: 10 }
        })
    });

    assert.ok(result.includes('profile'));
    assert.ok(result.includes('customerId'));
});

test('GET query parameters with empty values are extracted', () => {
    const result = extractHttpRequest({
        url: 'https://example.com/?name=&token=&email=test@example.com'
    });

    assert.deepEqual(
        result.sort(),
        ['email', 'name', 'token']
    );
});

test('GET encoded parameter names are decoded', () => {
    const result = extractHttpRequest({
        url: 'https://example.com/?user%4Eame=test&filter%5Bstatus%5D=active'
    });

    assert.ok(result.includes('userName'));
    assert.ok(result.includes('filter[status]'));
});

test('GET unusual parameter names are preserved', () => {
    const result = extractHttpRequest({
        url: 'https://example.com/?user.name=1&user%5Bname%5D=2&filter%5Bstatus%5D=3&item%5B%5D=4&param-name=5&user_id=6&x.y.z=7'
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
        assert.ok(result.includes(name), `Missing parameter: ${name}`);
    }
});

test('GET VIEWSTATE parameters are ignored', () => {
    const result = extractHttpRequest({
        url: 'https://example.com/?__VIEWSTATE=abc&__VIEWSTATEGENERATOR=xyz'
    });

    assert.ok(!result.includes('__VIEWSTATE'));
    assert.ok(!result.includes('__VIEWSTATEGENERATOR'));
});
