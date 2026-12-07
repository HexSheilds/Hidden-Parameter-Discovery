import { tokenizeParameterName } from './tokenizer.js';

const DEFAULT_MAX_CANDIDATES = 500;
const DEFAULT_MIN_CONFIDENCE = 0.35;

function validateOptions(options) {
    const maxCandidates =
        options.maxCandidates ?? DEFAULT_MAX_CANDIDATES;

    const minConfidence =
        options.minConfidence ?? DEFAULT_MIN_CONFIDENCE;

    if (
        !Number.isInteger(maxCandidates) ||
        maxCandidates < 1 ||
        maxCandidates > 10000
    ) {
        throw new RangeError(
            'maxCandidates must be an integer between 1 and 10000'
        );
    }

    if (
        typeof minConfidence !== 'number' ||
        !Number.isFinite(minConfidence) ||
        minConfidence < 0 ||
        minConfidence > 1
    ) {
        throw new RangeError(
            'minConfidence must be a number between 0 and 1'
        );
    }

    return { maxCandidates, minConfidence };
}

function capitalize(value) {
    return value.length
        ? value[0].toUpperCase() + value.slice(1).toLowerCase()
        : value;
}

function renderTokens(tokens, style, original) {
    let originalTokens;

    try {
        originalTokens = tokenizeParameterName(original).tokens;
    } catch {
        originalTokens = [];
    }

    const rendered = tokens.map((token, index) => {
        if (originalTokens[index] === token) return token;

        const normalized = token.toLowerCase();

        switch (style) {
            case 'uppercase':
            case 'uppercase_snake_case':
            case 'uppercase_kebab-case':
                return normalized.toUpperCase();

            case 'PascalCase':
                return capitalize(normalized);

            case 'camelCase':
                return index === 0 ? normalized : capitalize(normalized);

            default:
                return normalized;
        }
    });

    switch (style) {
        case 'snake_case':
        case 'uppercase_snake_case':
            return rendered.join('_');

        case 'kebab-case':
        case 'uppercase_kebab-case':
            return rendered.join('-');

        case 'uppercase':
            return rendered.join('_');

        case 'PascalCase':
        case 'camelCase':
            return rendered.join('');

        default:
            if (original.includes('_')) return rendered.join('_');
            if (original.includes('-')) return rendered.join('-');
            return rendered.join('');
    }
}

function normalizedKey(name) {
    try {
        return tokenizeParameterName(name)
            .normalizedTokens
            .join('\u0000');
    } catch {
        return null;
    }
}

function uniqueNames(values) {
    const result = new Map();

    for (const value of values || []) {
        if (typeof value !== 'string') continue;

        const key = normalizedKey(value);

        if (key && !result.has(key)) {
            result.set(key, value);
        }
    }

    return [...result.values()].sort();
}

function stableStringify(value) {
    if (Array.isArray(value)) {
        return `[${value.map(stableStringify).join(',')}]`;
    }

    if (value && typeof value === 'object') {
        return `{${Object.keys(value)
            .sort()
            .map(key =>
                `${JSON.stringify(key)}:${stableStringify(value[key])}`
            )
            .join(',')
        }}`;
    }

    return JSON.stringify(value);
}

function getReplacementEvidence(relationship, alternative) {
    const mapped =
        relationship.replacementEvidenceByAlternative?.[alternative];

    if (Array.isArray(mapped)) {
        return uniqueNames(mapped);
    }

    return uniqueNames(
        (relationship.replacementEvidence || []).filter(
            item => normalizedKey(item) === normalizedKey(alternative)
        )
    );
}

function createContextEvidence(
    relationship,
    source,
    record,
    alternative
) {
    const tokenIndex = relationship.tokenIndex;

    return {
        generationMethod: 'contextual-substitution',
        replacementMode: relationship.replacementMode || 'unspecified',
        relationshipId: relationship.id,
        sourceParameter: source,
        replacementToken: alternative,
        replacementEvidence: getReplacementEvidence(
            relationship,
            alternative
        ),
        replacedToken: record.tokens[tokenIndex],
        tokenIndex,
        contextBefore: [...record.tokens.slice(0, tokenIndex)],
        contextAfter: [...record.tokens.slice(tokenIndex + 1)],
        structuralSupport: relationship.structuralSupport || [],
        reason: relationship.reason
    };
}

function createSemanticEvidence(pattern, match) {
    return {
        generationMethod: 'semantic-substitution',
        family: pattern.family,
        sourceParameter: match.parameter,
        replacedToken: match.token,
        replacementToken: null,
        tokenIndex: match.tokenIndex,
        tokenPosition: match.position,
        reason: `Alternative token belongs to semantic family "${pattern.family}".`
    };
}

function calculateContextConfidence(evidence) {
    const sourceParameters = uniqueNames(
        evidence.map(item => item.sourceParameter)
    );

    const replacementParameters = uniqueNames(
        evidence.flatMap(item => item.replacementEvidence || [])
    );

    const sourceSupport = Math.min(
        0.15,
        Math.max(0, sourceParameters.length - 1) * 0.05
    );

    const replacementSupport = Math.min(
        0.10,
        Math.max(0, replacementParameters.length - 1) * 0.05
    );

    const baseConfidence = 0.45;

    return {
        method: 'contextual-substitution',
        baseConfidence,
        distinctSourceCount: sourceParameters.length,
        sourceSupport,
        distinctReplacementCount: replacementParameters.length,
        replacementSupport,
        confidence: Number(
            Math.min(
                0.85,
                baseConfidence + sourceSupport + replacementSupport
            ).toFixed(2)
        )
    };
}

function calculateSemanticConfidence(evidence) {
    const sourceParameters = uniqueNames(
        evidence.map(item => item.sourceParameter)
    );

    const baseConfidence = 0.55;

    const sourceSupport = Math.min(
        0.15,
        Math.max(0, sourceParameters.length - 1) * 0.05
    );

    return {
        method: 'semantic-substitution',
        baseConfidence,
        distinctSourceCount: sourceParameters.length,
        sourceSupport,
        confidence: Number(
            Math.min(0.85, baseConfidence + sourceSupport).toFixed(2)
        )
    };
}

function calculateCandidateConfidence(candidate) {
    const methodScores = [];

    for (const method of candidate.generationMethods) {
        const evidence = candidate.evidence.filter(
            item => item.generationMethod === method
        );

        if (evidence.length === 0) continue;

        if (method === 'contextual-substitution') {
            methodScores.push(calculateContextConfidence(evidence));
        } else if (method === 'semantic-substitution') {
            methodScores.push(calculateSemanticConfidence(evidence));
        }
    }

    methodScores.sort((a, b) =>
        b.confidence - a.confidence ||
        a.method.localeCompare(b.method)
    );

    const selected = methodScores[0];

    return {
        confidence: selected?.confidence ?? 0,
        confidenceBreakdown: {
            selectedMethod: selected?.method ?? null,
            methodScores
        }
    };
}

function addCandidate(candidates, candidate) {
    const key = normalizedKey(candidate.name);
    if (!key) return;

    if (!candidates.has(key)) {
        candidates.set(key, {
            name: candidate.name,
            status: 'pending',
            evidence: new Map(),
            generationMethods: new Set()
        });
    }

    const existing = candidates.get(key);
    const evidenceKey = stableStringify(candidate.evidence);

    existing.evidence.set(evidenceKey, candidate.evidence);
    existing.generationMethods.add(candidate.method);
}

function expandContextualRelationships(
    correlation,
    realKeys,
    candidates
) {
    for (const relationship of correlation.contextualRelationships || []) {
        for (const alternative of relationship.alternatives || []) {
            const replacementEvidence = getReplacementEvidence(
                relationship,
                alternative
            );

            if (replacementEvidence.length === 0) continue;

            for (const source of relationship.sourceParameters || []) {
                let record;

                try {
                    record = tokenizeParameterName(source);
                } catch {
                    continue;
                }

                const tokenIndex = relationship.tokenIndex;

                if (
                    !Number.isInteger(tokenIndex) ||
                    tokenIndex < 0 ||
                    tokenIndex >= record.tokens.length
                ) {
                    continue;
                }

                if (
                    !(relationship.observedTokens || []).includes(
                        record.normalizedTokens[tokenIndex]
                    )
                ) {
                    continue;
                }

                const tokens = [...record.tokens];
                tokens[tokenIndex] = alternative;

                const name = renderTokens(tokens, record.style, source);
                const key = normalizedKey(name);

                if (!key || realKeys.has(key)) continue;

                addCandidate(candidates, {
                    name,
                    method: 'contextual-substitution',
                    evidence: createContextEvidence(
                        relationship,
                        source,
                        record,
                        alternative
                    )
                });
            }
        }
    }
}

function expandSemanticPatterns(
    correlation,
    realKeys,
    candidates
) {
    for (const pattern of correlation.semanticPatterns || []) {
        for (const match of pattern.matches || []) {
            const aliases = (pattern.aliases || [])
                .filter(alias =>
                    alias.toLowerCase() !== match.token.toLowerCase()
                );

            if (aliases.length === 0) continue;

            let record;

            try {
                record = tokenizeParameterName(match.parameter);
            } catch {
                continue;
            }

            if (
                !Number.isInteger(match.tokenIndex) ||
                match.tokenIndex < 0 ||
                match.tokenIndex >= record.tokens.length
            ) {
                continue;
            }

            for (const alias of aliases) {
                const tokens = [...record.tokens];
                tokens[match.tokenIndex] = alias;

                const name = renderTokens(
                    tokens,
                    record.style,
                    match.parameter
                );

                const key = normalizedKey(name);

                if (!key || realKeys.has(key)) continue;

                addCandidate(candidates, {
                    name,
                    method: 'semantic-substitution',
                    evidence: {
                        ...createSemanticEvidence(pattern, match),
                        replacementToken: alias
                    }
                });
            }
        }
    }
}

export function expandPatterns(correlation, options = {}) {
    if (
        !correlation ||
        typeof correlation !== 'object' ||
        !Array.isArray(correlation.realParameters)
    ) {
        throw new TypeError('A valid correlation result is required');
    }

    const { maxCandidates, minConfidence } = validateOptions(options);

    const realKeys = new Set(
        correlation.realParameters
            .map(normalizedKey)
            .filter(Boolean)
    );

    const candidates = new Map();

    expandContextualRelationships(
        correlation,
        realKeys,
        candidates
    );

    expandSemanticPatterns(
        correlation,
        realKeys,
        candidates
    );

    const results = [...candidates.values()]
        .map(candidate => {
            const evidence = [...candidate.evidence.values()]
                .sort((a, b) =>
                    stableStringify(a).localeCompare(stableStringify(b))
                );

            const generationMethods = [
                ...candidate.generationMethods
            ].sort();

            const scored = calculateCandidateConfidence({
                evidence,
                generationMethods
            });

            return {
                name: candidate.name,
                status: 'pending',
                confidence: scored.confidence,
                confidenceBreakdown: scored.confidenceBreakdown,
                evidence,
                generationMethods
            };
        })
        .filter(candidate =>
            candidate.confidence >= minConfidence
        )
        .sort((a, b) =>
            b.confidence - a.confidence ||
            a.name.localeCompare(b.name)
        );

    const selected = results.slice(0, maxCandidates);

    return {
        version: 3,
        inputCount: correlation.realParameters.length,
        candidateCount: selected.length,
        omittedCount: results.length - selected.length,
        candidates: selected
    };
}
