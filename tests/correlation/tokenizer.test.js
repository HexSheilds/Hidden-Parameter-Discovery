import test from 'node:test';
import assert from 'node:assert/strict';

import {
    tokenizeParameterName
} from '../../src/core/correlation/tokenizer.js';

test('tokenizes camelCase names', () => {
    const result = tokenizeParameterName('userId');

    assert.deepEqual(result.tokens, ['user', 'Id']);
    assert.deepEqual(result.normalizedTokens, ['user', 'id']);
    assert.equal(result.style, 'camelCase');
});

test('preserves consecutive uppercase abbreviations', () => {
    const result = tokenizeParameterName('APIKey');

    assert.deepEqual(result.tokens, ['API', 'Key']);
    assert.deepEqual(result.normalizedTokens, ['api', 'key']);
});

test('tokenizes PascalCase names', () => {
    const result = tokenizeParameterName('UserProfileID');

    assert.deepEqual(result.tokens, ['User', 'Profile', 'ID']);
    assert.equal(result.style, 'PascalCase');
});

test('tokenizes snake_case names', () => {
    const result = tokenizeParameterName('user_profile_id');

    assert.deepEqual(result.tokens, ['user', 'profile', 'id']);
    assert.equal(result.style, 'snake_case');
});

test('tokenizes kebab-case names', () => {
    const result = tokenizeParameterName('user-profile-id');

    assert.deepEqual(result.tokens, ['user', 'profile', 'id']);
    assert.equal(result.style, 'kebab-case');
});

test('preserves uppercase names', () => {
    const result = tokenizeParameterName('USER_ID');

    assert.deepEqual(result.tokens, ['USER', 'ID']);
    assert.deepEqual(result.normalizedTokens, ['user', 'id']);
});

test('tokenizes names containing numbers', () => {
    const result = tokenizeParameterName('user2Id');

    assert.deepEqual(result.tokens, ['user', '2', 'Id']);
});

test('preserves the original parameter name', () => {
    const result = tokenizeParameterName('yahoo_home_ui');

    assert.equal(result.original, 'yahoo_home_ui');
});

test('rejects empty names', () => {
    assert.throws(
        () => tokenizeParameterName('   '),
        /cannot be empty/
    );
});

test('rejects non-string values', () => {
    assert.throws(
        () => tokenizeParameterName(null),
        /must be a string/
    );
});

test('rejects excessively long names', () => {
    assert.throws(
        () => tokenizeParameterName('a'.repeat(257)),
        /maximum length/
    );
});

test('rejects names without alphanumeric tokens', () => {
    assert.throws(
        () => tokenizeParameterName('___---'),
        /no alphanumeric tokens/
    );
});


test('detects uppercase snake_case style', () => {
    const result = tokenizeParameterName('ACCOUNT_ID');

    assert.equal(result.style, 'uppercase_snake_case');
    assert.deepEqual(result.tokens, ['ACCOUNT', 'ID']);
});

test('detects uppercase kebab-case style', () => {
    const result = tokenizeParameterName('ACCOUNT-ID');

    assert.equal(result.style, 'uppercase_kebab-case');
    assert.deepEqual(result.tokens, ['ACCOUNT', 'ID']);
});
