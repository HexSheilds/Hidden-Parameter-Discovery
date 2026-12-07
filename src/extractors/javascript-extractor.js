import { parse } from 'acorn';
import { load } from 'cheerio';

const IGNORED_PATHS = [
    /\/analytics?(?:\/|[-_.])/i,
    /\/tracking(?:\/|[-_.])/i,
    /\/advert(?:ising|isement|s)?(?:\/|[-_.])/i,
    /\/ads?(?:\/|[-_.])/i,
    /\/gtag(?:\/|[-_.])/i,
    /\/pixel(?:\/|[-_.])/i,
    /\/hotjar(?:\/|[-_.])/i,
    /\/clarity(?:\/|[-_.])/i,
    /\/tag-manager(?:\/|[-_.])/i
];

const KNOWN_LIBRARY_FILES = [
    /(?:^|\/)jquery(?:[-.][^/]*)?\.js$/i,
    /(?:^|\/)bootstrap(?:[-.][^/]*)?\.js$/i,
    /(?:^|\/)popper(?:[-.][^/]*)?\.js$/i,
    /(?:^|\/)lodash(?:[-.][^/]*)?\.js$/i,
    /(?:^|\/)moment(?:[-.][^/]*)?\.js$/i,
    /(?:^|\/)camera(?:[-.][^/]*)?\.js$/i,
    /(?:^|\/)ekko-lightbox(?:[-.][^/]*)?\.js$/i,
    /(?:^|\/)owl\.carousel(?:[-.][^/]*)?\.js$/i,
    /(?:^|\/)vendor(?:[-.][^/]*)?\.js$/i,
    /(?:^|\/)bundle(?:[-.][^/]*)?\.js$/i,
    /(?:^|\/)scrolling-nav(?:[-.][^/]*)?\.js$/i,
    /(?:^|\/)thumbnail-slider(?:[-.][^/]*)?\.js$/i
];

const THIRD_PARTY_MARKERS =
    /(?:\bgoogle-analytics\b|\bgoogletagmanager\b|\bgtag\s*\(|\bfbq\s*\(|\bhotjar\b|\bclarity\.ms\b|\bmixpanel\b|\bsegment\.io\b|\bamplitude\b|\bdoubleclick\b|\badsbygoogle\b|\bintercom\b|\bcrisp\.chat\b|\btawk\.to\b)/i;

const APPLICATION_MARKERS =
    /(?:\bfetch\s*\(|\bXMLHttpRequest\b|\baxios\b|\.ajax\s*\(|\bFormData\b|\bURLSearchParams\b|\bquerySelector\b|\baddEventListener\b|\bserialize\s*\(|\blocation\.search\b|\bdocument\.forms\b|\.submit\s*\(|\bsearchParams\b|application\/json)/i;

function addName(findings, name) {
    if (typeof name !== 'string') return;
    if (name.length === 0 || !name.trim()) return;

    if (name.toUpperCase().startsWith('__VIEWSTATE')) return;

    findings.add(name);
}

function addPropertyKey(key, findings) {
    if (!key) return;

    if (key.type === 'Identifier') {
        addName(findings, key.name);
    } else if (
        key.type === 'Literal' &&
        typeof key.value === 'string'
    ) {
        addName(findings, key.value);
    }
}

function getPropertyName(property) {
    if (!property || property.type !== 'Property') return null;

    if (!property.computed && property.key.type === 'Identifier') {
        return property.key.name;
    }

    if (
        property.key.type === 'Literal' &&
        typeof property.key.value === 'string'
    ) {
        return property.key.value;
    }

    return null;
}

function extractBindingNames(node, findings) {
    if (!node) return;

    if (node.type === 'Identifier') {
        addName(findings, node.name);
        return;
    }

    if (node.type === 'RestElement') {
        extractBindingNames(node.argument, findings);
        return;
    }

    if (node.type === 'AssignmentPattern') {
        extractBindingNames(node.left, findings);
        return;
    }

    if (node.type === 'ArrayPattern') {
        for (const element of node.elements) {
            extractBindingNames(element, findings);
        }
        return;
    }

    if (node.type === 'ObjectPattern') {
        for (const property of node.properties) {
            if (property.type === 'RestElement') {
                extractBindingNames(property.argument, findings);
            } else {
                if (!property.computed) {
                    addPropertyKey(property.key, findings);
                }
                extractBindingNames(property.value, findings);
            }
        }
    }
}

function buildVariableMap(ast) {
    const variables = new Map();

    function visit(node) {
        if (!node || typeof node !== 'object') return;

        if (
            node.type === 'VariableDeclarator' &&
            node.id.type === 'Identifier' &&
            node.init
        ) {
            variables.set(node.id.name, node.init);
        }

        for (const [key, value] of Object.entries(node)) {
            if (['start', 'end', 'loc'].includes(key)) continue;

            if (Array.isArray(value)) {
                for (const child of value) {
                    if (child && typeof child.type === 'string') {
                        visit(child);
                    }
                }
            } else if (value && typeof value.type === 'string') {
                visit(value);
            }
        }
    }

    visit(ast);
    return variables;
}

function extractAjaxDataValue(node, findings, variables, visited = new Set()) {
    if (!node) return;

    if (node.type === 'ObjectExpression') {
        for (const property of node.properties) {
            if (property.type === 'SpreadElement') {
                extractAjaxDataValue(
                    property.argument,
                    findings,
                    variables,
                    visited
                );
                continue;
            }

            if (property.type !== 'Property') continue;

            addPropertyKey(property.key, findings);

            extractAjaxDataValue(
                property.value,
                findings,
                variables,
                visited
            );
        }

        return;
    }

    if (node.type === 'ArrayExpression') {
        for (const element of node.elements) {
            extractAjaxDataValue(element, findings, variables, visited);
        }
        return;
    }

    if (node.type === 'Identifier') {
        if (visited.has(node.name)) return;

        const initializer = variables.get(node.name);
        if (!initializer) return;

        const nextVisited = new Set(visited);
        nextVisited.add(node.name);

        extractAjaxDataValue(
            initializer,
            findings,
            variables,
            nextVisited
        );

        return;
    }

    if (
        (
            node.type === 'CallExpression' ||
            node.type === 'NewExpression'
        ) &&
        node.callee.type === 'Identifier' &&
        node.callee.name === 'URLSearchParams'
    ) {
        extractAjaxDataValue(
            node.arguments[0],
            findings,
            variables,
            visited
        );
        return;
    }

    if (
        node.type === 'CallExpression' &&
        node.callee.type === 'MemberExpression' &&
        !node.callee.computed &&
        node.callee.object.type === 'Identifier' &&
        node.callee.object.name === 'JSON' &&
        node.callee.property.name === 'stringify'
    ) {
        extractAjaxDataValue(
            node.arguments[0],
            findings,
            variables,
            visited
        );
    }
}

function isJQueryAjaxCall(node) {
    if (!node || node.type !== 'CallExpression') return false;

    const callee = node.callee;

    if (
        callee.type !== 'MemberExpression' ||
        callee.computed ||
        callee.property.type !== 'Identifier' ||
        callee.property.name !== 'ajax'
    ) {
        return false;
    }

    return (
        callee.object.type === 'Identifier' &&
        ['jQuery', '$'].includes(callee.object.name)
    );
}

function isFetchCall(node) {
    return (
        node?.type === 'CallExpression' &&
        node.callee.type === 'Identifier' &&
        node.callee.name === 'fetch'
    );
}

function isAxiosCall(node) {
    if (node?.type !== 'CallExpression') return false;

    const callee = node.callee;

    if (
        callee.type === 'Identifier' &&
        callee.name === 'axios'
    ) {
        return true;
    }

    if (
        callee.type !== 'MemberExpression' ||
        callee.computed ||
        callee.object.type !== 'Identifier' ||
        callee.object.name !== 'axios' ||
        callee.property.type !== 'Identifier'
    ) {
        return false;
    }

    return [
        'request',
        'post',
        'put',
        'patch',
        'delete',
        'get',
        'head',
        'options'
    ].includes(callee.property.name);
}

function walkAxiosConfig(config, findings, variables) {
    if (!config || config.type !== 'ObjectExpression') return;

    for (const property of config.properties) {
        if (property.type !== 'Property') continue;

        const name = getPropertyName(property);

        if (name === 'data' || name === 'params') {
            extractAjaxDataValue(
                property.value,
                findings,
                variables
            );
        }
    }
}

function walkAxiosCall(node, findings, variables) {
    const callee = node.callee;

    if (callee.type === 'Identifier' || callee.property.name === 'request') {
        walkAxiosConfig(node.arguments[0], findings, variables);
        return;
    }

    const method = callee.property.name;

    if (['post', 'put', 'patch'].includes(method)) {
        extractAjaxDataValue(
            node.arguments[1],
            findings,
            variables
        );

        walkAxiosConfig(node.arguments[2], findings, variables);
        return;
    }

    // GET, DELETE, HEAD, OPTIONS may carry parameters in config.
    walkAxiosConfig(node.arguments[1], findings, variables);
}

function walkFetchOptions(options, findings, variables) {
    if (!options || options.type !== 'ObjectExpression') return;

    for (const property of options.properties) {
        if (property.type !== 'Property') continue;

        if (getPropertyName(property) === 'body') {
            extractAjaxDataValue(
                property.value,
                findings,
                variables
            );
        }
    }
}

function walkAjaxSettings(settings, findings, variables) {
    if (!settings || settings.type !== 'ObjectExpression') {
        return;
    }

    for (const property of settings.properties) {
        if (property.type === 'SpreadElement') {
            walk(property.argument, findings, variables);
            continue;
        }

        if (property.type !== 'Property') continue;

        const propertyName = getPropertyName(property);

        if (propertyName === 'data') {
            extractAjaxDataValue(
                property.value,
                findings,
                variables
            );
        } else {
            // Keep analyzing callback functions and other expressions,
            // but do not treat AJAX configuration names as parameters.
            walk(property.value, findings, variables);
        }
    }
}


function buildXhrVariableMap(ast) {
    const xhrVariables = new Set();

    function visit(node) {
        if (!node || typeof node !== 'object') return;

        if (
            node.type === 'VariableDeclarator' &&
            node.id.type === 'Identifier' &&
            node.init?.type === 'NewExpression' &&
            node.init.callee.type === 'Identifier' &&
            node.init.callee.name === 'XMLHttpRequest'
        ) {
            xhrVariables.add(node.id.name);
        }

        for (const [key, value] of Object.entries(node)) {
            if (['start', 'end', 'loc'].includes(key)) continue;

            if (Array.isArray(value)) {
                for (const child of value) {
                    if (child && typeof child.type === 'string') visit(child);
                }
            } else if (value && typeof value.type === 'string') {
                visit(value);
            }
        }
    }

    visit(ast);
    return xhrVariables;
}

function isRequestDataAppendCall(node, variables) {
    if (
        node?.type !== 'CallExpression' ||
        node.callee.type !== 'MemberExpression' ||
        node.callee.computed ||
        node.callee.property.type !== 'Identifier' ||
        node.callee.property.name !== 'append' ||
        node.callee.object.type !== 'Identifier'
    ) {
        return false;
    }

    const initializer = variables.get(node.callee.object.name);

    return (
        initializer?.type === 'NewExpression' &&
        initializer.callee.type === 'Identifier' &&
        ['URLSearchParams', 'FormData'].includes(initializer.callee.name)
    );
}

function isXhrSendCall(node, xhrVariables) {
    return (
        node?.type === 'CallExpression' &&
        node.callee.type === 'MemberExpression' &&
        !node.callee.computed &&
        node.callee.property.type === 'Identifier' &&
        node.callee.property.name === 'send' &&
        node.callee.object.type === 'Identifier' &&
        xhrVariables.has(node.callee.object.name)
    );
}

function walk(node, findings, variables) {
    if (!node || typeof node !== 'object') return;

    // Extract ordinary and destructured function parameters.
    if (
        node.type === 'FunctionDeclaration' ||
        node.type === 'FunctionExpression' ||
        node.type === 'ArrowFunctionExpression'
    ) {
        for (const parameter of node.params || []) {
            extractBindingNames(parameter, findings);
        }
    }

    if (node.type === 'VariableDeclarator') {
        extractBindingNames(node.id, findings);
    }

    if (isJQueryAjaxCall(node)) {
        const settings = node.arguments[0];

        if (settings?.type === 'ObjectExpression') {
            walkAjaxSettings(settings, findings, variables);
        } else if (settings) {
            walk(settings, findings, variables);
        }

        // Do not process the AJAX settings object again as a generic object.
        for (const argument of node.arguments.slice(1)) {
            walk(argument, findings, variables);
        }

        return;
    }

    if (isFetchCall(node)) {
        walkFetchOptions(node.arguments[1], findings, variables);
        return;
    }

    if (isAxiosCall(node)) {
        walkAxiosCall(node, findings, variables);
        return;
    }

    if (isRequestDataAppendCall(node, variables)) {
        const key = node.arguments[0];

        if (key?.type === 'Literal' && typeof key.value === 'string') {
            addName(findings, key.value);
        }
    }

    if (isXhrSendCall(node, variables.xhrVariables)) {
        extractAjaxDataValue(
            node.arguments[0],
            findings,
            variables
        );
        return;
    }

    if (node.type === 'ObjectExpression') {
        for (const property of node.properties) {
            if (property.type !== 'Property') continue;

            if (!property.computed) {
                addPropertyKey(property.key, findings);
                continue;
            }

            const key = property.key;

            if (key.type === 'Identifier') {
                addName(findings, key.name);

                const initializer = variables.get(key.name);

                if (
                    initializer?.type === 'Literal' &&
                    typeof initializer.value === 'string'
                ) {
                    addName(findings, initializer.value);
                } else if (
                    initializer?.type === 'TemplateLiteral' &&
                    initializer.expressions.length === 0
                ) {
                    addName(
                        findings,
                        initializer.quasis[0]?.value?.cooked
                    );
                }
            } else if (
                key.type === 'Literal' &&
                typeof key.value === 'string'
            ) {
                addName(findings, key.value);
            } else if (
                key.type === 'TemplateLiteral' &&
                key.expressions.length === 0
            ) {
                addName(
                    findings,
                    key.quasis[0]?.value?.cooked
                );
            }
        }
    }

    for (const [key, value] of Object.entries(node)) {
        if (['start', 'end', 'loc'].includes(key)) continue;

        if (Array.isArray(value)) {
            for (const child of value) {
                if (child && typeof child.type === 'string') {
                    walk(child, findings, variables);
                }
            }
        } else if (value && typeof value.type === 'string') {
            walk(value, findings, variables);
        }
    }
}

function extractJson(value, findings) {
    if (Array.isArray(value)) {
        for (const item of value) extractJson(item, findings);
        return;
    }

    if (!value || typeof value !== 'object') return;

    for (const [key, child] of Object.entries(value)) {
        addName(findings, key);
        extractJson(child, findings);
    }
}

export function extractJavaScriptSource(source) {
    const findings = new Set();

    if (!source || !source.trim()) return [];

    let ast;

    try {
        ast = parse(source, {
            ecmaVersion: 'latest',
            sourceType: 'module',
            allowReturnOutsideFunction: true,
            allowAwaitOutsideFunction: true
        });
    } catch {
        try {
            ast = parse(source, {
                ecmaVersion: 'latest',
                sourceType: 'script',
                allowReturnOutsideFunction: true,
                allowAwaitOutsideFunction: true
            });
        } catch {
            return [];
        }
    }

    const variables = buildVariableMap(ast);
    variables.xhrVariables = buildXhrVariableMap(ast);

    walk(ast, findings, variables);

    return [...findings];
}

export function extractJavaScript(html) {
    const findings = new Set();
    const $ = load(html);

    $('script:not([src])').each((_, element) => {
        const script = $(element);
        const type = (script.attr('type') || '').toLowerCase();
        const source = script.html() || '';

        if (
            type &&
            !type.includes('javascript') &&
            !type.includes('ecmascript') &&
            type !== 'module'
        ) {
            if (type.includes('json')) {
                try {
                    extractJson(JSON.parse(source), findings);
                } catch {}
            }
            return;
        }

        for (const name of extractJavaScriptSource(source)) {
            addName(findings, name);
        }
    });

    return [...findings];
}

export function extractJavaScriptUrls(html, baseUrl) {
    const $ = load(html);
    const urls = new Set();

    let base;

    try {
        base = new URL(baseUrl);
    } catch {
        return [];
    }

    $('script[src]').each((_, element) => {
        const src = $(element).attr('src');
        if (!src) return;

        try {
            const resolved = new URL(src, base);

            if (
                !['http:', 'https:'].includes(resolved.protocol) ||
                resolved.hostname.toLowerCase() !== base.hostname.toLowerCase()
            ) {
                return;
            }

            if (IGNORED_PATHS.some(pattern => pattern.test(resolved.pathname))) {
                return;
            }

            if (KNOWN_LIBRARY_FILES.some(pattern => pattern.test(resolved.pathname))) {
                return;
            }

            urls.add(resolved.href);
        } catch {}
    });

    return [...urls];
}

export function isApplicationJavaScript(source) {
    if (!source || !source.trim()) return false;

    const hasApplicationMarkers = APPLICATION_MARKERS.test(source);
    const hasThirdPartyMarkers = THIRD_PARTY_MARKERS.test(source);

    if (hasThirdPartyMarkers && !hasApplicationMarkers) {
        return false;
    }

    // Unknown and ambiguous scripts are retained.
    return true;
}
export function isAnalyzableJavaScriptUrl(value) {
    try {
        const url = new URL(value);
        if (!['http:', 'https:'].includes(url.protocol)) return false;
        if (IGNORED_PATHS.some(pattern => pattern.test(url.pathname))) return false;
        if (KNOWN_LIBRARY_FILES.some(pattern => pattern.test(url.pathname))) return false;
        return true;
    } catch {
        return false;
    }
}
