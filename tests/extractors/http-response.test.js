import test from 'node:test';
import assert from 'node:assert/strict';
import { extractHttpResponse } from '../../src/extractors/http-response-extractor.js';

test('Nested JSON response keys', () => {
    const result = extractHttpResponse({
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            profile: {
                customerId: 10,
                emailAddress: 'test@example.com'
            },
            success: true
        })
    });

    for (const name of ['profile', 'customerId', 'emailAddress', 'success']) {
        assert.ok(result.includes(name), `Missing: ${name}`);
    }
});

test('Non-JSON response is ignored', () => {
    const result = extractHttpResponse({
        headers: { 'content-type': 'text/html' },
        body: '{"customerId":10}'
    });

    assert.deepEqual(result, []);
});

test('JSON response keys are extracted regardless of their values', () => {
    const result = extractHttpResponse({
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            empty: '',
            missing: null,
            disabled: false,
            count: 0,
            enabled: true
        })
    });

    for (const name of ['empty', 'missing', 'disabled', 'count', 'enabled']) {
        assert.ok(result.includes(name), `Missing: ${name}`);
    }
});

test('Nested JSON keys inside arrays are extracted', () => {
    const result = extractHttpResponse({
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            items: [
                { customerId: 10 },
                { emailAddress: 'test@example.com' }
            ]
        })
    });

    for (const name of ['items', 'customerId', 'emailAddress']) {
        assert.ok(result.includes(name), `Missing: ${name}`);
    }
});

test('Unusual JSON response keys are preserved', () => {
    const result = extractHttpResponse({
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            'user.name': 'a',
            'user[name]': 'b',
            'filter[status]': 'c',
            'item[]': 'd',
            'param-name': 'e',
            user_id: 'f',
            'x.y.z': 'g'
        })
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

test('VIEWSTATE JSON keys are ignored', () => {
    const result = extractHttpResponse({
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            __VIEWSTATE: 'abc',
            __VIEWSTATEGENERATOR: 'xyz',
            customerId: 10
        })
    });

    assert.ok(!result.includes('__VIEWSTATE'));
    assert.ok(!result.includes('__VIEWSTATEGENERATOR'));
    assert.ok(result.includes('customerId'));
});

test('JSON response keys are extracted with application/problem+json', () => {
    const result = extractHttpResponse({
        headers: { 'content-type': 'application/problem+json' },
        body: JSON.stringify({
            errorCode: 'INVALID_INPUT',
            details: { fieldName: 'email' }
        })
    });

    assert.ok(result.includes('errorCode'));
    assert.ok(result.includes('details'));
    assert.ok(result.includes('fieldName'));
});
