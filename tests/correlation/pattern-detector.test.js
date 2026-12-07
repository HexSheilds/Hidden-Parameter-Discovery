import test from 'node:test';
import assert from 'node:assert/strict';

import {
    detectPatterns
} from '../../src/core/correlation/pattern-detector.js';

test('detects Identifier family independently', () => {
    const result = detectPatterns([
        'userId',
        'accountID',
        'product_id',
        'userName'
    ]);

    const identifier = result.semanticPatterns.find(
        item => item.family === 'Identifier'
    );

    assert.ok(identifier);
    assert.equal(identifier.matches.length, 3);

    const name = result.semanticPatterns.find(
        item => item.family === 'Name'
    );

    assert.ok(name);
    assert.equal(name.matches.length, 1);
});

test('detects Name family independently', () => {
    const result = detectPatterns([
        'userName',
        'account_name',
        'product-name'
    ]);

    const family = result.semanticPatterns.find(
        item => item.family === 'Name'
    );

    assert.ok(family);
    assert.equal(family.matches.length, 3);
});

test('detects semantic tokens in prefix, suffix and infix positions', () => {
    const result = detectPatterns([
        'id_user',
        'user_id',
        'user_id_primary'
    ]);

    const identifier = result.semanticPatterns.find(
        item => item.family === 'Identifier'
    );

    assert.deepEqual(
        identifier.matches.map(item => item.position).sort(),
        ['infix', 'prefix', 'suffix']
    );
});

test('detects structural patterns with a shared suffix', () => {
    const result = detectPatterns([
        'yahoo_home_ui',
        'google_home_ui'
    ]);

    const pattern = result.structuralPatterns.find(
        item => item.template === '*_home_ui'
    );

    assert.ok(pattern);
    assert.equal(pattern.evidenceCount, 2);
    assert.deepEqual(pattern.values, ['google', 'yahoo']);
});

test('detects structural patterns with a variable suffix', () => {
    const result = detectPatterns([
        'yahoo_home_ui',
        'yahoo_home_admin'
    ]);

    const pattern = result.structuralPatterns.find(
        item => item.template === 'yahoo_home_*'
    );

    assert.ok(pattern);
    assert.deepEqual(pattern.values, ['admin', 'ui']);
});

test('does not create structural patterns from one name', () => {
    const result = detectPatterns([
        'yahoo_home_ui'
    ]);

    assert.equal(result.structuralPatterns.length, 0);
});

test('does not create structural patterns when only casing differs', () => {
    const result = detectPatterns([
        'userId',
        'UserID'
    ]);

    assert.equal(result.structuralPatterns.length, 0);
});

test('builds a normalized token inventory while preserving observed forms', () => {
    const result = detectPatterns([
        'userId',
        'userID',
        'user_id'
    ]);

    const id = result.tokenInventory.find(
        item => item.token === 'id'
    );

    assert.ok(id);
    assert.equal(id.count, 3);
    assert.deepEqual(id.observedForms, ['ID', 'Id', 'id']);
});

test('supports custom semantic families', () => {
    const result = detectPatterns(
        ['customer_uuid', 'account_uuid'],
        {
            semanticFamilies: {
                UUID: ['uuid']
            }
        }
    );

    const family = result.semanticPatterns.find(
        item => item.family === 'UUID'
    );

    assert.ok(family);
    assert.equal(family.matches.length, 2);
});

test('ignores invalid names without stopping detection', () => {
    const result = detectPatterns([
        'userId',
        '',
        null,
        'accountName'
    ]);

    assert.equal(result.analyzedCount, 2);
    assert.equal(result.ignoredCount, 2);
});

test('rejects non-array input', () => {
    assert.throws(
        () => detectPatterns('userId'),
        /must be an array/
    );
});

test('rejects invalid custom family definitions', () => {
    assert.throws(
        () => detectPatterns(
            ['userId'],
            {
                semanticFamilies: {
                    Custom: 'value'
                }
            }
        ),
        /must be an array/
    );
});

test('does not modify the supplied parameter names', () => {
    const names = [
        'yahoo_home_ui',
        'google_home_ui'
    ];

    const original = [...names];

    detectPatterns(names);

    assert.deepEqual(names, original);
});
