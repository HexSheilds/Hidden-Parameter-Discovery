import test from 'node:test';
import assert from 'node:assert/strict';
import { extractJavaScriptSource } from '../../src/extractors/javascript-extractor.js';

const cases = [
    {
        name: 'jQuery AJAX',
        source: `$.ajax({
            url: '/api/user',
            type: 'POST',
            data: { customerId: 10, emailAddress: 'test@example.com' }
        });`,
        expected: ['customerId', 'emailAddress']
    },
    {
        name: 'Fetch JSON',
        source: `fetch('/api/user', {
            method: 'POST',
            body: JSON.stringify({
                verificationCode: '123',
                accountId: 10
            })
        });`,
        expected: ['verificationCode', 'accountId']
    },
    {
        name: 'XMLHttpRequest',
        source: `const xhr = new XMLHttpRequest();
            xhr.open('POST', '/api/user');
            xhr.send(JSON.stringify({ profile: 'user', language: 'en' }));`,
        expected: ['profile', 'language']
    },
    {
        name: 'URLSearchParams',
        source: `const params = new URLSearchParams();
            params.append('searchTerm', 'test');
            params.append('pageNumber', '2');`,
        expected: ['searchTerm', 'pageNumber']
    },
    {
        name: 'FormData',
        source: `const form = new FormData();
            form.append('firstName', 'John');
            form.append('verificationCode', '123');`,
        expected: ['firstName', 'verificationCode']
    },
    {
        name: 'Axios',
        source: `axios.post('/api/user', {
            customerId: 10,
            applicationSettings: { theme: 'dark' }
        });`,
        expected: ['customerId', 'applicationSettings', 'theme']
    }
];

for (const item of cases) {
    test(item.name, () => {
        const findings = extractJavaScriptSource(item.source);

        for (const name of item.expected) {
            assert.ok(
                findings.includes(name),
                `Missing expected parameter: ${name}`
            );
        }
    });
}

test('Function and arrow function parameter names are extracted', () => {
    const source = `
        function updateProfile(userId, accountToken) {
            return userId;
        }

        const submitForm = (formData, verificationCode) => {
            return formData;
        };

        const handler = function (requestId, sessionKey) {};
    `;

    const findings = extractJavaScriptSource(source);

    for (const name of [
        'userId',
        'accountToken',
        'formData',
        'verificationCode',
        'requestId',
        'sessionKey'
    ]) {
        assert.ok(findings.includes(name), `Missing: ${name}`);
    }
});

test('Destructured function parameters are extracted', () => {
    const source = `
        function update({ userId, accountToken, profile: userProfile }) {}

        const handler = ([firstValue, secondValue]) => {};

        function configure({ settings: { theme, language } }) {}
    `;

    const findings = extractJavaScriptSource(source);

    for (const name of [
        'userId',
        'accountToken',
        'profile',
        'userProfile',
        'firstValue',
        'secondValue',
        'settings',
        'theme',
        'language'
    ]) {
        assert.ok(findings.includes(name), `Missing: ${name}`);
    }
});

test('Computed and string object keys are extracted', () => {
    const source = `
        const parameterName = 'dynamicField';

        const payload = {
            [parameterName]: 'value',
            'custom-field': true,
            normalField: 1
        };
    `;

    const findings = extractJavaScriptSource(source);

    for (const name of [
        'parameterName',
        'dynamicField',
        'custom-field',
        'normalField'
    ]) {
        assert.ok(findings.includes(name), `Missing: ${name}`);
    }
});

test('Spread object properties and nested arrays are extracted', () => {
    const source = `
        const baseData = {
            baseParameter: true
        };

        const payload = {
            ...baseData,
            nested: {
                nestedParameter: true
            },
            items: [
                { firstItemParameter: true },
                { secondItemParameter: true }
            ]
        };
    `;

    const findings = extractJavaScriptSource(source);

    for (const name of [
        'baseData',
        'baseParameter',
        'nested',
        'nestedParameter',
        'items',
        'firstItemParameter',
        'secondItemParameter'
    ]) {
        assert.ok(findings.includes(name), `Missing: ${name}`);
    }
});

test('excludes configured third-party and ambiguous script filenames from headless script analysis', async () => {
    const { isAnalyzableJavaScriptUrl } = await import('../../src/extractors/javascript-extractor.js');

    assert.equal(isAnalyzableJavaScriptUrl('https://example.com/app.js'), true);
    assert.equal(isAnalyzableJavaScriptUrl('https://example.com/vendor.js'), false);
    assert.equal(isAnalyzableJavaScriptUrl('https://example.com/bundle.js'), false);
    assert.equal(isAnalyzableJavaScriptUrl('https://example.com/scrolling-nav.js'), false);
    assert.equal(isAnalyzableJavaScriptUrl('https://example.com/thumbnail-slider.js'), false);
    assert.equal(isAnalyzableJavaScriptUrl('https://example.com/analytics.js'), false);
});
