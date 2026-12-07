import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import { saveFindings } from './finding-storage.js';
import { saveParameterSources } from './parameter-source-storage.js';
import { sanitizeStoredUrl } from './safe-url.js';

const FILE_NAME = 'parameter-candidates.json';
const STATUSES = ['pending', 'accepted', 'rejected', 'discovered'];
const mutationQueues = new Map();

function emptyStore() {
    return {
        version: 1,
        updatedAt: new Date().toISOString(),
        candidates: {}
    };
}

function getHostKey(hostPath) {
    return path.resolve(hostPath);
}

async function withStoreLock(hostPath, operation) {
    const key = getHostKey(hostPath);
    const previous = mutationQueues.get(key) || Promise.resolve();

    let release;
    const current = new Promise(resolve => {
        release = resolve;
    });

    const queued = previous.then(() => current);
    mutationQueues.set(key, queued);

    await previous;

    try {
        return await operation();
    } finally {
        release();

        if (mutationQueues.get(key) === queued) {
            mutationQueues.delete(key);
        }
    }
}

async function readStore(hostPath) {
    const filePath = path.join(hostPath, FILE_NAME);

    try {
        const content = await fs.readFile(filePath, 'utf8');
        const store = JSON.parse(content);

        if (
            !store ||
            store.version !== 1 ||
            !store.candidates ||
            typeof store.candidates !== 'object' ||
            Array.isArray(store.candidates)
        ) {
            throw new Error('Invalid candidate storage structure');
        }

        for (const [name, candidate] of Object.entries(store.candidates)) {
            if (
                !candidate ||
                candidate.name !== name ||
                !STATUSES.includes(candidate.status) ||
                !Array.isArray(candidate.history)
            ) {
                throw new Error(`Invalid candidate record: ${name}`);
            }

            if (!Array.isArray(candidate.observations)) {
                candidate.observations = [];
            }
        }

        return store;
    } catch (error) {
        if (error.code === 'ENOENT') return emptyStore();
        throw error;
    }
}

async function writeStore(hostPath, store) {
    await fs.mkdir(hostPath, { recursive: true });

    const filePath = path.join(hostPath, FILE_NAME);
    const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;

    store.updatedAt = new Date().toISOString();

    try {
        await fs.writeFile(
            temporaryPath,
            `${JSON.stringify(store, null, 2)}\n`,
            { encoding: 'utf8', flag: 'wx' }
        );

        await fs.rename(temporaryPath, filePath);
    } catch (error) {
        await fs.rm(temporaryPath, { force: true }).catch(() => {});
        throw error;
    }

    return filePath;
}

function normalizeCandidate(input) {
    const rawName = typeof input === 'string'
        ? input
        : input?.name;

    if (typeof rawName !== 'string') return null;

    const name = rawName.trim();

    if (
        !name ||
        name.toUpperCase().startsWith('__VIEWSTATE')
    ) {
        return null;
    }

    const confidence = typeof input === 'object' && input !== null
        ? input.confidence
        : null;

    if (
        confidence !== null &&
        confidence !== undefined &&
        (!Number.isFinite(confidence) || confidence < 0 || confidence > 1)
    ) {
        return null;
    }

    return {
        name,
        confidence: Number.isFinite(confidence) ? confidence : null,
        evidence: Array.isArray(input?.evidence) ? input.evidence : [],
        reasons: Array.isArray(input?.reasons) ? input.reasons : []
    };
}

function normalizeObservation(record) {
    if (
        !record ||
        typeof record.name !== 'string' ||
        !record.name.trim() ||
        !record.source ||
        typeof record.source.protocol !== 'string' ||
        typeof record.source.direction !== 'string' ||
        typeof record.source.location !== 'string' ||
        !Array.isArray(record.testingLocations)
    ) {
        return null;
    }

    const testingLocations = [
        ...new Set(
            record.testingLocations.filter(
                value => typeof value === 'string' && value.trim()
            )
        )
    ].sort();

    if (testingLocations.length === 0) return null;

    const name = record.name.trim();

    if (name.toUpperCase().startsWith('__VIEWSTATE')) return null;

    const source = {
        protocol: record.source.protocol,
        direction: record.source.direction,
        location: record.source.location
    };

    for (const field of ['headerName', 'redirectStatus', 'redirectUrl']) {
        if (record.source[field] !== undefined) {
            source[field] = field.toLowerCase().endsWith('url')
                ? sanitizeStoredUrl(record.source[field])
                : record.source[field];
        }
    }

    return { name, source, testingLocations };
}

function observationKey(observation) {
    return JSON.stringify({
        source: observation.source,
        testingLocations: observation.testingLocations
    });
}

function addObservation(candidate, observation, now) {
    if (!Array.isArray(candidate.observations)) {
        candidate.observations = [];
    }

    const key = observationKey(observation);

    const exists = candidate.observations.some(
        item => observationKey(item) === key
    );

    if (exists) return false;

    candidate.observations.push({
        ...observation,
        observedAt: now
    });

    candidate.updatedAt = now;

    return true;
}

function applyObservation(candidate, observation, now) {
    const added = addObservation(candidate, observation, now);

    if (!added) return false;

    if (candidate.status === 'pending') {
        candidate.status = 'discovered';
        candidate.history.push({
            status: 'discovered',
            timestamp: now,
            source: observation.source,
            testingLocations: observation.testingLocations
        });
    } else {
        // Preserve accepted/rejected/discovered lifecycle decisions.
        candidate.history.push({
            event: 'observed',
            timestamp: now,
            source: observation.source,
            testingLocations: observation.testingLocations
        });
    }

    return true;
}

export async function savePendingCandidates(hostPath, candidates = []) {
    if (!Array.isArray(candidates)) {
        throw new TypeError('Candidates must be an array');
    }

    return withStoreLock(hostPath, async () => {
        const store = await readStore(hostPath);
        let added = 0;

        for (const input of candidates) {
            const candidate = normalizeCandidate(input);
            if (!candidate || store.candidates[candidate.name]) continue;

            const now = new Date().toISOString();

            store.candidates[candidate.name] = {
                ...candidate,
                status: 'pending',
                observations: [],
                createdAt: now,
                updatedAt: now,
                history: [{
                    status: 'pending',
                    timestamp: now
                }]
            };

            added++;
        }

        const outputPath = await writeStore(hostPath, store);

        return {
            outputPath,
            added,
            total: Object.keys(store.candidates).length
        };
    });
}

export async function listCandidates(hostPath, status = null) {
    if (status !== null && !STATUSES.includes(status)) {
        throw new Error(`Invalid candidate status: ${status}`);
    }

    const store = await readStore(hostPath);

    return Object.values(store.candidates)
        .filter(candidate => status === null || candidate.status === status)
        .sort((a, b) => a.name.localeCompare(b.name));
}

export async function updateCandidateStatus(hostPath, name, status) {
    if (!STATUSES.includes(status)) {
        throw new Error(`Invalid candidate status: ${status}`);
    }

    if (status === 'discovered') {
        throw new Error(
            'Use markCandidateDiscovered with real observation evidence'
        );
    }

    return withStoreLock(hostPath, async () => {
        const store = await readStore(hostPath);
        const candidate = store.candidates[name];

        if (!candidate) {
            throw new Error(`Candidate not found: ${name}`);
        }

        if (candidate.status === 'discovered') {
            throw new Error('Discovered candidates cannot change status');
        }

        if (candidate.status === 'accepted' || candidate.status === 'rejected') {
            if (candidate.status === status) return candidate;

            throw new Error(
                `Candidate decision is immutable: ${candidate.status}`
            );
        }

        if (candidate.status !== 'pending') {
            throw new Error(`Invalid candidate transition: ${candidate.status}`);
        }

        const now = new Date().toISOString();

        candidate.status = status;
        candidate.updatedAt = now;
        candidate.history.push({
            status,
            timestamp: now
        });

        await writeStore(hostPath, store);

        return candidate;
    });
}

/**
 * Reconciles real observations from a completed scan with existing candidates.
 * Findings and source records must already have been persisted by the caller.
 */
export async function recordCandidateObservations(hostPath, sourceRecords = []) {
    if (!Array.isArray(sourceRecords)) {
        throw new TypeError('Source records must be an array');
    }

    const normalized = sourceRecords
        .map(normalizeObservation)
        .filter(Boolean);

    return withStoreLock(hostPath, async () => {
        const store = await readStore(hostPath);
        const now = new Date().toISOString();

        let observed = 0;
        let newlyDiscovered = 0;

        for (const observation of normalized) {
            const candidate = store.candidates[observation.name];
            if (!candidate) continue;

            const previousStatus = candidate.status;

            if (applyObservation(candidate, observation, now)) {
                observed++;

                if (
                    previousStatus === 'pending' &&
                    candidate.status === 'discovered'
                ) {
                    newlyDiscovered++;
                }
            }
        }

        if (observed > 0) {
            await writeStore(hostPath, store);
        }

        return {
            observed,
            newlyDiscovered,
            total: Object.keys(store.candidates).length
        };
    });
}

export async function markCandidateDiscovered(hostPath, name, observation) {
    if (!observation || observation.observed !== true) {
        throw new Error('A real observation is required');
    }

    const normalized = normalizeObservation({
        name,
        source: observation.source,
        testingLocations: observation.testingLocations
    });

    if (!normalized) {
        throw new Error('Valid source provenance and testing locations are required');
    }

    return withStoreLock(hostPath, async () => {
        const store = await readStore(hostPath);
        const candidate = store.candidates[name];

        if (!candidate) {
            throw new Error(`Candidate not found: ${name}`);
        }

        // Persist the actual finding and provenance before lifecycle mutation.
        await saveFindings(hostPath, [name]);
        await saveParameterSources(hostPath, [{
            name,
            source: normalized.source,
            testingLocations: normalized.testingLocations
        }]);

        const changed = applyObservation(
            candidate,
            normalized,
            new Date().toISOString()
        );

        if (changed) {
            await writeStore(hostPath, store);
        }

        return candidate;
    });
}
