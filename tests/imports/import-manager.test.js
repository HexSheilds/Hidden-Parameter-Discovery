import test from 'node:test';
import assert from 'node:assert/strict';
import { extractOfflineResponseRecords } from '../../src/core/import-manager.js';

test('offline response extraction returns names and provenance without storing values', () => {
    const records = extractOfflineResponseRecords({
        url: 'https://example.com/api',
        status: 200,
        headers: { 'content-type': 'application/json', 'x-result-meta': 'pageSize=20' },
        body: '{"userId":"42","profile":{"displayName":"Alice"},"accessToken":"secret"}'
    });
    const names = records.map(record => record.name);
    assert.ok(names.includes('userId'));
    assert.ok(names.includes('displayName'));
    assert.ok(names.includes('pageSize'));
    assert.ok(records.every(record => record.source.protocol === 'Offline HTTP Response'));
    assert.ok(!JSON.stringify(records).includes('secret'));
});
