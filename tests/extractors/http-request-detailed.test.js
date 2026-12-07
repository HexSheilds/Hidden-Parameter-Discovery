import test from 'node:test';
import assert from 'node:assert/strict';

import {
    extractHttpRequestDetailed
} from '../../src/extractors/http-request-extractor.js';

test('Request Cookie extracts names only, never values', () => {
    const records = extractHttpRequestDetailed({
        url: 'https://example.com/',
        headers: {
            cookie: 'sessionId=SECRET_SESSION; theme=dark; trackingId=SECRET_TRACKING'
        }
    }, { cookieNames: true });

    assert.deepEqual(
        records.map(item => item.name).sort(),
        ['sessionId', 'theme', 'trackingId']
    );

    assert.ok(records.every(item =>
        item.source.direction === 'Request' &&
        item.source.location === 'Cookie' &&
        item.testingLocations.includes('Cookie')
    ));

    const serialized = JSON.stringify(records);

    assert.ok(!serialized.includes('SECRET_SESSION'));
    assert.ok(!serialized.includes('SECRET_TRACKING'));
    assert.ok(!serialized.includes('dark'));
});

test('Structured custom request header keys use Header testing location', () => {
    const records = extractHttpRequestDetailed({
        url: 'https://example.com/',
        headers: {
            'X-Custom-Data': JSON.stringify({
                accountId: 123,
                nested: {
                    sessionKey: 'SECRET_TOKEN'
                }
            })
        }
    }, { headerNames: true, headerJsonKeys: true });

    for (const name of ['X-Custom-Data', 'accountId', 'nested', 'sessionKey']) {
        assert.ok(records.some(item => item.name === name), `Missing ${name}`);
    }

    for (const name of ['accountId', 'nested', 'sessionKey']) {
        const record = records.find(item => item.name === name);

        assert.equal(record.source.location, 'Request Header Value');
        assert.deepEqual(record.testingLocations, ['Header']);
        assert.equal(record.source.headerName, 'X-Custom-Data');
    }

    assert.ok(!JSON.stringify(records).includes('SECRET_TOKEN'));
});

test('Request Cookie names that resemble Set-Cookie attributes are preserved', () => {
    const records = extractHttpRequestDetailed({
        url: 'https://example.com/',
        headers: {
            cookie: 'Path=/; Secure=custom; SameSite=value; sessionId=abc'
        }
    }, { cookieNames: true });

    const names = records.map(item => item.name);

    for (const name of ['Path', 'Secure', 'SameSite', 'sessionId']) {
        assert.ok(names.includes(name), `Missing Cookie name ${name}`);
    }
});

test('Standard request headers are not extracted as parameters', () => {
    const records = extractHttpRequestDetailed({
        url: 'https://example.com/',
        headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'User-Agent': 'HiddenParameterDiscovery-Test/1.0'
        }
    });

    assert.deepEqual(records, []);
});

test('Request header extracts nested JSON keys and key=value names only', () => {
    const records = extractHttpRequestDetailed({
        url: 'https://example.com/',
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
            'X-Context': 'tenantId=42; region=eu; feature=beta'
        }
    }, { headerNames: true, headerJsonKeys: true, headerValuePairs: true });

    const names = records.map(item => item.name);

    for (const name of [
        'userId', 'role', 'accessToken',
        'settings', 'tenantId', 'region', 'feature'
    ]) {
        assert.ok(names.includes(name), `Missing ${name}`);
    }

    assert.ok(!names.includes('admin'));
    assert.ok(!names.includes('SECRET_TOKEN'));
    assert.ok(!JSON.stringify(records).includes('SECRET_TOKEN'));

    const jsonKey = records.find(
        item => item.name === 'userId'
    );

    assert.equal(jsonKey.source.location, 'Request Header Value');
    assert.equal(jsonKey.source.headerName, 'X-JSON');
    assert.deepEqual(jsonKey.testingLocations, ['Header']);

    const pairKey = records.find(
        item => item.name === 'feature'
    );

    assert.equal(pairKey.source.location, 'Request Header Value');
    assert.equal(pairKey.source.headerName, 'X-Context');
    assert.deepEqual(pairKey.testingLocations, ['Header']);
});


test('URL-encoded body extracts decoded names without values', () => {
    const records = extractHttpRequestDetailed({
        url: 'https://example.com/',
        method: 'POST',
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: [
            'user%4Eame=SECRET_USER',
            'filter%5Bstatus%5D=active',
            'emptyValue=',
            'duplicate=first',
            'duplicate=second',
            'user.name=SECRET_EMAIL',
            'plus+name=SECRET_VALUE'
        ].join('&')
    });

    const names = records.map(item => item.name).sort();

    assert.deepEqual(names, [
        'duplicate',
        'emptyValue',
        'filter[status]',
        'plus name',
        'user.name',
        'userName'
    ]);

    assert.ok(records.every(item =>
        item.source.direction === 'Request' &&
        item.source.location === 'URL-Encoded Body' &&
        item.testingLocations.includes('Body')
    ));

    const serialized = JSON.stringify(records);

    for (const secret of [
        'SECRET_USER',
        'SECRET_EMAIL',
        'SECRET_VALUE',
        'active',
        'first',
        'second'
    ]) {
        assert.ok(!serialized.includes(secret));
    }
});

test('URL-encoded body preserves unusual and empty parameter names', () => {
    const records = extractHttpRequestDetailed({
        url: 'https://example.com/',
        headers: {
            'content-type': 'application/x-www-form-urlencoded; charset=UTF-8'
        },
        body: '=emptyName&[]=arrayName&item%5B%5D=value&x.y.z=1'
    });

    const names = records.map(item => item.name);

    for (const name of ['[]', 'item[]', 'x.y.z']) {
        assert.ok(names.includes(name), `Missing parameter: ${name}`);
    }

    assert.ok(!names.includes(''));
});

test('Multipart form extracts text fields and file field names only', () => {
    const boundary = '----HiddenParameterDiscoveryBoundary7MA4YWxk';
    const body = [
        `--${boundary}`,
        'Content-Disposition: form-data; name="username"',
        '',
        'SECRET_USERNAME',
        `--${boundary}`,
        'Content-Disposition: form-data; name="csrfToken"',
        '',
        'SECRET_CSRF_TOKEN',
        `--${boundary}`,
        'Content-Disposition: form-data; name="upload"; filename="secret-document.pdf"',
        'Content-Type: application/pdf',
        '',
        'SECRET_FILE_CONTENT',
        `--${boundary}`,
        'Content-Disposition: form-data; name="emptyField"',
        '',
        '',
        `--${boundary}--`,
        ''
    ].join('\r\n');

    const records = extractHttpRequestDetailed({
        url: 'https://example.com/upload',
        method: 'POST',
        headers: {
            'Content-Type': `multipart/form-data; boundary="${boundary}"`
        },
        body
    });

    const names = records.map(item => item.name).sort();

    assert.deepEqual(names, [
        'csrfToken',
        'emptyField',
        'upload',
        'username'
    ]);

    assert.ok(records.every(item =>
        item.source.direction === 'Request' &&
        item.source.location === 'Multipart Form' &&
        item.testingLocations.includes('Body')
    ));

    const serialized = JSON.stringify(records);

    for (const secret of [
        'SECRET_USERNAME',
        'SECRET_CSRF_TOKEN',
        'SECRET_FILE_CONTENT',
        'secret-document.pdf',
        'application/pdf'
    ]) {
        assert.ok(!serialized.includes(secret));
    }
});

test('Multipart form supports unquoted boundaries and repeated field names', () => {
    const boundary = 'FormBoundary123';

    const body = [
        `--${boundary}`,
        'Content-Disposition: form-data; name="tag"',
        '',
        'first-secret-value',
        `--${boundary}`,
        'Content-Disposition: form-data; name="tag"',
        '',
        'second-secret-value',
        `--${boundary}--`,
        ''
    ].join('\r\n');

    const records = extractHttpRequestDetailed({
        url: 'https://example.com/',
        headers: {
            'content-type': `multipart/form-data; boundary=${boundary}`
        },
        body
    });

    assert.equal(
        records.filter(item => item.name === 'tag').length,
        1
    );

    assert.ok(!JSON.stringify(records).includes('secret-value'));
});

test('Multipart form decodes escaped quotes in field names', () => {
    const boundary = 'EscapedBoundary';

    const body = [
        `--${boundary}`,
        'Content-Disposition: form-data; name="field\\"quoted"',
        '',
        'SECRET_VALUE',
        `--${boundary}--`,
        ''
    ].join('\r\n');

    const records = extractHttpRequestDetailed({
        url: 'https://example.com/',
        headers: {
            'content-type': `multipart/form-data; boundary="${boundary}"`
        },
        body
    });

    assert.ok(records.some(item => item.name === 'field"quoted'));
    assert.ok(!JSON.stringify(records).includes('SECRET_VALUE'));
});

test('Multipart form without a boundary does not invent field names', () => {
    const records = extractHttpRequestDetailed({
        url: 'https://example.com/',
        headers: {
            'content-type': 'multipart/form-data'
        },
        body: [
            'Content-Disposition: form-data; name="shouldNotBeFound"',
            '',
            'value'
        ].join('\r\n')
    });

    assert.deepEqual(records, []);
});

test('Request NDJSON extracts keys from every line', () => {
    const records = extractHttpRequestDetailed({
        url: 'https://example.com/',
        headers: {
            'Content-Type': 'application/x-ndjson'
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
});


test('Cookie and all custom header-derived names are disabled by default', () => {
    const records = extractHttpRequestDetailed({
        url: 'https://example.com/?queryParam=1',
        headers: {
            Cookie: 'sessionId=SECRET',
            'X-Custom': 'tenantId=1',
            'X-JSON': JSON.stringify({ hiddenHeaderKey: true })
        }
    });
    assert.deepEqual(records.map(item => item.name), ['queryParam']);
});


test('Request extraction switches are independent', () => {
    const request = {
        url: 'https://example.com/',
        headers: {
            Cookie: 'cookieParam=secret',
            'X-Custom': JSON.stringify({ headerJsonParam: true })
        }
    };
    const cookieOnly = extractHttpRequestDetailed(request, { cookieNames: true });
    assert.deepEqual(cookieOnly.map(item => item.name), ['cookieParam']);

    const jsonOnly = extractHttpRequestDetailed(request, { headerJsonKeys: true });
    assert.deepEqual(jsonOnly.map(item => item.name), ['headerJsonParam']);

    const headerNameOnly = extractHttpRequestDetailed(request, { headerNames: true });
    assert.deepEqual(headerNameOnly.map(item => item.name), ['X-Custom']);
});
