function parseCustomHeader(value) {
    if (typeof value !== 'string') throw new Error('--header requires a value in "Name: value" format');
    const separator = value.indexOf(':');
    if (separator <= 0) throw new Error('--header requires a value in "Name: value" format');
    const name = value.slice(0, separator).trim();
    const headerValue = value.slice(separator + 1).trim();
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) throw new Error(`Invalid custom header name: ${name || '(empty)'}`);
    if (/[\r\n]/.test(headerValue)) throw new Error(`Invalid value for custom header: ${name}`);
    if (['user-agent', 'host', 'content-length', 'connection', 'transfer-encoding'].includes(name.toLowerCase())) {
        throw new Error(`The ${name} header is managed by the HTTP client or browser and cannot be overridden`);
    }
    return { name, value: headerValue };
}

function setHeader(headers, name, value) {
    const existing = Object.keys(headers).find(key => key.toLowerCase() === name.toLowerCase());
    if (existing) delete headers[existing];
    headers[name] = value;
}

function readOptionValue(args, index, option) {
    const value = args[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`${option} requires a value`);
    return value;
}

export function getArguments(args = process.argv.slice(2)) {
    if (!Array.isArray(args)) throw new TypeError('Arguments must be an array');
    const options = {
        help: false, version: false, headless: false, target: null, headers: {},
        urlsFile: null, burpSitemapFile: null, rawRequestFile: null,
        offlinePath: null, urlOverride: null
    };

    for (let index = 0; index < args.length; index++) {
        const arg = args[index];
        if (arg === '--help' || arg === '-h') { options.help = true; continue; }
        if (arg === '--version' || arg === '-v') { options.version = true; continue; }
        if (arg === '--headless') { options.headless = true; continue; }
        if (arg === '--header') {
            const parsed = parseCustomHeader(readOptionValue(args, index++, '--header'));
            setHeader(options.headers, parsed.name, parsed.value);
            continue;
        }
        if (arg.startsWith('--header=')) {
            const parsed = parseCustomHeader(arg.slice('--header='.length));
            setHeader(options.headers, parsed.name, parsed.value);
            continue;
        }
        const fileOptions = new Map([
            ['--urls', 'urlsFile'], ['--burp-sitemap', 'burpSitemapFile'],
            ['--raw-request', 'rawRequestFile'], ['--offline', 'offlinePath'],
            ['--url', 'urlOverride']
        ]);
        if (fileOptions.has(arg)) {
            const value = readOptionValue(args, index++, arg);
            const key = fileOptions.get(arg);
            if (options[key] !== null) throw new Error(`${arg} may only be specified once`);
            options[key] = value;
            continue;
        }
        if (arg.startsWith('-')) throw new Error(`Unknown option: ${arg}`);
        if (options.target !== null) throw new Error('Only one target URL is supported');
        options.target = arg;
    }

    if (options.help && options.version) throw new Error('--help and --version cannot be used together');
    const selectedModes = [options.urlsFile, options.burpSitemapFile, options.rawRequestFile, options.offlinePath].filter(Boolean).length;
    if (selectedModes > 1) throw new Error('Choose only one input mode: --urls, --burp-sitemap, --raw-request, or --offline');
    const hasScanOptions = options.target || options.headless || Object.keys(options.headers).length || selectedModes || options.urlOverride;
    if ((options.help || options.version) && hasScanOptions) throw new Error('Help and version options cannot be combined with scan options');
    if (options.target && selectedModes) throw new Error('Do not combine a positional target URL with an import mode');
    if (options.urlOverride && !options.offlinePath && !options.rawRequestFile) throw new Error('--url can only be used with --offline or --raw-request');
    if (options.rawRequestFile && (options.headless || Object.keys(options.headers).length)) throw new Error('--raw-request is an offline import and cannot be combined with --headless or --header');
    if (options.offlinePath && (options.headless || Object.keys(options.headers).length)) throw new Error('--offline cannot be combined with --headless or --header');
    if (options.headless && !options.target && !options.urlsFile && !options.burpSitemapFile) throw new Error('--headless requires a target URL or URL input file');
    if (Object.keys(options.headers).length && !options.target && !options.urlsFile && !options.burpSitemapFile) throw new Error('--header requires a target URL or URL input file');
    if (!options.target && !selectedModes && options.urlOverride) throw new Error('Missing input mode');
    return options;
}
