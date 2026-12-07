import fs from 'node:fs/promises';
import path from 'node:path';

export async function saveFindings(hostPath, findings) {
    const outputPath = path.join(hostPath, 'parameters.txt');

    let existing = [];

    try {
        const content = await fs.readFile(outputPath, 'utf8');
        existing = content
            .split(/\r?\n/)
            .filter(name => name.length > 0);
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }

    const parameters = new Set(existing);

    for (const name of findings) {
        if (
            typeof name === 'string' &&
            name.trim().length > 0 &&
            !name.toUpperCase().startsWith('__VIEWSTATE')
        ) {
            parameters.add(name);
        }
    }

    const sorted = [...parameters].sort((a, b) => a.localeCompare(b));

    await fs.writeFile(
        outputPath,
        sorted.length ? `${sorted.join('\n')}\n` : '',
        'utf8'
    );

    return {
        outputPath,
        total: sorted.length
    };
}
