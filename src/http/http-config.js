import fs from 'node:fs/promises';
import path from 'node:path';

const CONFIG_PATH = path.join(
    process.cwd(),
    'config',
    'http.json'
);

export async function loadHttpConfig() {
    const raw = await fs.readFile(CONFIG_PATH, 'utf8');
    const config = JSON.parse(raw);

    if (!config || typeof config !== 'object' || Array.isArray(config)) {
        throw new Error('Invalid HTTP configuration');
    }

    const extractionDefaults = {
        cookieNames: false,
        setCookieNames: false,
        headerNames: false,
        headerJsonKeys: false,
        headerValuePairs: false
    };
    const extraction = config.extraction ?? {};
    if (!extraction || typeof extraction !== 'object' || Array.isArray(extraction)) {
        throw new Error('Invalid HTTP configuration: extraction must be an object');
    }
    for (const [name, value] of Object.entries(extraction)) {
        if (!Object.hasOwn(extractionDefaults, name) || typeof value !== 'boolean') {
            throw new Error(`Invalid HTTP configuration: extraction.${name} must be a supported boolean option`);
        }
    }
    config.extraction = { ...extractionDefaults, ...extraction };

    if (config.concurrency !== 1) {
        throw new Error('Concurrency must be 1');
    }

    if (!['GET', 'HEAD', 'POST'].includes(config.method)) {
        throw new Error('Unsupported HTTP method');
    }

    if (!['follow', 'manual', 'error'].includes(config.redirect)) {
        throw new Error('Invalid redirect mode');
    }

    if (typeof config.verifyTls !== 'boolean') {
        throw new Error('verifyTls must be true or false');
    }

    const numericFields = [
        'timeoutMs',
        'delayMs',
        'randomDelayMs',
        'requestsPerMinute',
        'maxRetries'
    ];

    for (const field of numericFields) {
        if (
            typeof config[field] !== 'number' ||
            !Number.isFinite(config[field])
        ) {
            throw new Error(`Invalid HTTP configuration: ${field} must be a finite number`);
        }
    }

    if (
        config.timeoutMs <= 0 ||
        config.delayMs < 0 ||
        config.randomDelayMs < 0 ||
        config.requestsPerMinute <= 0 ||
        config.maxRetries < 0 ||
        !Number.isInteger(config.maxRetries)
    ) {
        throw new Error('Invalid HTTP configuration');
    }

    return config;
}
