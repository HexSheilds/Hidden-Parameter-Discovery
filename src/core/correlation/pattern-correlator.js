import { tokenizeParameterName } from './tokenizer.js';
import { detectPatterns } from './pattern-detector.js';

const BLOCKED_REPLACEMENT_TOKENS = new Set([
    'phpsessid', 'sessid', 'sessionid', 'jsessionid',
    'aspnet_sessionid', 'cfid', 'cftoken', 'csrf',
    'xsrf', 'nonce', 'uuid', 'guid', 'www',
    'http', 'https', 'html', 'javascript',
    'stylesheet', 'script', 'src', 'href',
    'class', 'style', 'width', 'height',
    'fullwidth', 'fullscreen', 'interval',
    'timeout', 'duration', 'shadow', 'slides',
    'slideindex', 'touchenabled', 'swipe',
    'true', 'false', 'null', 'undefined'
]);

// Entity concepts allowed for structurally supported substitutions.
const ENTITY_TOKENS = new Set([
    'user', 'account', 'profile', 'customer',
    'member', 'person', 'contact', 'client',
    'product', 'item', 'order', 'organization',
    'organisation', 'company', 'group', 'team',
    'employee', 'owner', 'admin', 'administrator',
    'subscriber', 'visitor', 'guest'
]);

function normalizeInput(parameterNames) {
    if (!Array.isArray(parameterNames)) {
        throw new TypeError('Parameter names must be an array');
    }

    const records = [];

    for (const name of new Set(parameterNames)) {
        try {
            records.push(tokenizeParameterName(name));
        } catch {
            // Invalid input is ignored.
        }
    }

    return records.sort((a, b) =>
        a.original.localeCompare(b.original)
    );
}

function createStructuralRelationships(patterns) {
    return patterns.map(pattern => ({
        id: `relationship:${pattern.id}`,
        type: 'structural-substitution',
        template: pattern.template,
        tokenCount: pattern.tokenCount,
        variablePositions: [...pattern.variablePositions],
        values: [...pattern.values],
        evidence: [...pattern.evidence],
        evidenceCount: pattern.evidenceCount,
        distinctValueCount: pattern.distinctValueCount,
        reason: 'Multiple real parameter names share the same token structure.'
    }));
}

function isUsableStandaloneReplacement(record) {
    if (record.tokens.length !== 1) return false;

    const token = record.normalizedTokens[0];

    if (!token || token.length < 3) return false;
    if (!/^[a-z][a-z0-9]*$/.test(token)) return false;
    if (BLOCKED_REPLACEMENT_TOKENS.has(token)) return false;
    if (record.style === 'uppercase') return false;

    return true;
}

function buildStandaloneInventory(records) {
    const standalone = new Map();

    for (const record of records) {
        if (!isUsableStandaloneReplacement(record)) continue;

        const token = record.normalizedTokens[0];

        if (!standalone.has(token)) {
            standalone.set(token, new Set());
        }

        standalone.get(token).add(record.original);
    }

    return standalone;
}

function buildSemanticTerminalSet(semanticPatterns) {
    const result = new Set();

    for (const pattern of semanticPatterns) {
        for (const match of pattern.matches || []) {
            try {
                const record = tokenizeParameterName(match.parameter);

                if (match.tokenIndex === record.tokens.length - 1) {
                    result.add(record.original);
                }
            } catch {
                // Ignore invalid evidence.
            }
        }
    }

    return result;
}

function buildStructuralSupportIndex(structuralPatterns) {
    const result = new Map();

    for (const pattern of structuralPatterns) {
        const support = {
            patternId: pattern.id,
            template: pattern.template,
            variablePositions: [...pattern.variablePositions],
            evidence: [...pattern.evidence],
            distinctValueCount: pattern.distinctValueCount
        };

        for (const parameter of pattern.evidence || []) {
            if (!result.has(parameter)) {
                result.set(parameter, []);
            }

            result.get(parameter).push(support);
        }
    }

    return result;
}

/**
 * A middle-token substitution is allowed only if:
 * - the source belongs to a real structural pattern;
 * - the exact token position is variable in that pattern;
 * - at least two distinct values were observed there;
 * - the pattern contains the source parameter as evidence.
 */
function findSupportingStructuralPatterns(
    source,
    tokenIndex,
    structuralSupportByParameter
) {
    return (structuralSupportByParameter.get(source) || [])
        .filter(pattern =>
            pattern.evidence.includes(source) &&
            pattern.variablePositions.includes(tokenIndex) &&
            pattern.distinctValueCount >= 2
        );
}

function createContextualRelationships({
    records,
    semanticPatterns,
    structuralPatterns
}) {
    const standalone = buildStandaloneInventory(records);
    const semanticTerminalParameters =
        buildSemanticTerminalSet(semanticPatterns);

    const structuralSupportByParameter =
        buildStructuralSupportIndex(structuralPatterns);

    const relationships = new Map();

    function addRelationship({
        record,
        tokenIndex,
        alternative,
        evidenceSet,
        mode,
        structuralSupport = []
    }) {
        const before = record.normalizedTokens.slice(0, tokenIndex);
        const after = record.normalizedTokens.slice(tokenIndex + 1);
        const observedToken = record.normalizedTokens[tokenIndex];

        if (record.normalizedTokens.includes(alternative)) return;

        const key = [
            mode,
            before.join('\u0000'),
            '*',
            after.join('\u0000'),
            alternative
        ].join('|');

        if (!relationships.has(key)) {
            relationships.set(key, {
                id: `context:${key}`,
                type: 'contextual-substitution',
                tokenIndex,
                contextBefore: record.tokens.slice(0, tokenIndex),
                contextAfter: record.tokens.slice(tokenIndex + 1),
                observedTokens: new Set(),
                alternatives: new Set(),
                sourceParameters: new Set(),
                replacementEvidenceByAlternative: new Map(),
                structuralSupport: new Map(),
                replacementMode: mode,
                reason: mode === 'entity-structural'
                    ? 'A real structural pattern supports replacing an entity token while preserving its semantic terminal.'
                    : 'A recognized UI marker is replaced only by an explicitly allowed standalone composition token.'
            });
        }

        const relationship = relationships.get(key);

        relationship.observedTokens.add(observedToken);
        relationship.alternatives.add(alternative);
        relationship.sourceParameters.add(record.original);

        if (!relationship.replacementEvidenceByAlternative.has(alternative)) {
            relationship.replacementEvidenceByAlternative.set(
                alternative,
                new Set()
            );
        }

        const replacementEvidence =
            relationship.replacementEvidenceByAlternative.get(alternative);

        for (const item of evidenceSet) {
            replacementEvidence.add(item);
        }

        for (const support of structuralSupport) {
            relationship.structuralSupport.set(
                support.patternId,
                support
            );
        }
    }

    for (const record of records) {
        if (record.tokens.length < 2) continue;

        const lastIndex = record.tokens.length - 1;
        const hasSemanticTerminal =
            semanticTerminalParameters.has(record.original);

        // Rule 1: structural entity substitution.
        // Example:
        // user_profile_id + user_customer_id + account
        // -> user_account_id
        if (hasSemanticTerminal && record.tokens.length >= 3) {
            const tokenIndex = record.tokens.length - 2;
            const observedToken = record.normalizedTokens[tokenIndex];

            if (ENTITY_TOKENS.has(observedToken)) {
                const support = findSupportingStructuralPatterns(
                    record.original,
                    tokenIndex,
                    structuralSupportByParameter
                );

                // No structural evidence means no substitution.
                if (support.length > 0) {
                    for (const [alternative, evidenceSet] of standalone) {
                        if (!ENTITY_TOKENS.has(alternative)) continue;
                        if (alternative === observedToken) continue;

                        addRelationship({
                            record,
                            tokenIndex,
                            alternative,
                            evidenceSet,
                            mode: 'entity-structural',
                            structuralSupport: support
                        });
                    }
                }
            }
        }

    }

    return [...relationships.values()]
        .map(item => ({
            id: item.id,
            type: item.type,
            tokenIndex: item.tokenIndex,
            contextBefore: item.contextBefore,
            contextAfter: item.contextAfter,
            observedTokens: [...item.observedTokens].sort(),
            alternatives: [...item.alternatives].sort(),
            sourceParameters: [...item.sourceParameters].sort(),
            replacementEvidenceByAlternative: Object.fromEntries(
                [...item.replacementEvidenceByAlternative.entries()]
                    .sort(([a], [b]) => a.localeCompare(b))
                    .map(([alternative, evidence]) => [
                        alternative,
                        [...evidence].sort()
                    ])
            ),
            replacementEvidence: [
                ...new Set(
                    [...item.replacementEvidenceByAlternative.values()]
                        .flatMap(evidence => [...evidence])
                )
            ].sort(),
            structuralSupport: [...item.structuralSupport.values()]
                .sort((a, b) => a.patternId.localeCompare(b.patternId)),
            replacementMode: item.replacementMode,
            reason: item.reason
        }))
        .sort((a, b) => a.id.localeCompare(b.id));
}

export function correlateParameters(parameterNames, options = {}) {
    const records = normalizeInput(parameterNames);
    const realNames = records.map(record => record.original);

    const detection = detectPatterns(realNames, {
        semanticFamilies: options.semanticFamilies || {}
    });

    return {
        version: 3,
        inputCount: parameterNames.length,
        analyzedCount: records.length,
        ignoredCount: parameterNames.length - records.length,
        realParameters: realNames,
        semanticPatterns: detection.semanticPatterns,
        structuralPatterns: detection.structuralPatterns,
        structuralRelationships: createStructuralRelationships(
            detection.structuralPatterns
        ),
        contextualRelationships: createContextualRelationships({
            records,
            semanticPatterns: detection.semanticPatterns,
            structuralPatterns: detection.structuralPatterns
        })
    };
}
