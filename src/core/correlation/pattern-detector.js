import { tokenizeParameterName } from './tokenizer.js';

export const DEFAULT_SEMANTIC_FAMILIES = {
    Identifier: ['id', 'identifier'],
    Name: ['name'],
    Type: ['type'],
    Status: ['status'],
    Token: ['token'],
    Key: ['key'],
    Code: ['code'],
    Value: ['value'],
    Date: ['date'],
    Time: ['time'],
    BooleanIs: ['is'],
    BooleanHas: ['has'],
    BooleanEnable: ['enable', 'enabled']
};

function normalizeFamilies(customFamilies = {}) {
    if (
        !customFamilies ||
        typeof customFamilies !== 'object' ||
        Array.isArray(customFamilies)
    ) {
        throw new TypeError('semanticFamilies must be an object');
    }

    const families = {
        ...DEFAULT_SEMANTIC_FAMILIES,
        ...customFamilies
    };

    return Object.entries(families).map(([name, aliases]) => {
        if (!Array.isArray(aliases)) {
            throw new TypeError(
                `Aliases for family "${name}" must be an array`
            );
        }

        const normalizedAliases = aliases
            .filter(alias => typeof alias === 'string')
            .map(alias => alias.toLowerCase().trim())
            .filter(Boolean);

        return {
            name,
            aliases: [...new Set(normalizedAliases)].sort()
        };
    });
}

function getTokenPosition(index, length) {
    if (index === 0) return 'prefix';
    if (index === length - 1) return 'suffix';
    return 'infix';
}

function detectSemanticPatterns(records, families) {
    const results = [];

    for (const family of families) {
        const matches = [];

        for (const record of records) {
            record.normalizedTokens.forEach((token, index) => {
                if (!family.aliases.includes(token)) return;

                matches.push({
                    parameter: record.original,
                    token: record.tokens[index],
                    tokenIndex: index,
                    position: getTokenPosition(index, record.tokens.length),
                    style: record.style
                });
            });
        }

        if (matches.length > 0) {
            results.push({
                family: family.name,
                aliases: [...family.aliases],
                matches: matches.sort((a, b) =>
                    a.parameter.localeCompare(b.parameter) ||
                    a.tokenIndex - b.tokenIndex
                )
            });
        }
    }

    return results.sort((a, b) =>
        a.family.localeCompare(b.family)
    );
}

function createStructuralPatterns(records) {
    const buckets = new Map();

    for (const record of records) {
        if (record.tokens.length < 2) continue;

        for (let position = 0; position < record.tokens.length; position++) {
            const templateTokens = [...record.normalizedTokens];
            templateTokens[position] = '*';

            const template = templateTokens.join('_');
            const key = `${record.tokens.length}:${position}:${template}`;

            if (!buckets.has(key)) {
                buckets.set(key, {
                    template,
                    tokenCount: record.tokens.length,
                    variablePosition: position,
                    records: new Map()
                });
            }

            buckets.get(key).records.set(record.original, {
                parameter: record.original,
                value: record.tokens[position],
                normalizedValue: record.normalizedTokens[position]
            });
        }
    }

    const patterns = [];

    for (const [key, bucket] of buckets) {
        const evidence = [...bucket.records.values()]
            .sort((a, b) => a.parameter.localeCompare(b.parameter));

        const distinctValues = new Set(
            evidence.map(item => item.normalizedValue)
        );

        if (distinctValues.size < 2) continue;

        patterns.push({
            id: `structural:${key}`,
            type: 'structural',
            template: bucket.template,
            tokenCount: bucket.tokenCount,
            variablePositions: [bucket.variablePosition],
            evidenceCount: evidence.length,
            distinctValueCount: distinctValues.size,
            values: [...new Set(evidence.map(item => item.value))]
                .sort((a, b) => a.localeCompare(b)),
            evidence: evidence.map(item => item.parameter)
        });
    }

    return patterns.sort((a, b) =>
        a.template.localeCompare(b.template) ||
        a.id.localeCompare(b.id)
    );
}

function buildTokenInventory(records) {
    const inventory = new Map();

    for (const record of records) {
        record.normalizedTokens.forEach((normalized, index) => {
            if (!inventory.has(normalized)) {
                inventory.set(normalized, {
                    token: normalized,
                    count: 0,
                    observedForms: new Set(),
                    parameters: new Set()
                });
            }

            const item = inventory.get(normalized);
            item.count++;
            item.observedForms.add(record.tokens[index]);
            item.parameters.add(record.original);
        });
    }

    return [...inventory.values()]
        .map(item => ({
            token: item.token,
            count: item.count,
            observedForms: [...item.observedForms].sort(),
            parameters: [...item.parameters].sort()
        }))
        .sort((a, b) => a.token.localeCompare(b.token));
}

export function detectPatterns(parameterNames, options = {}) {
    if (!Array.isArray(parameterNames)) {
        throw new TypeError('Parameter names must be an array');
    }

    const families = normalizeFamilies(
        options.semanticFamilies || {}
    );

    const uniqueNames = [...new Set(parameterNames)];
    const records = [];

    for (const name of uniqueNames) {
        try {
            records.push(tokenizeParameterName(name));
        } catch {
            // Invalid names are ignored.
        }
    }

    records.sort((a, b) =>
        a.original.localeCompare(b.original)
    );

    return {
        version: 2,
        inputCount: parameterNames.length,
        analyzedCount: records.length,
        ignoredCount: parameterNames.length - records.length,
        semanticPatterns: detectSemanticPatterns(records, families),
        structuralPatterns: createStructuralPatterns(records),
        tokenInventory: buildTokenInventory(records)
    };
}
