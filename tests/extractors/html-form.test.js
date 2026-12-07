import test from 'node:test';
import assert from 'node:assert/strict';
import {
    extractHtmlForms,
    extractHtmlLinks
} from '../../src/extractors/html-form-extractor.js';

test('HTML form names and IDs', () => {
    const html = `
        <form>
            <input name="customerId" id="customer-field">
            <select name="accountType" id="account-select"></select>
            <textarea name="message"></textarea>
            <button name="submitAction" id="submit-button"></button>
        </form>
    `;

    const result = extractHtmlForms(html);

    for (const name of [
        'customerId',
        'customer-field',
        'accountType',
        'account-select',
        'message',
        'submitAction',
        'submit-button'
    ]) {
        assert.ok(result.includes(name), `Missing: ${name}`);
    }
});

test('HTML form extraction ignores class attributes', () => {
    const html = `
        <form>
            <input class="emailAddress">
            <input name="customerId">
        </form>
    `;

    const result = extractHtmlForms(html);

    assert.ok(result.includes('customerId'));
    assert.ok(!result.includes('emailAddress'));
});

test('HTML links with relative and absolute URLs', () => {
    const html = `
        <a href="/search?searchTerm=test">Search</a>
        <a href="https://example.com/profile?accountId=10">Profile</a>
        <a href="../orders?pageNumber=2">Orders</a>
        <area href="/map?locationId=5">
    `;

    const result = extractHtmlLinks(html, 'https://example.com/app/');

    for (const name of [
        'searchTerm',
        'accountId',
        'pageNumber',
        'locationId'
    ]) {
        assert.ok(result.includes(name), `Missing: ${name}`);
    }
});

test('Duplicate HTML parameters are removed', () => {
    const html = `
        <a href="/first?customerId=1"></a>
        <a href="/second?customerId=2"></a>
    `;

    const result = extractHtmlLinks(html, 'https://example.com/');

    assert.equal(result.filter(name => name === 'customerId').length, 1);
});

test('HTML source extracts form controls outside forms', async () => {
    const { extractHtmlSourceDetails } =
        await import('../../src/extractors/html-form-extractor.js');

    const result = extractHtmlSourceDetails(`
        <input name="outsideFormName" id="outsideFormId" form="mainForm">
        <textarea name="standaloneMessage"></textarea>
    `);

    assert.deepEqual(
        result.htmlAttributes.sort(),
        ['outsideFormId', 'outsideFormName', 'standaloneMessage'].sort()
    );
});

test('HTML source extracts explicitly meaningful data attributes', async () => {
    const { extractHtmlSourceDetails } =
        await import('../../src/extractors/html-form-extractor.js');

    const result = extractHtmlSourceDetails(`
        <div
            data-param="searchParameter"
            data-parameter="accountParameter"
            data-field="profileField"
            data-name="customName">
        </div>
        <div data-id="notAParameter" class="ignoredClass"></div>
    `);

    assert.deepEqual(
        result.dataAttributes.sort(),
        [
            'searchParameter',
            'accountParameter',
            'profileField',
            'customName'
        ].sort()
    );

    assert.ok(!result.dataAttributes.includes('notAParameter'));
    assert.ok(!result.dataAttributes.includes('ignoredClass'));
});

test('HTML source extracts parameter names from relevant meta tags only', async () => {
    const { extractHtmlSourceDetails } =
        await import('../../src/extractors/html-form-extractor.js');

    const result = extractHtmlSourceDetails(`
        <meta name="csrf-param" content="_csrf">
        <meta name="request-parameter" content="requestToken">
        <meta name="description" content="ordinary description">
        <meta name="csrf-token" content="sensitive-token-value">
    `);

    assert.deepEqual(
        result.metaParameters.sort(),
        ['_csrf', 'requestToken'].sort()
    );

    assert.ok(!result.metaParameters.includes('ordinary description'));
    assert.ok(!result.metaParameters.includes('sensitive-token-value'));
});

test('HTML source ignores empty, oversized and VIEWSTATE names', async () => {
    const { extractHtmlSourceDetails } =
        await import('../../src/extractors/html-form-extractor.js');

    const result = extractHtmlSourceDetails(`
        <input name="">
        <input name="__VIEWSTATE123">
        <div data-param="${'x'.repeat(257)}"></div>
        <meta name="csrf-param" content="">
    `);

    assert.deepEqual(result, {
        htmlAttributes: [],
        dataAttributes: [],
        metaParameters: []
    });
});
