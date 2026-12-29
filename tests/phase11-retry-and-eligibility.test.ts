import test from 'node:test';
import assert from 'node:assert/strict';
import { INITIAL_VERIFIED_SCHEMES } from '../src/db/seedSchemes.ts';
import type { SchemeRuleContext } from '../src/server/eligibility/eligibilityEngine.ts';
import {
  buildMissingFieldPrompt,
  detectPendingEligibilityReply,
  evaluateConversationalEligibilityTurn,
  extractActiveEligibilityState,
  extractFieldAnswerFromReply,
  extractMultiFieldAttributesFromText,
} from '../src/server/eligibility/conversationalEligibility.ts';
import { rewriteQueryForRetry } from '../src/server/rag/queryRewriter.ts';
import {
  executeDomainRagPipelines,
  runDomainWithRelevanceRetry,
  type SingleDomainRunner,
} from '../src/server/rag/pipelines/orchestrator.ts';
import type { DomainPipelineResult } from '../src/server/rag/pipelines/agricultureRag.ts';
import type { RetrievedChunk } from '../src/types/api.ts';

function getSchemeContext(slug: string): SchemeRuleContext {
  const idx = INITIAL_VERIFIED_SCHEMES.findIndex((s) => s.slug === slug);
  assert.ok(idx >= 0, `Seed scheme ${slug} not found`);
  const item = INITIAL_VERIFIED_SCHEMES[idx];
  return {
    schemeId: idx + 1,
    schemeSlug: item.slug,
    schemeName: item.name,
    officialUrl: item.officialUrl,
    ruleVersion: item.ruleVersion,
    lastVerifiedDate: item.lastVerifiedDate,
    verificationStatus: item.verificationStatus,
    requiredFields: item.requiredFields,
    inclusionRules: item.inclusionRules,
    exclusionRules: item.exclusionRules,
  };
}

function makeChunk(overrides: Partial<RetrievedChunk> = {}): RetrievedChunk {
  return {
    chunk_id: 'c1',
    document_id: '1',
    title: 'ANGRAU Paddy Package',
    organization: 'ANGRAU',
    domain: 'agriculture',
    content: 'Brown planthopper IPM management with alleyways.',
    source_url: 'https://angrau.ac.in',
    last_verified_date: '2026-01-15',
    dense_score: 0.78,
    bm25_score: 5.2,
    fusion_score: 0.032,
    rerank_score: 0.82,
    ...overrides,
  };
}

test('queryRewriter expands English and Telugu queries with domain-scoped terms', () => {
  const enAgri = rewriteQueryForRetry({
    query: 'Please tell me how to control bph in my paddy',
    domain: 'agriculture',
    language: 'en',
  });
  assert.ok(enAgri !== null);
  assert.equal(enAgri.strategy, 'synonym_expansion');
  assert.ok(enAgri.added_terms.includes('brown planthopper') || enAgri.added_terms.includes('ipm'));

  const teLivestock = rewriteQueryForRetry({
    query: 'నా గేదెకు పొదుగు వాపు వచ్చింది',
    domain: 'livestock',
    language: 'te',
  });
  assert.ok(teLivestock !== null);
  assert.equal(teLivestock.strategy, 'cross_lingual_expansion');
  assert.ok(teLivestock.added_terms.includes('mastitis'));

  const teScheme = rewriteQueryForRetry({
    query: 'పంట బీమా ప్రీమియం వివరాలు చెప్పండి',
    domain: 'schemes',
    language: 'te',
  });
  assert.ok(teScheme !== null);
  assert.equal(teScheme.strategy, 'cross_lingual_expansion');
  assert.ok(teScheme.added_terms.includes('pmfby'));
});

test('queryRewriter returns null when no useful rewrite or filler stripping applies', () => {
  const noOp = rewriteQueryForRetry({
    query: 'xyzzy',
    domain: 'agriculture',
    language: 'en',
  });
  assert.equal(noOp, null);
});

test('runDomainWithRelevanceRetry recovers on second pass and preserves safety notes', async () => {
  const seenQueries: string[] = [];
  const fakeRunner: SingleDomainRunner = async (domain, query): Promise<DomainPipelineResult> => {
    seenQueries.push(query);
    if (seenQueries.length === 1) {
      return {
        domain,
        enriched_query: query,
        retrieved_chunks: [],
        insufficient_evidence: true,
        safety_notes: ['Verify ETL with KVK.'],
        latency_ms: 10,
      };
    }
    return {
      domain,
      enriched_query: query,
      retrieved_chunks: [makeChunk()],
      insufficient_evidence: false,
      safety_notes: ['Spray only above threshold.'],
      latency_ms: 12,
    };
  };

  const out = await runDomainWithRelevanceRetry({
    domain: 'agriculture',
    query: 'paddy bph control',
    entities: { crop: ['Paddy'], pest: ['Brown Planthopper'] },
    options: { enableRetry: true, maxRetries: 1 },
    language: 'en',
    runner: fakeRunner,
  });

  assert.equal(out.retried, true);
  assert.equal(out.attempts, 2);
  assert.equal(out.recovered, true);
  assert.equal(out.result.insufficient_evidence, false);
  assert.equal(out.rewriteInfos.length, 1);
  assert.deepEqual(out.result.safety_notes, [
    'Verify ETL with KVK.',
    'Spray only above threshold.',
  ]);
});

test('executeDomainRagPipelines skips retry when first pass is already sufficient', async () => {
  let calls = 0;
  const sufficientRunner: SingleDomainRunner = async (domain, query) => {
    calls += 1;
    return {
      domain,
      enriched_query: query,
      retrieved_chunks: [makeChunk({ domain })],
      insufficient_evidence: false,
      safety_notes: [],
      latency_ms: 5,
    };
  };

  const res = await executeDomainRagPipelines(
    ['agriculture'],
    'kharif paddy fertilizer',
    {},
    { enableRetry: true, maxRetries: 1 },
    'en',
    sufficientRunner,
  );

  assert.equal(calls, 1);
  assert.equal(res.retry_metadata.retried, false);
  assert.equal(res.retry_metadata.attempts, 1);
  assert.equal(res.insufficient_evidence, false);
});

test('executeDomainRagPipelines keeps strict domain isolation across retry loop', async () => {
  const invokedDomains: string[] = [];
  const mixedRunner: SingleDomainRunner = async (domain, query) => {
    invokedDomains.push(domain);
    return {
      domain,
      enriched_query: query,
      retrieved_chunks: [],
      insufficient_evidence: true,
      safety_notes: [],
      latency_ms: 4,
    };
  };

  const res = await executeDomainRagPipelines(
    ['schemes'],
    'pmfby crop insurance premium',
    {},
    { enableRetry: true, maxRetries: 1 },
    'en',
    mixedRunner,
  );

  assert.deepEqual(invokedDomains, ['schemes', 'schemes']);
  assert.deepEqual(res.retry_metadata.retried_domains, ['schemes']);
  assert.deepEqual(res.retry_metadata.recovered_domains, []);
  assert.equal(res.insufficient_evidence, true);
});

test('extractFieldAnswerFromReply handles EN/TE booleans, negation precedence, numbers, and select aliases', () => {
  const pmKisan = getSchemeContext('pm-kisan');
  const taxField = pmKisan.requiredFields.find((f) => f.key === 'is_income_tax_payer')!;
  assert.equal(extractFieldAnswerFromReply(taxField, 'No, I do not pay income tax'), false);
  assert.equal(extractFieldAnswerFromReply(taxField, 'అవును'), true);
  assert.equal(extractFieldAnswerFromReply(taxField, 'కాదు చెల్లించను'), false);
  assert.equal(extractFieldAnswerFromReply(taxField, 'maybe tomorrow'), undefined);

  const aif = getSchemeContext('aif');
  const loanField = aif.requiredFields.find((f) => f.key === 'loan_amount_crores')!;
  assert.equal(extractFieldAnswerFromReply(loanField, '1.5 crore'), 1.5);
  assert.equal(extractFieldAnswerFromReply(loanField, '50 lakhs'), 0.5);
  assert.equal(extractFieldAnswerFromReply(loanField, '2'), 2);

  const appField = aif.requiredFields.find((f) => f.key === 'applicant_type')!;
  assert.equal(extractFieldAnswerFromReply(appField, 'We are an FPO cooperative'), 'FPO / Cooperative / PACS');

  const pmfby = getSchemeContext('pmfby');
  const stateField = pmfby.requiredFields.find((f) => f.key === 'state')!;
  assert.equal(extractFieldAnswerFromReply(stateField, 'Guntur AP'), 'Andhra Pradesh');
  assert.equal(extractFieldAnswerFromReply(stateField, 'తెలంగాణ'), 'Telangana');
});

test('extractMultiFieldAttributesFromText fills multiple attributes from a single turn', () => {
  const pmKisan = getSchemeContext('pm-kisan');
  const extracted = extractMultiFieldAttributesFromText(
    pmKisan.requiredFields,
    'It is individual family land, not an institutional landholder, and no government employee in family',
  );
  assert.equal(extracted['is_institutional_landholder'], false);
  assert.equal(extracted['has_constitutional_or_govt_exclusion'], false);
});

test('Conversational multi-turn PM-KISAN eligibility collects fields across turns to Eligible', () => {
  const ctx = getSchemeContext('pm-kisan');

  // Turn 1: Initial query provides owns_cultivable_land=true via "3 acres"
  const t1 = evaluateConversationalEligibilityTurn({
    query: 'Am I eligible for PM-KISAN if I own 3 acres of land?',
    entities: { scheme_name: ['PM-KISAN'] },
    language: 'en',
    nlpIntent: 'scheme_eligibility',
    priorState: null,
    schemeContext: ctx,
    continuedSession: false,
  });
  assert.equal(t1.evaluated, true);
  assert.equal(t1.assessment?.outcome, 'Needs more information');
  assert.equal(t1.progress?.collected_count, 1);
  assert.equal(t1.progress?.total_count, 4);
  assert.equal(t1.prompt?.field_key, 'is_institutional_landholder');
  assert.ok(t1.state !== null);

  // Turn 2: Bare "No" reply continues the exact active field
  const restored = extractActiveEligibilityState([
    { role: 'assistant', nlpMetadata: { eligibility_state: t1.state } },
  ]);
  const cont2 = detectPendingEligibilityReply({
    query: 'No',
    language: 'en',
    priorState: restored,
    getSchemeContext: (slug) => (slug === 'pm-kisan' ? ctx : null),
  });
  assert.equal(cont2.isContinuation, true);
  assert.equal(cont2.schemeSlug, 'pm-kisan');

  const t2 = evaluateConversationalEligibilityTurn({
    query: 'No',
    entities: {},
    language: 'en',
    nlpIntent: 'out_of_domain',
    priorState: restored,
    schemeContext: ctx,
    continuedSession: cont2.isContinuation,
  });
  assert.equal(t2.assessment?.outcome, 'Needs more information');
  assert.equal(t2.progress?.collected_count, 2);
  assert.equal(t2.prompt?.field_key, 'is_income_tax_payer');

  // Turn 3: Telugu "కాదు"
  const t3 = evaluateConversationalEligibilityTurn({
    query: 'కాదు',
    entities: {},
    language: 'te',
    nlpIntent: 'out_of_domain',
    priorState: t2.state,
    schemeContext: ctx,
    continuedSession: true,
  });
  assert.equal(t3.assessment?.outcome, 'Needs more information');
  assert.equal(t3.progress?.collected_count, 3);
  assert.equal(t3.prompt?.field_key, 'has_constitutional_or_govt_exclusion');
  assert.match(t3.prompt?.question ?? '', /[\u0C00-\u0C7F]/);

  // Turn 4: Final answer resolves deterministically to Eligible
  const t4 = evaluateConversationalEligibilityTurn({
    query: 'No',
    entities: {},
    language: 'en',
    nlpIntent: 'out_of_domain',
    priorState: t3.state,
    schemeContext: ctx,
    continuedSession: true,
  });
  assert.equal(t4.assessment?.outcome, 'Eligible');
  assert.equal(t4.progress?.collected_count, 4);
  assert.equal(t4.prompt, null);
  assert.equal(t4.state?.last_asked_field_key, null);

  // Next unrelated message no longer hijacks into eligibility session
  const afterDone = extractActiveEligibilityState([
    { role: 'assistant', nlpMetadata: { eligibility_state: t4.state } },
  ]);
  assert.equal(afterDone, null);
});

test('Conversational eligibility preserves PII stripping and supports early exclusion', () => {
  const ctx = getSchemeContext('pm-kisan');
  const t1 = evaluateConversationalEligibilityTurn({
    query: 'PM-KISAN eligibility check',
    entities: { scheme_name: ['PM-KISAN'] },
    language: 'en',
    nlpIntent: 'scheme_eligibility',
    explicitSchemeSlug: 'pm-kisan',
    explicitProfile: {
      is_income_tax_payer: true,
      aadhaar_number: '1234-5678-9012',
      phone: '9999999999',
    },
    priorState: null,
    schemeContext: ctx,
    continuedSession: false,
  });
  assert.equal(t1.assessment?.outcome, 'Not eligible');
  assert.equal('aadhaar_number' in t1.sanitized_profile, false);
  assert.equal('phone' in t1.sanitized_profile, false);
  assert.equal(t1.prompt, null);
});

test('buildMissingFieldPrompt produces bilingual quick-reply options', () => {
  const aif = getSchemeContext('aif');
  const loanField = aif.requiredFields.find((f) => f.key === 'loan_amount_crores')!;
  const enPrompt = buildMissingFieldPrompt('aif', loanField, 'en');
  assert.ok(enPrompt.options.length >= 3);
  const tePrompt = buildMissingFieldPrompt('aif', loanField, 'te');
  assert.match(tePrompt.question, /[\u0C00-\u0C7F]/);
});
