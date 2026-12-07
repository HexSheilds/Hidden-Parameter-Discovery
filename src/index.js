import { getArguments } from './cli/arguments.js';
import { startInteractiveCLI, showHelp } from './cli/interactive.js';
import { runScan } from './core/scan-manager.js';
import { analyzeRawRequestFile, analyzeOfflineInput, readUrlInputFile } from './core/import-manager.js';

async function main() {
    try {
        const options = getArguments();

        if (options.help) {
            showHelp();
            return;
        }

        if (options.version) {
            console.log('Hidden Parameter Discovery v1.0.0');
            return;
        }

        if (options.rawRequestFile) {
            const result = await analyzeRawRequestFile(options.rawRequestFile, options.urlOverride);
            console.log(`[IMPORT] Raw request findings: ${result.findings.length}`);
            console.log(`[PARAMETERS] ${result.saved.outputPath}`);
            return;
        }

        if (options.offlinePath) {
            const result = await analyzeOfflineInput(options.offlinePath, options.urlOverride);
            console.log(`[IMPORT] Offline response findings: ${result.findings.length}`);
            console.log(`[PARAMETERS] ${result.saved.outputPath}`);
            return;
        }

        if (options.urlsFile || options.burpSitemapFile) {
            const kind = options.burpSitemapFile ? 'burp-sitemap' : 'urls';
            const inputFile = options.burpSitemapFile || options.urlsFile;
            const urls = await readUrlInputFile(inputFile, kind);
            console.log(`[INPUT] ${urls.length} unique URL(s)`);
            let succeeded = 0;
            for (const target of urls) {
                try {
                    await runScan(target, { headless: options.headless, headers: options.headers });
                    succeeded++;
                } catch (error) {
                    console.error(`[ERROR] ${target}: ${error.message}`);
                }
            }
            console.log(`[COMPLETE] ${succeeded}/${urls.length} URL(s) scanned successfully`);
            if (succeeded !== urls.length) process.exitCode = 1;
            return;
        }

        if (options.target) {
            await runScan(options.target, { headless: options.headless, headers: options.headers });
            return;
        }

        await startInteractiveCLI();
    } catch (error) {
        console.error(`[ERROR] ${error.message}`);
        process.exitCode = 1;
    }
}

main();
