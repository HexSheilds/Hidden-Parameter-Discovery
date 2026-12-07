import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { saveFindings } from '../../src/core/storage/finding-storage.js';

test('Findings are saved and sorted', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hpd-storage-'));

    try {
        const result = await saveFindings(dir, [
            'customerId',
            'emailAddress',
            'accountId'
        ]);

        const content = await fs.readFile(result.outputPath, 'utf8');
        const names = content.trim().split('\n');

        assert.deepEqual(names, ['accountId', 'customerId', 'emailAddress']);
        assert.equal(result.total, 3);
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

test('New findings are appended without deleting existing names', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hpd-storage-'));

    try {
        await saveFindings(dir, ['customerId', 'accountId']);
        const result = await saveFindings(dir, ['emailAddress', 'customerId']);

        const content = await fs.readFile(result.outputPath, 'utf8');
        const names = content.trim().split('\n');

        assert.deepEqual(names, ['accountId', 'customerId', 'emailAddress']);
        assert.equal(result.total, 3);
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});

test('Duplicate and empty findings are ignored', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hpd-storage-'));

    try {
        const result = await saveFindings(dir, [
            'customerId',
            'customerId',
            '',
            '   ',
            'accountId'
        ]);

        const content = await fs.readFile(result.outputPath, 'utf8');

        assert.deepEqual(content.trim().split('\n'), ['accountId', 'customerId']);
        assert.equal(result.total, 2);
    } finally {
        await fs.rm(dir, { recursive: true, force: true });
    }
});
