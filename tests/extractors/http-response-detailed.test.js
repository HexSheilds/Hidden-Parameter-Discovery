import test from 'node:test';
import assert from 'node:assert/strict';

import {
    extractHttpResponseDetailed
} from '../../src/extractors/http-response-extractor.js';

test('Set-Cookie extracts cookie names without values or attributes', () => {
    const records = extractHttpResponseDetailed({
        headers: {
            'content-type': 'text/plain'
        },
        setCookie: [
            'csrfToken=SECRET_CSRF; Path=/; HttpOnly; Secure; SameSite=Lax',
            'sessionId=SECRET_SESSION; Path=/; Max-Age=3600',
            'trackingId=SECRET_TRACKING; Domain=example.com; Priority=High'
        ],
        body: ''
    }, { setCookieNames: true });

    assert.deepEqual(
        records.map(item => item.name).sort(),
        ['csrfToken', 'sessionId', 'trackingId']
    );

    for (const record of records) {
        assert.equal(record.source.protocol, 'HTTP');
        assert.equal(record.source.direction, 'Response');
        assert.equal(record.source.location, 'Set-Cookie');
        assert.deepEqual(record.testingLocations, ['Cookie']);
    }

    const serialized = JSON.stringify(records);

    for (const secret of [
        'SECRET_CSRF',
        'SECRET_SESSION',
        'SECRET_TRACKING',
        'Path',
        'HttpOnly',
        'SameSite',
        'Max-Age',
        'example.com'
    ]) {
        assert.ok(!serialized.includes(secret), `Sensitive or attribute data leaked: ${secret}`);
    }
});

test('Cookie names resembling standard attributes are not incorrectly discarded', () => {
    const records = extractHttpResponseDetailed({
        setCookie: [
            'Path=applicationValue; HttpOnly',
            'Secure=applicationValue; SameSite=Lax',
            'SameSite=applicationValue; Path=/',
            'sessionId=abc; Secure'
        ],
        headers: {},
        body: ''
    }, { setCookieNames: true });

    assert.deepEqual(
        records.map(item => item.name).sort(),
        ['Path', 'SameSite', 'Secure', 'sessionId']
    );
});

test('Multiple Set-Cookie response headers are extracted independently', () => {
    const records = extractHttpResponseDetailed({
        headers: {
            'set-cookie': [
                'firstCookie=FIRST_SECRET; Path=/',
                'secondCookie=SECOND_SECRET; HttpOnly',
                'thirdCookie=THIRD_SECRET; Secure'
            ]
        },
        body: ''
    }, { setCookieNames: true });

    assert.deepEqual(
        records.map(item => item.name).sort(),
        ['firstCookie', 'secondCookie', 'thirdCookie']
    );

    const serialized = JSON.stringify(records);

    for (const secret of ['FIRST_SECRET', 'SECOND_SECRET', 'THIRD_SECRET']) {
        assert.ok(!serialized.includes(secret));
    }
});

test('Set-Cookie fallback supports a single header value', () => {
    const records = extractHttpResponseDetailed({
        headers: {
            'set-cookie': 'refreshToken=SECRET_VALUE; Path=/; HttpOnly'
        },
        body: ''
    }, { setCookieNames: true });

    assert.ok(records.some(item => item.name === 'refreshToken'));
    assert.ok(!JSON.stringify(records).includes('SECRET_VALUE'));
});

test('Response JSON keys retain Body testing location', () => {
    const records = extractHttpResponseDetailed({
        headers: {
            'content-type': 'application/json'
        },
        body: JSON.stringify({
            account: {
                accountId: 123
            }
        })
    });

    for (const name of ['account', 'accountId']) {
        const record = records.find(item => item.name === name);

        assert.ok(record);
        assert.equal(record.source.location, 'JSON Body');
        assert.deepEqual(record.testingLocations, ['Body']);
    }
});

test('Response custom header extracts nested JSON keys and key=value names only', () => {
    const records = extractHttpResponseDetailed({
        headers: {
            'X-JSON': JSON.stringify({
                userId: '123',
                role: 'admin',
                accessToken: 'SECRET_TOKEN',
                settings: {
                    tenantId: 42,
                    region: 'eu'
                }
            }),
            'X-Context': 'tenantId=42; region=eu; feature=beta',
            'content-type': 'text/plain'
        },
        body: ''
    }, { headerNames: true, headerJsonKeys: true, headerValuePairs: true });

    const names = records.map(item => item.name);

    for (const name of [
        'X-JSON', 'X-Context',
        'userId', 'role', 'accessToken',
        'settings', 'tenantId', 'region', 'feature'
    ]) {
        assert.ok(names.includes(name), `Missing ${name}`);
    }

    assert.ok(!names.includes('admin'));
    assert.ok(!JSON.stringify(records).includes('SECRET_TOKEN'));

    const jsonKey = records.find(
        item => item.name === 'userId'
    );

    assert.equal(jsonKey.source.location, 'Response Header Value');
    assert.equal(jsonKey.source.headerName, 'X-JSON');
    assert.deepEqual(jsonKey.testingLocations, ['Header']);

    const pairKey = records.find(
        item => item.name === 'feature'
    );

    assert.equal(pairKey.source.location, 'Response Header Value');
    assert.equal(pairKey.source.headerName, 'X-Context');
    assert.deepEqual(pairKey.testingLocations, ['Header']);
});

test('Response NDJSON extracts keys from every line', () => {
    const records = extractHttpResponseDetailed({
        headers: {
            'content-type': 'application/x-ndjson'
        },
        body: [
            JSON.stringify({ userId: 1, role: 'admin' }),
            JSON.stringify({ tenant: { region: 'eu' } })
        ].join('\n')
    });

    const names = records.map(item => item.name);

    for (const name of ['userId', 'role', 'tenant', 'region']) {
        assert.ok(names.includes(name), `Missing ${name}`);
    }

    assert.ok(!names.includes('admin'));

    const region = records.find(item => item.name === 'region');

    assert.equal(region.source.location, 'NDJSON Body');
    assert.deepEqual(region.testingLocations, ['Body']);
});


test('Set-Cookie and all custom response header-derived names are disabled by default', () => {
    const records = extractHttpResponseDetailed({
        headers: {
            'set-cookie': 'sessionId=SECRET',
            'X-Custom': 'tenantId=1',
            'X-JSON': JSON.stringify({ hiddenHeaderKey: true }),
            'content-type': 'application/json'
        },
        setCookie: ['refreshToken=SECRET'],
        body: JSON.stringify({ bodyParam: true })
    });
    assert.deepEqual(records.map(item => item.name).sort(), ['bodyParam']);
});


test('Response extraction switches are independent', () => {
    const response = {
        headers: {
            'set-cookie': 'responseCookie=secret',
            'X-Custom': JSON.stringify({ responseHeaderJsonParam: true }),
            'content-type': 'text/plain'
        },
        setCookie: ['responseCookie=secret'],
        body: ''
    };
    const cookieOnly = extractHttpResponseDetailed(response, { setCookieNames: true });
    assert.deepEqual(cookieOnly.map(item => item.name), ['responseCookie']);

    const jsonOnly = extractHttpResponseDetailed(response, { headerJsonKeys: true });
    assert.deepEqual(jsonOnly.map(item => item.name), ['responseHeaderJsonParam']);

    const headerNameOnly = extractHttpResponseDetailed(response, { headerNames: true });
    assert.deepEqual(headerNameOnly.map(item => item.name), ['X-Custom']);
});
