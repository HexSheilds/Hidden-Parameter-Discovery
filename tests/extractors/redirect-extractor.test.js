import test from 'node:test';
import assert from 'node:assert/strict';

import {
    extractRedirectParameters,
    extractRedirectParameterDetails
} from '../../src/extractors/redirect-extractor.js';

test('Extracts parameters from original and final URLs', () => {
    const result = extractRedirectParameters({
        originalUrl: 'https://example.com/start?first=1',
        finalUrl: 'https://example.com/final?last=2'
    });

    assert.deepEqual(result.sort(), ['first', 'last']);
});

test('Extracts parameters from every intermediate redirect URL', () => {
    const result = extractRedirectParameters({
        originalUrl: 'https://example.com/start?initial=1',
        finalUrl: 'https://example.com/final?final=1',
        redirects: [
            {
                url: 'https://example.com/start?initial=1',
                status: 301,
                location: '/middle?middleOne=1'
            },
            {
                url: 'https://example.com/middle?middleOne=1',
                status: 302,
                location: '/next?middleTwo=2'
            },
            {
                url: 'https://example.com/next?middleTwo=2',
                status: 307,
                location: '/final?final=1'
            }
        ]
    });

    for (const name of [
        'initial',
        'middleOne',
        'middleTwo',
        'final'
    ]) {
        assert.ok(result.includes(name), `Missing ${name}`);
    }
});

test('Extracts parameters from Location response headers', () => {
    const result = extractRedirectParameters({
        originalUrl: 'https://example.com/start',
        finalUrl: 'https://example.com/final',
        redirects: [
            {
                url: 'https://example.com/start',
                status: 302,
                headers: {
                    location: '/next?headerParameter=1'
                }
            }
        ]
    });

    assert.ok(result.includes('headerParameter'));
});

test('Extracts nested URL query parameters', () => {
    const result = extractRedirectParameters({
        originalUrl:
            'https://example.com/start?returnUrl=%2Fdashboard%3FinnerParameter%3D1',
        finalUrl: 'https://example.com/final'
    });

    assert.ok(result.includes('returnUrl'));
    assert.ok(result.includes('innerParameter'));
});

test('Deduplicates parameters across redirect chain', () => {
    const result = extractRedirectParameters({
        originalUrl: 'https://example.com/start?id=1',
        finalUrl: 'https://example.com/final?id=2',
        redirects: [
            {
                url: 'https://example.com/start?id=1',
                location: '/middle?id=3'
            }
        ]
    });

    assert.equal(result.filter(name => name === 'id').length, 1);
});

test('Ignores VIEWSTATE parameters', () => {
    const result = extractRedirectParameters({
        originalUrl:
            'https://example.com/start?__VIEWSTATE=abc&normalParameter=1',
        finalUrl: 'https://example.com/final?__VIEWSTATEGENERATOR=xyz'
    });

    assert.deepEqual(result, ['normalParameter']);
});

test('Handles empty redirect data', () => {
    const result = extractRedirectParameters({
        originalUrl: '',
        finalUrl: '',
        redirects: []
    });

    assert.deepEqual(result, []);
});


test('Detailed extraction preserves the source of each redirect parameter', () => {
    const details = extractRedirectParameterDetails({
        originalUrl: 'https://example.com/start?original=1',
        finalUrl: 'https://example.com/final?final=1',
        redirects: [
            {
                url: 'https://example.com/start?original=1',
                status: 302,
                location: '/middle?middle=1'
            },
            {
                url: 'https://example.com/middle?middle=1',
                status: 307,
                location: '/final?final=1'
            }
        ]
    });

    const middle = details.find(item => item.name === 'middle');
    const final = details.find(item =>
        item.name === 'final' &&
        item.source.location === 'Redirect URL'
    );

    assert.ok(middle);
    assert.equal(middle.source.protocol, 'HTTP');
    assert.equal(middle.source.direction, 'Response');
    assert.equal(middle.source.location, 'Redirect URL');
    assert.equal(middle.source.redirectStatus, 302);
    assert.equal(
        middle.source.redirectUrl,
        'https://example.com/start?original=1'
    );
    assert.deepEqual(middle.testingLocations, ['Query']);

    assert.ok(final);
    assert.equal(final.source.redirectStatus, 307);
});

test('Detailed extraction handles Location headers in intermediate responses', () => {
    const details = extractRedirectParameterDetails({
        originalUrl: 'https://example.com/start',
        redirects: [
            {
                url: 'https://example.com/start',
                status: 302,
                headers: {
                    location: '/next?headerParameter=1'
                }
            }
        ]
    });

    const item = details.find(
        record => record.name === 'headerParameter'
    );

    assert.ok(item);
    assert.equal(item.source.location, 'Redirect URL');
    assert.equal(item.source.redirectStatus, 302);
});

test('Original URL parameters are not incorrectly classified as redirect responses', () => {
    const details = extractRedirectParameterDetails({
        originalUrl: 'https://example.com/start?requestParameter=1',
        finalUrl: 'https://example.com/start?requestParameter=1'
    });

    assert.deepEqual(details, []);
});

test('Final URL parameters are recorded only when the final URL differs', () => {
    const details = extractRedirectParameterDetails({
        originalUrl: 'https://example.com/start?requestParameter=1',
        finalUrl: 'https://example.com/final?finalParameter=1'
    });

    const item = details.find(
        record => record.name === 'finalParameter'
    );

    assert.ok(item);
    assert.equal(item.source.direction, 'Response');
    assert.equal(item.source.location, 'Final URL');
});
