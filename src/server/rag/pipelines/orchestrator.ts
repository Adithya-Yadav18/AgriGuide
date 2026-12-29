import type {
  ExtractedEntities,
  RagPipelineDomain,
  ResolvedLanguage,
  RetrievalRetryMetadata,
  RetrievedChunk,
} from '../../../types/api.ts';
import type { HybridRetrievalOptions } from '../hybridRetriever.ts';
import { rewriteQueryForRetry } from '../queryRewriter.ts';
import { runAgricultureRag, type DomainPipelineResult } from './agricultureRag.ts';
import { runSchemesRag } from './schemesRag.ts';
import { runLivestockRag, type LivestockPipelineResult } from './livestockRag.ts';

export interface MultiDomainRagResult {
  pipelines_invoked: RagPipelineDomain[];
  per_domain_results: Partial<Record<RagPipelineDomain, DomainPipelineResult>>;
  aggregated_chunks: RetrievedChunk[];
  insufficient_evidence: boolean;
  safety_notes: string[];
  veterinary_alert_required: boolean;
  retrieval_latency_ms: number;
  retry_metadata: RetrievalRetryMetadata;
}

export type SingleDomainRunner = (
  domain: RagPipelineDomain,
  query: string,
  entities: ExtractedEntities,
  options: HybridRetrievalOptions,
) => Promise<DomainPipelineResult>;

const defaultDomainRunner: SingleDomainRunner = (domain, query, entities, options) => {
  if (domain === 'agriculture') return runAgricultureRag(query, entities, options);
  if (domain === 'schemes') return runSchemesRag(query, entities, options);
  return runLivestockRag(query, entities, options);
};

function topRerankScore(result: DomainPipelineResult): number {
  return result.retrieved_chunks[0]?.rerank_score ?? 0;
}

function mergeSafetyNotes(primary: DomainPipelineResult, retry: DomainPipelineResult): string[] {
  return Array.from(new Set([...primary.safety_notes, ...retry.safety_notes]));
}

/**
 * Executes a single domain pipeline with a deterministic Context-Relevance Retry Loop (Slide 11).
 * When first-pass retrieval reports insufficient evidence, rewrites/expands the query inside
 * the same domain and retries up to `maxRetries` times before accepting fallback.
 */
export async function runDomainWithRelevanceRetry(params: {
  domain: RagPipelineDomain;
  query: string;
  entities: ExtractedEntities;
  options: HybridRetrievalOptions;
  language?: ResolvedLanguage;
  runner?: SingleDomainRunner;
}): Promise<{
  result: DomainPipelineResult;
  retried: boolean;
  attempts: number;
  recovered: boolean;
  rewriteInfos: RetrievalRetryMetadata['rewrites'];
}> {
  const { domain, query, entities, options, language, runner = defaultDomainRunner } = params;
  const enableRetry = options.enableRetry !== false;
  const maxRetries = enableRetry ? Math.max(0, Math.min(2, options.maxRetries ?? 1)) : 0;

  let currentResult = await runner(domain, query, entities, options);
  let attempts = 1;
  let retried = false;
  let recovered = false;
  const rewriteInfos: RetrievalRetryMetadata['rewrites'] = [];

  if (!currentResult.insufficient_evidence || maxRetries === 0) {
    return { result: currentResult, retried, attempts, recovered, rewriteInfos };
  }

  let lastQuery = query;
  for (let i = 0; i < maxRetries; i += 1) {
    const rewrite = rewriteQueryForRetry({
      query: lastQuery,
      domain,
      entities,
      language,
    });
    if (!rewrite) break;

    retried = true;
    attempts += 1;
    rewriteInfos.push({
      domain,
      strategy: rewrite.strategy,
      rewritten_query: rewrite.rewritten_query,
      added_terms: rewrite.added_terms,
    });

    const retryResult = await runner(domain, rewrite.rewritten_query, entities, options);
    const mergedSafety = mergeSafetyNotes(currentResult, retryResult);
    const retryVetAlert =
      domain === 'livestock' &&
      Boolean(
        (currentResult as LivestockPipelineResult).veterinary_alert_required ||
          (retryResult as LivestockPipelineResult).veterinary_alert_required,
      );

    const retryIsBetter =
      (currentResult.insufficient_evidence && !retryResult.insufficient_evidence) ||
      topRerankScore(retryResult) > topRerankScore(currentResult);

    if (retryIsBetter) {
      const updated = {
        ...retryResult,
        safety_notes: mergedSafety,
        latency_ms: currentResult.latency_ms + retryResult.latency_ms,
      };
      if (domain === 'livestock') {
        (updated as LivestockPipelineResult).veterinary_alert_required = retryVetAlert;
      }
      currentResult = updated;
    } else {
      currentResult = {
        ...currentResult,
        safety_notes: mergedSafety,
        latency_ms: currentResult.latency_ms + retryResult.latency_ms,
      };
    }

    if (!currentResult.insufficient_evidence) {
      recovered = true;
      break;
    }
    lastQuery = rewrite.rewritten_query;
  }

  return { result: currentResult, retried, attempts, recovered, rewriteInfos };
}

/**
 * Executes 1, 2, or all 3 logically isolated domain RAG pipelines in parallel
 * based on the independent NLP Query Router output, with Context-Relevance Retry
 * on insufficient evidence and zero cross-domain index mixing.
 */
export async function executeDomainRagPipelines(
  targetPipelines: RagPipelineDomain[],
  query: string,
  entities: ExtractedEntities = {},
  options: HybridRetrievalOptions = {},
  language?: ResolvedLanguage,
  runner?: SingleDomainRunner,
): Promise<MultiDomainRagResult> {
  const startedAt = performance.now();
  const uniquePipelines = Array.from(new Set(targetPipelines));

  const emptyRetry: RetrievalRetryMetadata = {
    retried: false,
    attempts: 0,
    retried_domains: [],
    recovered_domains: [],
    rewrites: [],
  };

  if (uniquePipelines.length === 0) {
    return {
      pipelines_invoked: [],
      per_domain_results: {},
      aggregated_chunks: [],
      insufficient_evidence: true,
      safety_notes: [],
      veterinary_alert_required: false,
      retrieval_latency_ms: 0,
      retry_metadata: emptyRetry,
    };
  }

  // Per-pipeline topK balances context budget cleanly for mixed-domain queries
  const perDomainTopK =
    options.topK ?? (uniquePipelines.length === 1 ? 5 : uniquePipelines.length === 2 ? 3 : 2);

  const runs = await Promise.all(
    uniquePipelines.map(async (domain) => {
      const domainOpts: HybridRetrievalOptions = { ...options, topK: perDomainTopK };
      const outcome = await runDomainWithRelevanceRetry({
        domain,
        query,
        entities,
        options: domainOpts,
        language,
        runner,
      });
      return { domain, ...outcome };
    }),
  );

  const perDomainResults: Partial<Record<RagPipelineDomain, DomainPipelineResult>> = {};
  const seenChunkIds = new Set<string>();
  const aggregatedChunks: RetrievedChunk[] = [];
  const safetyNotesSet = new Set<string>();
  let veterinaryAlertRequired = false;
  let anyPipelineSufficient = false;

  const retriedDomains: RagPipelineDomain[] = [];
  const recoveredDomains: RagPipelineDomain[] = [];
  const rewrites: RetrievalRetryMetadata['rewrites'] = [];
  let maxAttempts = 1;

  for (const { domain, result, retried, attempts, recovered, rewriteInfos } of runs) {
    perDomainResults[domain] = result;
    if (retried) retriedDomains.push(domain);
    if (recovered) recoveredDomains.push(domain);
    if (rewriteInfos.length > 0) rewrites.push(...rewriteInfos);
    if (attempts > maxAttempts) maxAttempts = attempts;

    if (!result.insufficient_evidence) {
      anyPipelineSufficient = true;
    }
    for (const note of result.safety_notes) {
      safetyNotesSet.add(note);
    }
    if (domain === 'livestock' && (result as LivestockPipelineResult).veterinary_alert_required) {
      veterinaryAlertRequired = true;
    }
    for (const chunk of result.retrieved_chunks) {
      if (!seenChunkIds.has(chunk.chunk_id)) {
        seenChunkIds.add(chunk.chunk_id);
        aggregatedChunks.push(chunk);
      }
    }
  }

  aggregatedChunks.sort((a, b) => (b.rerank_score ?? 0) - (a.rerank_score ?? 0));

  return {
    pipelines_invoked: uniquePipelines,
    per_domain_results: perDomainResults,
    aggregated_chunks: aggregatedChunks,
    insufficient_evidence: !anyPipelineSufficient || aggregatedChunks.length === 0,
    safety_notes: Array.from(safetyNotesSet),
    veterinary_alert_required: veterinaryAlertRequired,
    retrieval_latency_ms: Math.round(performance.now() - startedAt),
    retry_metadata: {
      retried: retriedDomains.length > 0,
      attempts: maxAttempts,
      retried_domains: retriedDomains,
      recovered_domains: recoveredDomains,
      rewrites,
    },
  };
}
