import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { saveFindings } from '../../src/core/storage/finding-storage.js';

test('Finding storage preserves parameter names exactly', async () => {
    const hostPath = await fs.mkdtemp(
        path.join(os.tmpdir(), 'hpd-finding-preservation-')
    );

    try {
        const findings = [
            'normal',
            ' name ',
            ' leading',
            'trailing ',
            'user[name]'
        ];

        await saveFindings(hostPath, findings);

        const content = await fs.readFile(
            path.join(hostPath, 'parameters.txt'),
            'utf8'
        );

        const saved = content.split(/\r?\n/).filter(name => name.length > 0);

        for (const name of findings) {
            assert.ok(saved.includes(name), `Missing exact name: ${JSON.stringify(name)}`);
        }
    } finally {
        await fs.rm(hostPath, { recursive: true, force: true });
    }
});
