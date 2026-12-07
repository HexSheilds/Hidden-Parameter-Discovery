import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
    savePendingCandidates,
    listCandidates,
    updateCandidateStatus,
    markCandidateDiscovered
} from '../../src/core/storage/candidate-storage.js';

async function createHost() {
    const hostPath = await fs.mkdtemp(
        path.join(os.tmpdir(), 'hpd-candidates-')
    );

    return {
        hostPath,
        cleanup: () => fs.rm(hostPath, { recursive: true, force: true })
    };
}

test('saves pending candidates without adding them to real findings', async () => {
    const { hostPath, cleanup } = await createHost();

    try {
        const result = await savePendingCandidates(hostPath, [
            { name: 'user_id', confidence: 0.8 },
            { name: 'account_name', confidence: 0.6 }
        ]);

        assert.equal(result.added, 2);
        assert.equal((await listCandidates(hostPath)).length, 2);

        await assert.rejects(
            fs.readFile(path.join(hostPath, 'parameters.txt'), 'utf8'),
            { code: 'ENOENT' }
        );
    } finally {
        await cleanup();
    }
});

test('does not overwrite existing candidate decisions', async () => {
    const { hostPath, cleanup } = await createHost();

    try {
        await savePendingCandidates(hostPath, ['user_id']);
        await updateCandidateStatus(hostPath, 'user_id', 'rejected');

        const result = await savePendingCandidates(hostPath, [
            { name: 'user_id', confidence: 1 }
        ]);

        assert.equal(result.added, 0);
        assert.equal(
            (await listCandidates(hostPath))[0].status,
            'rejected'
        );
    } finally {
        await cleanup();
    }
});

test('supports accepted and rejected states', async () => {
    const { hostPath, cleanup } = await createHost();

    try {
        await savePendingCandidates(hostPath, ['user_id', 'account_id']);

        await updateCandidateStatus(hostPath, 'user_id', 'accepted');
        await updateCandidateStatus(hostPath, 'account_id', 'rejected');

        assert.equal((await listCandidates(hostPath, 'accepted')).length, 1);
        assert.equal((await listCandidates(hostPath, 'rejected')).length, 1);
        assert.equal((await listCandidates(hostPath, 'pending')).length, 0);
    } finally {
        await cleanup();
    }
});

test('does not allow manual transition to discovered', async () => {
    const { hostPath, cleanup } = await createHost();

    try {
        await savePendingCandidates(hostPath, ['user_id']);

        await assert.rejects(
            updateCandidateStatus(hostPath, 'user_id', 'discovered'),
            /markCandidateDiscovered/
        );
    } finally {
        await cleanup();
    }
});

test('requires real observation and provenance for discovery', async () => {
    const { hostPath, cleanup } = await createHost();

    try {
        await savePendingCandidates(hostPath, ['user_id']);

        await assert.rejects(
            markCandidateDiscovered(hostPath, 'user_id', {
                observed: false
            }),
            /real observation/
        );

        await assert.rejects(
            markCandidateDiscovered(hostPath, 'user_id', {
                observed: true
            }),
            /source provenance/
        );

        await assert.rejects(
            fs.readFile(path.join(hostPath, 'parameters.txt'), 'utf8'),
            { code: 'ENOENT' }
        );
    } finally {
        await cleanup();
    }
});

test('promotes only observed candidates and records their source', async () => {
    const { hostPath, cleanup } = await createHost();

    try {
        await savePendingCandidates(hostPath, ['user_id']);

        const candidate = await markCandidateDiscovered(
            hostPath,
            'user_id',
            {
                observed: true,
                source: {
                    protocol: 'HTTP',
                    direction: 'Request',
                    location: 'Query'
                },
                testingLocations: ['Query']
            }
        );

        assert.equal(candidate.status, 'discovered');

        const findings = await fs.readFile(
            path.join(hostPath, 'parameters.txt'),
            'utf8'
        );

        assert.equal(findings, 'user_id\n');

        const sources = JSON.parse(await fs.readFile(
            path.join(hostPath, 'parameter-sources.json'),
            'utf8'
        ));

        assert.equal(sources.user_id.sources[0].location, 'Query');

        assert.equal(
            (await listCandidates(hostPath, 'discovered')).length,
            1
        );
    } finally {
        await cleanup();
    }
});

test('does not allow discovered candidates to change state', async () => {
    const { hostPath, cleanup } = await createHost();

    try {
        await savePendingCandidates(hostPath, ['user_id']);

        await markCandidateDiscovered(hostPath, 'user_id', {
            observed: true,
            source: {
                protocol: 'HTTP',
                direction: 'Request',
                location: 'Query'
            },
            testingLocations: ['Query']
        });

        await assert.rejects(
            updateCandidateStatus(hostPath, 'user_id', 'rejected'),
            /cannot change status/
        );
    } finally {
        await cleanup();
    }
});

test('rejects invalid statuses', async () => {
    const { hostPath, cleanup } = await createHost();

    try {
        await savePendingCandidates(hostPath, ['user_id']);

        await assert.rejects(
            updateCandidateStatus(hostPath, 'user_id', 'unknown'),
            /Invalid candidate status/
        );
    } finally {
        await cleanup();
    }
});

test('accepted and rejected decisions cannot be reversed', async () => {
    const { hostPath, cleanup } = await createHost();

    try {
        await savePendingCandidates(hostPath, ['accepted_param', 'rejected_param']);

        await updateCandidateStatus(hostPath, 'accepted_param', 'accepted');
        await updateCandidateStatus(hostPath, 'rejected_param', 'rejected');

        await assert.rejects(
            updateCandidateStatus(hostPath, 'accepted_param', 'rejected'),
            /immutable/
        );

        await assert.rejects(
            updateCandidateStatus(hostPath, 'rejected_param', 'accepted'),
            /immutable/
        );
    } finally {
        await cleanup();
    }
});

test('real scan observations promote pending candidates to discovered', async () => {
    const { hostPath, cleanup } = await createHost();

    try {
        await savePendingCandidates(hostPath, ['user_id']);

        const { recordCandidateObservations } =
            await import('../../src/core/storage/candidate-storage.js');

        const result = await recordCandidateObservations(hostPath, [{
            name: 'user_id',
            source: {
                protocol: 'HTTP',
                direction: 'Request',
                location: 'Query'
            },
            testingLocations: ['Query']
        }]);

        const candidate = (await listCandidates(hostPath))[0];

        assert.equal(result.newlyDiscovered, 1);
        assert.equal(candidate.status, 'discovered');
        assert.equal(candidate.observations.length, 1);
    } finally {
        await cleanup();
    }
});

test('real observations preserve accepted and rejected decisions', async () => {
    const { hostPath, cleanup } = await createHost();

    try {
        await savePendingCandidates(hostPath, ['accepted_param', 'rejected_param']);

        await updateCandidateStatus(hostPath, 'accepted_param', 'accepted');
        await updateCandidateStatus(hostPath, 'rejected_param', 'rejected');

        const { recordCandidateObservations } =
            await import('../../src/core/storage/candidate-storage.js');

        const records = ['accepted_param', 'rejected_param'].map(name => ({
            name,
            source: {
                protocol: 'HTTP',
                direction: 'Response',
                location: 'Body'
            },
            testingLocations: ['Body']
        }));

        await recordCandidateObservations(hostPath, records);

        const candidates = await listCandidates(hostPath);
        const accepted = candidates.find(item => item.name === 'accepted_param');
        const rejected = candidates.find(item => item.name === 'rejected_param');

        assert.equal(accepted.status, 'accepted');
        assert.equal(rejected.status, 'rejected');
        assert.equal(accepted.observations.length, 1);
        assert.equal(rejected.observations.length, 1);
    } finally {
        await cleanup();
    }
});

test('repeated identical observations are idempotent', async () => {
    const { hostPath, cleanup } = await createHost();

    try {
        await savePendingCandidates(hostPath, ['user_id']);

        const { recordCandidateObservations } =
            await import('../../src/core/storage/candidate-storage.js');

        const records = [{
            name: 'user_id',
            source: {
                protocol: 'HTTP',
                direction: 'Request',
                location: 'Query'
            },
            testingLocations: ['Query']
        }];

        const first = await recordCandidateObservations(hostPath, records);
        const second = await recordCandidateObservations(hostPath, records);

        const candidate = (await listCandidates(hostPath))[0];

        assert.equal(first.observed, 1);
        assert.equal(second.observed, 0);
        assert.equal(candidate.observations.length, 1);
        assert.equal(candidate.history.filter(
            entry => entry.status === 'discovered'
        ).length, 1);
    } finally {
        await cleanup();
    }
});
