import crypto from 'node:crypto';
import { Router, type Response } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { isDbConnectivityError } from '../../db/dbError.ts';
import { db } from '../../db/index.ts';
import { conversations, messages, queryLogs } from '../../db/schema.ts';
import { optionalAuth, type AuthRequest } from '../../middleware/auth.ts';
import type {
  ChatResponsePayload,
  EligibilityAssessmentResult,
  EligibilityFollowUpPrompt,
  EligibilityProgress,
  RagPipelineDomain,
  RetrievalRetryMetadata,
  RetrievedChunk,
} from '../../types/api.ts';
import {
  detectPendingEligibilityReply,
  evaluateConversationalEligibilityTurn,
  extractActiveEligibilityState,
  type ConversationalEligibilityState,
} from '../eligibility/conversationalEligibility.ts';
import {
  inferSchemeAndProfileFromText,
  type SchemeRuleContext,
} from '../eligibility/eligibilityEngine.ts';
import {
  getSeedSchemeRuleContext,
  loadSchemeRuleContextFromDb,
  persistEligibilityAuditInDb,
} from '../eligibility/eligibilityService.ts';
import {
  buildInsufficientEvidenceFallback,
  buildOutOfDomainFallback,
  synthesizeGroundedAnswer,
  type ConversationTurnContext,
} from '../llm/groundedSynthesizer.ts';
import { analyzeQuery } from '../nlp/queryRouter.ts';
import { executeDomainRagPipelines } from '../rag/pipelines/orchestrator.ts';

export const chatRouter = Router();

// Ephemeral in-memory continuity cache used ONLY when PostgreSQL is temporarily unreachable
const fallbackSessionStore = new Map<
  string,
  { history: ConversationTurnContext[]; eligibilityState: ConversationalEligibilityState | null }
>();

const MAX_FALLBACK_SESSIONS = 200;

function saveFallbackSession(
  sessionToken: string,
  history: ConversationTurnContext[],
  eligibilityState: ConversationalEligibilityState | null,
) {
  if (fallbackSessionStore.size >= MAX_FALLBACK_SESSIONS) {
    const oldestKey = fallbackSessionStore.keys().next().value;
    if (oldestKey) fallbackSessionStore.delete(oldestKey);
  }
  fallbackSessionStore.set(sessionToken, {
    history: history.slice(-4),
    eligibilityState,
  });
}

export const chatRequestSchema = z.object({
  query: z.string().trim().min(1, 'Query text is required.').max(2000, 'Query exceeds 2000 characters.'),
  language: z.enum(['en', 'te', 'auto']).default('auto'),
  conversation_id: z.number().int().positive().optional(),
  session_token: z.string().trim().min(8).max(128).optional(),
  input_mode: z.enum(['text', 'voice']).default('text'),
  scheme_slug: z.string().trim().min(2).max(128).optional(),
  farmer_profile: z.record(z.string(), z.unknown()).optional(),
});

function buildConversationTitle(query: string): string {
  const cleaned = query.replace(/\s+/g, ' ').trim();
  return cleaned.length > 52 ? `${cleaned.slice(0, 52)}...` : cleaned;
}

chatRouter.post('/', optionalAuth, async (req: AuthRequest, res: Response) => {
  const totalStart = performance.now();
  const parsed = chatRequestSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({
      error: 'Invalid chat advisory request.',
      details: parsed.error.flatten().fieldErrors,
    });
    return;
  }

  const {
    query,
    language: languageHint,
    conversation_id: requestedConversationId,
    session_token: providedSessionToken,
    input_mode: inputMode,
    scheme_slug: explicitSchemeSlug,
    farmer_profile: explicitProfile,
  } = parsed.data;

  const sessionToken = providedSessionToken ?? `ag_${crypto.randomBytes(12).toString('hex')}`;

  // 1. Independent NLP Pipeline (zero Gemini dependency)
  const nlp = analyzeQuery(query, languageHint);
  const resolvedLanguage = nlp.detected_language;

  let dbAvailable = true;
  let conversationId: number | null = null;
  let recentHistory: ConversationTurnContext[] = [];
  let priorEligibilityState: ConversationalEligibilityState | null = null;
  let retrievalLatencyMs = 0;
  let llmLatencyMs = 0;

  try {
    // 2. Resolve or create persisted conversation in PostgreSQL (with graceful local fallback on DB outage)
    try {
      if (requestedConversationId) {
        const ownerCondition = req.dbUser
          ? and(eq(conversations.id, requestedConversationId), eq(conversations.userId, req.dbUser.id))
          : and(
              eq(conversations.id, requestedConversationId),
              eq(conversations.sessionToken, sessionToken),
            );
        const owned = await db.select().from(conversations).where(ownerCondition).limit(1);
        if (owned.length > 0) {
          conversationId = owned[0].id;
          const priorRows = await db
            .select({
              role: messages.role,
              content: messages.content,
              nlpMetadata: messages.nlpMetadata,
            })
            .from(messages)
            .where(eq(messages.conversationId, conversationId))
            .orderBy(desc(messages.createdAt))
            .limit(8);

          const chronological = priorRows.reverse();
          priorEligibilityState = extractActiveEligibilityState(chronological);

          recentHistory = chronological
            .slice(-4)
            .filter((r): r is ConversationTurnContext & { nlpMetadata: unknown } =>
              r.role === 'user' || r.role === 'assistant',
            )
            .map((r) => ({ role: r.role, content: r.content }));

          if (owned[0].title === 'New Advisory Session') {
            await db
              .update(conversations)
              .set({ title: buildConversationTitle(query), updatedAt: new Date() })
              .where(eq(conversations.id, conversationId));
          }
        }
      }

      if (!conversationId) {
        const created = await db
          .insert(conversations)
          .values({
            userId: req.dbUser?.id ?? null,
            sessionToken,
            title: buildConversationTitle(query),
            language: resolvedLanguage,
          })
          .returning({ id: conversations.id });
        conversationId = created[0].id;
      }
    } catch (dbErr) {
      if (!isDbConnectivityError(dbErr)) throw dbErr;
      dbAvailable = false;
      conversationId = null;
      console.warn('PostgreSQL unavailable for /api/chat; running in local verified corpus fallback mode.');
      const cached = fallbackSessionStore.get(sessionToken);
      if (cached) {
        recentHistory = cached.history;
        priorEligibilityState = cached.eligibilityState;
      }
    }

    // 2b. Check if this message continues an active multi-turn eligibility question
    //     (prevents short replies like "Yes", "No", "అవును", or "1.5 crore" from being rejected as out_of_domain)
    const schemeContextCache = new Map<string, SchemeRuleContext | null>();
    const loadSchemeCtx = async (slug: string): Promise<SchemeRuleContext | null> => {
      if (schemeContextCache.has(slug)) return schemeContextCache.get(slug) ?? null;
      const ctx = dbAvailable
        ? await loadSchemeRuleContextFromDb({ schemeSlug: slug })
        : getSeedSchemeRuleContext({ schemeSlug: slug });
      schemeContextCache.set(slug, ctx);
      return ctx;
    };

    if (explicitSchemeSlug) {
      await loadSchemeCtx(explicitSchemeSlug);
    }
    if (priorEligibilityState?.active_scheme_slug) {
      await loadSchemeCtx(priorEligibilityState.active_scheme_slug);
    }

    const continuationCheck = detectPendingEligibilityReply({
      query,
      language: resolvedLanguage,
      priorState: priorEligibilityState,
      explicitProfile,
      explicitSchemeSlug,
      getSchemeContext: (slug) => schemeContextCache.get(slug) ?? null,
    });

    const effectiveDomain =
      continuationCheck.isContinuation && nlp.domain === 'out_of_domain'
        ? 'schemes'
        : nlp.domain;
    const effectivePipelines: RagPipelineDomain[] = continuationCheck.isContinuation
      ? Array.from(new Set<RagPipelineDomain>([...nlp.target_pipelines, 'schemes']))
      : nlp.target_pipelines;

    const effectiveNlp =
      effectiveDomain !== nlp.domain ||
      effectivePipelines.length !== nlp.target_pipelines.length
        ? {
            ...nlp,
            domain: effectiveDomain,
            intent:
              continuationCheck.isContinuation && nlp.intent === 'out_of_domain'
                ? 'scheme_eligibility'
                : nlp.intent,
            target_pipelines: effectivePipelines,
          }
        : nlp;

    // Persist user message immediately when DB is available
    if (dbAvailable && conversationId) {
      try {
        await db.insert(messages).values({
          conversationId,
          role: 'user',
          content: query,
          language: resolvedLanguage,
          inputMode,
          detectedDomain: effectiveNlp.domain,
          nlpMetadata: effectiveNlp,
        });
      } catch (dbErr) {
        if (!isDbConnectivityError(dbErr)) throw dbErr;
        dbAvailable = false;
      }
    }

    // 3. Domain RAG Pipelines (with Context-Relevance Retry Loop) & Deterministic Scheme Eligibility Engine
    let pipelinesUsed: RagPipelineDomain[] = [];
    let retrievedSources: RetrievedChunk[] = [];
    let eligibilityResult: EligibilityAssessmentResult | null = null;
    let eligibilityPrompt: EligibilityFollowUpPrompt | null = null;
    let eligibilityProgress: EligibilityProgress | null = null;
    let nextEligibilityState: ConversationalEligibilityState | null = null;
    let retrievalRetry: RetrievalRetryMetadata | undefined;
    let insufficientEvidence = false;
    let answer = '';
    let followUpQuestions: string[] = [];

    if (effectiveNlp.domain === 'out_of_domain') {
      insufficientEvidence = true;
      const ood = buildOutOfDomainFallback(resolvedLanguage);
      answer = ood.answer;
      followUpQuestions = ood.follow_up_questions;
    } else {
      const inferred = inferSchemeAndProfileFromText(query, effectiveNlp.entities);
      const activeSchemeSlug =
        explicitSchemeSlug ??
        (continuationCheck.isContinuation && continuationCheck.schemeSlug
          ? continuationCheck.schemeSlug
          : inferred.schemeSlug);

      const ragQuery =
        continuationCheck.isContinuation && activeSchemeSlug
          ? `${activeSchemeSlug} eligibility rules guidelines ${query}`
          : query;

      const ragResult = await executeDomainRagPipelines(
        effectiveNlp.target_pipelines,
        ragQuery,
        effectiveNlp.entities,
        { enableRetry: true, maxRetries: 1 },
        resolvedLanguage,
      );
      pipelinesUsed = ragResult.pipelines_invoked;
      retrievedSources = ragResult.aggregated_chunks;
      retrievalLatencyMs = ragResult.retrieval_latency_ms;
      retrievalRetry = ragResult.retry_metadata;
      insufficientEvidence = ragResult.insufficient_evidence;

      // Deterministic multi-turn (recursive) Scheme Eligibility check
      if (pipelinesUsed.includes('schemes') && activeSchemeSlug) {
        const schemeContext = await loadSchemeCtx(activeSchemeSlug);

        const eligTurn = evaluateConversationalEligibilityTurn({
          query,
          entities: effectiveNlp.entities,
          language: resolvedLanguage,
          nlpIntent: effectiveNlp.intent,
          explicitSchemeSlug,
          explicitProfile,
          priorState: priorEligibilityState,
          schemeContext,
          continuedSession: continuationCheck.isContinuation,
        });

        if (eligTurn.evaluated && eligTurn.assessment && schemeContext) {
          eligibilityResult = eligTurn.assessment;
          eligibilityPrompt = eligTurn.prompt;
          eligibilityProgress = eligTurn.progress;
          nextEligibilityState = eligTurn.state;

          if (eligTurn.should_persist_audit && dbAvailable) {
            await persistEligibilityAuditInDb({
              schemeId: schemeContext.schemeId,
              userId: req.dbUser?.id ?? null,
              sanitizedProfile: eligTurn.sanitized_profile,
              assessment: eligTurn.assessment,
            });
          }
        }
      }

      // 4. Server-side Gemini Grounded Answer Synthesis
      if (insufficientEvidence && !eligibilityResult) {
        const fallback = buildInsufficientEvidenceFallback(
          resolvedLanguage,
          ragResult.safety_notes,
        );
        answer = fallback.answer;
        followUpQuestions = fallback.follow_up_questions;
      } else {
        const synthesis = await synthesizeGroundedAnswer({
          query,
          language: resolvedLanguage,
          domain: effectiveNlp.domain,
          chunks: retrievedSources,
          eligibilityResult,
          nextEligibilityPrompt: eligibilityPrompt,
          safetyNotes: ragResult.safety_notes,
          veterinaryAlertRequired: ragResult.veterinary_alert_required,
          recentHistory,
        });
        answer = synthesis.answer;
        followUpQuestions = synthesis.follow_up_questions;
        llmLatencyMs = synthesis.llm_latency_ms;
        if (eligibilityResult) {
          insufficientEvidence = false;
        }
      }
    }

    const totalLatencyMs = Math.round(performance.now() - totalStart);

    // 5. Persist Assistant Message & Query Telemetry (or save to ephemeral local session when DB is offline)
    const persistedNlpMetadata = {
      ...effectiveNlp,
      ...(retrievalRetry ? { retrieval_retry: retrievalRetry } : {}),
      ...(nextEligibilityState ? { eligibility_state: nextEligibilityState } : {}),
      ...(eligibilityPrompt ? { eligibility_prompt: eligibilityPrompt } : {}),
      ...(eligibilityProgress ? { eligibility_progress: eligibilityProgress } : {}),
    };

    let savedMessageId = 0;

    if (dbAvailable && conversationId) {
      try {
        const [savedAssistant] = await db
          .insert(messages)
          .values({
            conversationId,
            role: 'assistant',
            content: answer,
            language: resolvedLanguage,
            inputMode: 'text',
            detectedDomain: effectiveNlp.domain,
            nlpMetadata: persistedNlpMetadata,
            sources: retrievedSources,
            eligibilityResult,
            insufficientEvidence,
            latencyMs: totalLatencyMs,
          })
          .returning({ id: messages.id });

        savedMessageId = savedAssistant.id;

        await db
          .update(conversations)
          .set({ updatedAt: new Date(), language: resolvedLanguage })
          .where(eq(conversations.id, conversationId));

        await db.insert(queryLogs).values({
          conversationId,
          detectedLanguage: resolvedLanguage,
          detectedIntent: effectiveNlp.intent,
          detectedDomain: effectiveNlp.domain,
          confidenceScore: effectiveNlp.domain_confidence,
          pipelinesInvoked: pipelinesUsed,
          retrievalLatencyMs,
          llmLatencyMs,
          totalLatencyMs,
          insufficientEvidence,
          status: 'success',
        });
      } catch (dbErr) {
        if (!isDbConnectivityError(dbErr)) throw dbErr;
        dbAvailable = false;
      }
    }

    if (!dbAvailable) {
      saveFallbackSession(
        sessionToken,
        [
          ...recentHistory,
          { role: 'user', content: query },
          { role: 'assistant', content: answer },
        ],
        nextEligibilityState,
      );
    }

    const payload: ChatResponsePayload = {
      conversation_id: dbAvailable && conversationId ? conversationId : 0,
      message_id: savedMessageId,
      answer,
      language: resolvedLanguage,
      nlp_analysis: effectiveNlp,
      pipelines_used: pipelinesUsed,
      retrieved_sources: retrievedSources,
      eligibility_result: eligibilityResult,
      eligibility_prompt: eligibilityPrompt,
      eligibility_progress: eligibilityProgress,
      retrieval_retry: retrievalRetry,
      persistence_mode: dbAvailable ? 'postgres' : 'local_fallback',
      insufficient_evidence: insufficientEvidence,
      follow_up_questions: followUpQuestions,
      latency_ms: totalLatencyMs,
    };

    res.json(payload);
  } catch (error) {
    const totalLatencyMs = Math.round(performance.now() - totalStart);
    console.error('Chat orchestration failed:', error);

    if (dbAvailable) {
      try {
        await db.insert(queryLogs).values({
          conversationId,
          detectedLanguage: resolvedLanguage,
          detectedIntent: nlp.intent,
          detectedDomain: nlp.domain,
          confidenceScore: nlp.domain_confidence,
          pipelinesInvoked: nlp.target_pipelines,
          retrievalLatencyMs,
          llmLatencyMs,
          totalLatencyMs,
          insufficientEvidence: true,
          status: 'error',
          errorCode: error instanceof Error ? error.name.slice(0, 60) : 'CHAT_ERROR',
        });
      } catch {
        // ignore secondary telemetry failure
      }
    }

    const isDbError = isDbConnectivityError(error);
    const errText = error instanceof Error ? error.message : String(error);
    const isGeminiQuotaOrKeyError = /api_key|permission_denied|quota|429/i.test(errText);

    const status = isDbError ? 503 : 502;
    const message = isDbError
      ? 'Cannot connect to the AgriGuide PostgreSQL database right now (DNS or network error). Check your internet/DNS settings (e.g., 8.8.8.8 / 1.1.1.1) and try again.'
      : isGeminiQuotaOrKeyError
        ? 'The Gemini advisory model is temporarily unavailable due to API key or quota limits. Please try again shortly.'
        : 'Unable to complete the advisory request right now. Please try again.';
    res.status(status).json({ error: message });
  }
});
