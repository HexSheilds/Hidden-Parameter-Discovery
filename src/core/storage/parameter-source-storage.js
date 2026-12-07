import fs from 'node:fs/promises';
import path from 'node:path';
import { sanitizeStoredUrl } from './safe-url.js';

function normalizeSource(source) {
    const normalized = {
        protocol: source.protocol,
        direction: source.direction,
        location: source.location
    };

    for (const field of [
        'headerName',
        'redirectStatus',
        'redirectUrl',
        'requestUrl',
        'requestMethod',
        'resourceType',
        'responseUrl',
        'responseStatus'
    ]) {
        if (
            source[field] !== undefined &&
            source[field] !== null &&
            source[field] !== ''
        ) {
            normalized[field] = field.toLowerCase().endsWith('url')
                ? sanitizeStoredUrl(source[field])
                : source[field];
        }
    }

    return normalized;
}

function sourceKey(source) {
    return JSON.stringify(source);
}

async function readExistingSources(filePath) {
    try {
        const content = await fs.readFile(filePath, 'utf8');
        const parsed = JSON.parse(content);

        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('Invalid parameter-sources.json structure');
        }

        return parsed;
    } catch (error) {
        if (error.code === 'ENOENT') return {};
        throw error;
    }
}

export async function saveParameterSources(hostPath, records = []) {
    await fs.mkdir(hostPath, { recursive: true });

    const outputPath = path.join(hostPath, 'parameter-sources.json');
    const existing = await readExistingSources(outputPath);

    const aggregated = new Map();

    for (const [name, data] of Object.entries(existing)) {
        if (!name || !data || typeof data !== 'object') continue;

        const sources = new Map();

        for (const source of data.sources || []) {
            const normalized = normalizeSource(source);

            if (normalized) {
                sources.set(sourceKey(normalized), normalized);
            }
        }

        const testingLocations = new Set(
            (data.testingLocations || [])
                .filter(value => typeof value === 'string' && value.trim())
        );

        aggregated.set(name, { sources, testingLocations });
    }

    for (const record of records) {
        if (!record || typeof record.name !== 'string') continue;

        const name = record.name.trim();

        if (!name || name.toUpperCase().startsWith('__VIEWSTATE')) {
            continue;
        }

        if (!aggregated.has(name)) {
            aggregated.set(name, {
                sources: new Map(),
                testingLocations: new Set()
            });
        }

        const target = aggregated.get(name);
        const normalizedSource = normalizeSource(record.source);

        if (normalizedSource) {
            target.sources.set(
                sourceKey(normalizedSource),
                normalizedSource
            );
        }

        for (const location of record.testingLocations || []) {
            if (typeof location === 'string' && location.trim()) {
                target.testingLocations.add(location.trim());
            }
        }
    }

    const output = {};

    for (const name of [...aggregated.keys()].sort()) {
        const data = aggregated.get(name);

        output[name] = {
            sources: [...data.sources.values()],
            testingLocations: [...data.testingLocations].sort()
        };
    }

    await fs.writeFile(
        outputPath,
        JSON.stringify(output, null, 2) + '\n',
        'utf8'
    );

    return {
        outputPath,
        total: Object.keys(output).length
    };
}
