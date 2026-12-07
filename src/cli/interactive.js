import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import path from 'node:path';

import { runScan } from '../core/scan-manager.js';
import { normalizeUrl, getDomainInfo } from '../core/domain/domain-manager.js';
import {
    listCandidates,
    updateCandidateStatus
} from '../core/storage/candidate-storage.js';

function getHostPath(target) {
    const url = normalizeUrl(target);
    const { hostname, rootDomain } = getDomainInfo(url);
    const safe = value => value.replace(/[^a-zA-Z0-9._-]/g, '_');

    return path.join(
        process.cwd(),
        'results',
        safe(rootDomain),
        safe(hostname)
    );
}

export function showHelp() {
    console.log(`
Available commands:

  help                              Show commands
  status                            Show CLI status
  status <URL>                      Show candidate statistics
  scan <URL>                        Scan a URL
  scan --headless <URL>             Scan using HTTP and Headless Firefox
  candidates <URL> [status]         List candidates
  accept <URL> <PARAMETER>          Accept a candidate
  reject <URL> <PARAMETER>          Reject a candidate
  exit                              Exit

Candidate statuses:
  pending, accepted, rejected, discovered, all

Direct scan mode:
  npm start -- https://example.com
  npm start -- --headless https://example.com
  npm start -- --headless https://example.com --header 'X-Custom-Header: value'
  npm start -- --urls urls.txt
  npm start -- --burp-sitemap sitemap.xml
  npm start -- --raw-request request.txt
  npm start -- --offline response.txt --url https://example.com

Examples:
  scan https://example.com
  candidates https://example.com
  candidates https://example.com pending
  accept https://example.com user_id
  reject https://example.com old_token
`);
}

async function showCandidates(target, status = null) {
    const hostPath = getHostPath(target);
    const candidates = await listCandidates(hostPath, status);

    if (candidates.length === 0) {
        console.log('\nNo candidates found.\n');
        return;
    }

    console.log(`\nCandidates: ${candidates.length}\n`);

    for (const candidate of candidates) {
        const confidence = candidate.confidence === null
            ? 'N/A'
            : `${(candidate.confidence * 100).toFixed(1)}%`;

        console.log(
            `${candidate.name.padEnd(32)} ${candidate.status.padEnd(12)} ${confidence}`
        );
    }

    console.log('');
}

async function changeCandidateStatus(target, name, status) {
    if (!name) {
        throw new Error(`Usage: ${status} <URL> <PARAMETER>`);
    }

    const hostPath = getHostPath(target);
    const candidate = await updateCandidateStatus(hostPath, name, status);

    console.log(`\n[${candidate.status.toUpperCase()}] ${candidate.name}\n`);
}

async function showHostStatus(target) {
    const hostPath = getHostPath(target);
    const statuses = ['pending', 'accepted', 'rejected', 'discovered'];

    console.log(`\n[HOST] ${target}`);

    for (const status of statuses) {
        const candidates = await listCandidates(hostPath, status);
        console.log(`[${status.toUpperCase()}] ${candidates.length}`);
    }

    console.log('');
}

export async function startInteractiveCLI() {
    const rl = readline.createInterface({
        input: stdin,
        output: stdout,
        prompt: 'hpd> '
    });

    console.log('\nHidden Parameter Discovery v1.0.0');
    console.log('Type help to see available commands.\n');

    rl.prompt();

    for await (const line of rl) {
        const input = line.trim();

        if (!input) {
            rl.prompt();
            continue;
        }

        const [command, ...args] = input.split(/\s+/);
        const cmd = command.toLowerCase();

        try {
            switch (cmd) {
                case 'help':
                    showHelp();
                    break;

                case 'status':
                    if (args[0]) {
                        await showHostStatus(args[0]);
                    } else {
                        console.log('\n[READY] CLI initialized');
                        console.log('[READY] HTTP client available');
                        console.log('[READY] Storage available');
                        console.log('[READY] Correlation and expansion available\n');
                    }
                    break;

                case 'scan': {
                    const headless = args[0] === '--headless';
                    const target = headless ? args[1] : args[0];

                    if (!target || args.length > (headless ? 2 : 1)) {
                        console.log('[ERROR] Usage: scan [--headless] <URL>');
                        break;
                    }

                    await runScan(target, { headless });
                    break;
                }

                case 'candidates': {
                    const target = args[0];

                    if (!target) {
                        console.log('[ERROR] Usage: candidates <URL> [status]');
                        break;
                    }

                    const requestedStatus = args[1]?.toLowerCase() ?? 'all';
                    const validStatuses = [
                        'pending',
                        'accepted',
                        'rejected',
                        'discovered',
                        'all'
                    ];

                    if (!validStatuses.includes(requestedStatus)) {
                        console.log(
                            `[ERROR] Invalid status: ${requestedStatus}`
                        );
                        console.log(
                            `[ERROR] Allowed statuses: ${validStatuses.join(', ')}`
                        );
                        break;
                    }

                    const status = requestedStatus === 'all'
                        ? null
                        : requestedStatus;

                    await showCandidates(target, status);
                    break;
                }

                case 'accept':
                case 'reject': {
                    const target = args[0];
                    const name = args[1];

                    if (!target || !name) {
                        console.log(`[ERROR] Usage: ${cmd} <URL> <PARAMETER>`);
                        break;
                    }

                    await changeCandidateStatus(
                        target,
                        name,
                        cmd === 'accept' ? 'accepted' : 'rejected'
                    );
                    break;
                }

                case 'exit':
                case 'quit':
                    console.log('Exiting...');
                    rl.close();
                    return;

                default:
                    console.log(`[ERROR] Unknown command: ${command}`);
                    console.log('Type help to see available commands.');
            }
        } catch (error) {
            console.error(`[ERROR] ${error.message}`);
        }

        rl.prompt();
    }

    rl.close();
}
