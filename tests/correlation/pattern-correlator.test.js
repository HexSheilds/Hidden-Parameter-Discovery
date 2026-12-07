import test from 'node:test';
import assert from 'node:assert/strict';

import { correlateParameters } from '../../src/core/correlation/pattern-correlator.js';

test('correlates structural substitutions from real parameters', () => {
    const result = correlateParameters([
        'user_id',
        'user_name',
        'user_status'
    ]);

    const relationship = result.structuralRelationships.find(
        item => item.template === 'user_*'
    );

    assert.ok(relationship);
    assert.deepEqual(relationship.values, ['id', 'name', 'status']);
    assert.deepEqual(
        relationship.evidence,
        ['user_id', 'user_name', 'user_status']
    );
    assert.equal(relationship.type, 'structural-substitution');
});

test('correlates camelCase semantic variants', () => {
    const result = correlateParameters([
        'accountId',
        'accountName'
    ]);

    assert.ok(
        result.structuralRelationships.some(
            item => item.evidence.length === 2
        )
    );

    assert.ok(
        result.semanticPatterns.some(
            item => item.family === 'Identifier'
        )
    );

    assert.ok(
        result.semanticPatterns.some(
            item => item.family === 'Name'
        )
    );
});

test('supports kebab-case and uppercase parameter structures', () => {
    const kebab = correlateParameters([
        'user-id',
        'user-name'
    ]);

    const uppercase = correlateParameters([
        'USER_ID',
        'USER_NAME'
    ]);

    assert.ok(kebab.structuralRelationships.length > 0);
    assert.ok(uppercase.structuralRelationships.length > 0);
});

test('does not create UI composition relationships from standalone redirect tokens', () => {
    const result = correlateParameters([
        'yahoo_home_ui',
        'redirect'
    ]);

    assert.equal(result.contextualRelationships.length, 0);
    assert.deepEqual(
        result.realParameters,
        ['redirect', 'yahoo_home_ui']
    );
});

test('does not create contextual relationships without standalone evidence', () => {
    const result = correlateParameters([
        'yahoo_home_ui',
        'yahoo_home_panel'
    ]);

    assert.equal(result.contextualRelationships.length, 0);
});

test('does not correlate invalid or duplicate input as extra findings', () => {
    const result = correlateParameters([
        'user_id',
        'user_id',
        '',
        null,
        'user_name'
    ]);

    assert.equal(result.inputCount, 5);
    assert.equal(result.analyzedCount, 2);
    assert.equal(result.ignoredCount, 3);
    assert.deepEqual(result.realParameters, ['user_id', 'user_name']);
});

test('does not modify the supplied input array', () => {
    const input = ['user_id', 'user_name'];
    const original = [...input];

    correlateParameters(input);

    assert.deepEqual(input, original);
});

test('rejects non-array input', () => {
    assert.throws(
        () => correlateParameters('user_id'),
        /must be an array/
    );
});

test('supports custom semantic families', () => {
    const result = correlateParameters(
        ['user_uuid', 'account_uuid'],
        {
            semanticFamilies: {
                CustomIdentifier: ['uuid']
            }
        }
    );

    const family = result.semanticPatterns.find(
        item => item.family === 'CustomIdentifier'
    );

    assert.ok(family);
    assert.equal(family.matches.length, 2);
});
