import test from 'node:test';
import assert from 'node:assert/strict';

import { correlateParameters } from '../../src/core/correlation/pattern-correlator.js';
import { expandPatterns } from '../../src/core/correlation/pattern-expander.js';

test('does not generate yahoo_home_redirect from UI suffix and standalone redirect', () => {
    const correlation = correlateParameters([
        'yahoo_home_ui',
        'redirect'
    ]);

    const result = expandPatterns(correlation);

    assert.ok(
        !result.candidates.some(
            item => item.name === 'yahoo_home_redirect'
        )
    );
});

test('generates semantic alternatives from the same family', () => {
    const correlation = correlateParameters([
        'accountId'
    ]);

    const result = expandPatterns(correlation);

    assert.ok(
        result.candidates.some(
            item => item.name === 'accountIdentifier'
        )
    );
});

test('preserves snake_case formatting', () => {
    const result = expandPatterns(
        correlateParameters(['account_id'])
    );

    assert.ok(
        result.candidates.some(
            item => item.name === 'account_identifier'
        )
    );
});

test('preserves kebab-case formatting', () => {
    const result = expandPatterns(
        correlateParameters(['account-id'])
    );

    assert.ok(
        result.candidates.some(
            item => item.name === 'account-identifier'
        )
    );
});

test('preserves uppercase formatting', () => {
    const result = expandPatterns(
        correlateParameters(['ACCOUNT_ID'])
    );

    assert.ok(
        result.candidates.some(
            item => item.name === 'ACCOUNT_IDENTIFIER'
        )
    );
});

test('preserves PascalCase formatting', () => {
    const result = expandPatterns(
        correlateParameters(['AccountId'])
    );

    assert.ok(
        result.candidates.some(
            item => item.name === 'AccountIdentifier'
        )
    );
});

test('does not return existing real parameters as candidates', () => {
    const correlation = correlateParameters([
        'accountId',
        'accountIdentifier'
    ]);

    const result = expandPatterns(correlation);

    assert.ok(
        !result.candidates.some(
            item => item.name.toLowerCase() === 'accountidentifier'
        )
    );
});

test('does not generate contextual candidates without relationships', () => {
    const result = expandPatterns(
        correlateParameters([
            'yahoo_home_ui',
            'yahoo_home_panel'
        ])
    );

    assert.equal(result.candidates.length, 0);
});

test('semantic candidates remain pending and separate from real parameters', () => {
    const correlation = correlateParameters(['accountId']);
    const result = expandPatterns(correlation);

    assert.ok(result.candidates.length > 0);
    assert.ok(
        result.candidates.every(
            item => item.status === 'pending'
        )
    );

    assert.deepEqual(correlation.realParameters, ['accountId']);

    assert.ok(
        !correlation.realParameters.includes('accountIdentifier')
    );
});

test('provides evidence and generation methods for every candidate', () => {
    const result = expandPatterns(
        correlateParameters([
            'yahoo_home_ui',
            'redirect'
        ])
    );

    for (const candidate of result.candidates) {
        assert.ok(candidate.evidence.length > 0);
        assert.ok(candidate.generationMethods.length > 0);
        assert.ok(candidate.confidence >= 0);
        assert.ok(candidate.confidence <= 1);
    }
});

test('respects the maximum candidate limit', () => {
    const result = expandPatterns(
        correlateParameters([
            'accountId',
            'accountName',
            'accountStatus'
        ]),
        { maxCandidates: 1 }
    );

    assert.ok(result.candidates.length <= 1);
    assert.ok(result.omittedCount >= 0);
});

test('respects minimum confidence', () => {
    const result = expandPatterns(
        correlateParameters([
            'yahoo_home_ui',
            'redirect'
        ]),
        { minConfidence: 0.9 }
    );

    assert.equal(result.candidates.length, 0);
});

test('rejects invalid correlation input', () => {
    assert.throws(
        () => expandPatterns(null),
        /valid correlation result/
    );
});

test('rejects invalid candidate limits', () => {
    const correlation = correlateParameters(['accountId']);

    assert.throws(
        () => expandPatterns(correlation, { maxCandidates: 0 }),
        /maxCandidates/
    );
});

test('rejects invalid confidence thresholds', () => {
    const correlation = correlateParameters(['accountId']);

    assert.throws(
        () => expandPatterns(correlation, { minConfidence: 2 }),
        /minConfidence/
    );
});


test('preserves uppercase kebab-case formatting', () => {
    const result = expandPatterns(
        correlateParameters(['ACCOUNT-ID'])
    );

    assert.ok(
        result.candidates.some(
            item => item.name === 'ACCOUNT-IDENTIFIER'
        )
    );
});


test('replaces a middle token using standalone real-parameter evidence', () => {
    const correlation = correlateParameters([
        'user_profile_id',
        'user_customer_id',
        'account'
    ]);

    const result = expandPatterns(correlation);

    const candidate = result.candidates.find(
        item => item.name === 'user_account_id'
    );

    assert.ok(candidate);
    assert.equal(candidate.status, 'pending');

    const evidence = candidate.evidence.find(
        item =>
            item.sourceParameter === 'user_profile_id' &&
            item.replacementEvidence?.includes('account')
    );

    assert.ok(evidence);
    assert.equal(evidence.replacedToken, 'profile');
    assert.equal(evidence.replacementToken, 'account');
    assert.equal(evidence.tokenIndex, 1);
});

test('preserves token context on both sides of a middle replacement', () => {
    const correlation = correlateParameters([
        'api_user_profile_id',
        'api_user_customer_id',
        'account'
    ]);

    const result = expandPatterns(correlation);

    const candidate = result.candidates.find(
        item => item.name === 'api_user_account_id'
    );

    assert.ok(candidate);

    assert.ok(
        candidate.evidence.some(
            item =>
                item.contextBefore?.join('_') === 'api_user' &&
                item.contextAfter?.join('_') === 'id'
        )
    );
});

test('replaces only the nearest interior token before a semantic terminal', () => {
    const result = expandPatterns(
        correlateParameters([
            'api_user_profile_id',
            'api_user_customer_id',
            'account'
        ])
    );

    const candidateNames = result.candidates.map(item => item.name);

    assert.ok(candidateNames.includes('api_user_account_id'));
    assert.ok(!candidateNames.includes('api_account_profile_id'));
});

test('increases contextual confidence with independent real source parameters', () => {
    const result = expandPatterns(
        correlateParameters([
            'user_profile_id',
            'user_customer_id',
            'account'
        ])
    );

    const candidate = result.candidates.find(
        item => item.name === 'user_account_id'
    );

    assert.ok(candidate);
    assert.equal(candidate.confidence, 0.5);

    const score = candidate.confidenceBreakdown.methodScores.find(
        item => item.method === 'contextual-substitution'
    );

    assert.equal(score.distinctSourceCount, 2);
    assert.equal(score.sourceSupport, 0.05);
    assert.equal(score.distinctReplacementCount, 1);
    assert.equal(score.replacementSupport, 0);

    assert.deepEqual(
        candidate.evidence.map(item => item.sourceParameter).sort(),
        ['user_customer_id', 'user_profile_id']
    );
});

test('does not increase confidence from duplicate real input parameters', () => {
    const result = expandPatterns(
        correlateParameters([
            'user_profile_id',
            'user_customer_id',
            'user_profile_id',
            'account'
        ])
    );

    const candidate = result.candidates.find(
        item => item.name === 'user_account_id'
    );

    assert.ok(candidate);
    assert.equal(candidate.confidence, 0.5);
    assert.equal(candidate.evidence.length, 2);

    const score = candidate.confidenceBreakdown.methodScores.find(
        item => item.method === 'contextual-substitution'
    );

    assert.equal(score.distinctSourceCount, 2);
});

test('retains evidence when contextual and semantic methods converge', () => {
    const result = expandPatterns(
        correlateParameters([
            'user_profile_id',
            'user_customer_id',
            'account',
            'user_account_identifier'
        ])
    );

    const candidate = result.candidates.find(
        item => item.name === 'user_account_id'
    );

    assert.ok(candidate);
    assert.deepEqual(
        candidate.generationMethods,
        ['contextual-substitution', 'semantic-substitution']
    );

    assert.ok(candidate.evidence.some(
        item => item.generationMethod === 'contextual-substitution'
    ));
    assert.ok(candidate.evidence.some(
        item => item.generationMethod === 'semantic-substitution'
    ));

    const scores = candidate.confidenceBreakdown.methodScores;

    assert.equal(scores.length, 2);
    assert.equal(
        candidate.confidenceBreakdown.selectedMethod,
        'semantic-substitution'
    );
    assert.equal(candidate.confidence, 0.55);
    assert.equal(
        candidate.confidence,
        Math.max(...scores.map(item => item.confidence))
    );
});

test('produces deterministic candidate scores, evidence, and ordering', () => {
    const correlation = correlateParameters([
        'user_profile_id',
        'user_customer_id',
        'account',
        'user_account_identifier'
    ]);

    const first = expandPatterns(correlation);
    const second = expandPatterns(correlation);

    assert.deepEqual(second, first);
});

test('preserves uppercase acronyms in PascalCase contextual candidates', () => {
    const result = expandPatterns(
        correlateParameters([
            'APIUserProfileID',
            'APIUserCustomerID',
            'account'
        ])
    );

    assert.ok(
        result.candidates.some(
            item => item.name === 'APIUserAccountID'
        )
    );
});

test('preserves uppercase acronyms in camelCase contextual candidates', () => {
    const result = expandPatterns(
        correlateParameters([
            'apiUserProfileID',
            'apiUserCustomerID',
            'account'
        ])
    );

    assert.ok(
        result.candidates.some(
            item => item.name === 'apiUserAccountID'
        )
    );
});


test('does not replace an entity token without structural support', () => {
    const result = expandPatterns(
        correlateParameters([
            'user_profile_id',
            'account'
        ])
    );

    assert.ok(
        !result.candidates.some(
            item => item.name === 'user_account_id'
        )
    );
});

test('does not replace generic UI suffixes with arbitrary standalone tokens', () => {
    const result = expandPatterns(
        correlateParameters([
            'fullScreen',
            'code',
            'delay',
            'rid',
            'searchkey'
        ])
    );

    const names = result.candidates.map(item => item.name);

    assert.ok(!names.includes('fullCode'));
    assert.ok(!names.includes('fullDelay'));
    assert.ok(!names.includes('fullRid'));
    assert.ok(!names.includes('fullSearchkey'));
});

test('does not compose UI names from unapproved standalone tokens', () => {
    const result = expandPatterns(
        correlateParameters([
            'yahoo_home_ui',
            'code',
            'delay'
        ])
    );

    const names = result.candidates.map(item => item.name);

    assert.ok(!names.includes('yahoo_home_code'));
    assert.ok(!names.includes('yahoo_home_delay'));
});
