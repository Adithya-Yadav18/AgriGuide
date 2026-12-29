import { and, eq } from 'drizzle-orm';
import { isDbConnectivityError } from '../../db/dbError.ts';
import { db } from '../../db/index.ts';
import { eligibilityAssessments, schemeEligibilityRules, schemes } from '../../db/schema.ts';
import { ensureSchemesSeeded, INITIAL_VERIFIED_SCHEMES } from '../../db/seedSchemes.ts';
import type { EligibilityAssessmentResult } from '../../types/api.ts';
import {
  evaluateSchemeEligibility,
  type EligibilityFieldDefinition,
  type ExclusionRuleDefinition,
  type InclusionRuleDefinition,
  type SchemeRuleContext,
} from './eligibilityEngine.ts';

export interface PersistedEligibilityCheckResult extends EligibilityAssessmentResult {
  assessment_id: number | null;
}

/**
 * Loads scheme rule context directly from the verified seed catalog (zero DB dependency).
 */
export function getSeedSchemeRuleContext(params: {
  schemeSlug?: string;
  schemeId?: number;
}): SchemeRuleContext | null {
  let idx = -1;
  if (params.schemeSlug) {
    idx = INITIAL_VERIFIED_SCHEMES.findIndex((s) => s.slug === params.schemeSlug);
  } else if (typeof params.schemeId === 'number' && params.schemeId >= 1) {
    idx = params.schemeId - 1;
  }
  if (idx < 0 || idx >= INITIAL_VERIFIED_SCHEMES.length) return null;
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

/**
 * Loads active versioned scheme rule context from PostgreSQL for multi-turn deterministic evaluation,
 * falling back cleanly to the local verified seed catalog if PostgreSQL is temporarily unreachable.
 */
export async function loadSchemeRuleContextFromDb(params: {
  schemeSlug?: string;
  schemeId?: number;
}): Promise<SchemeRuleContext | null> {
  try {
    await ensureSchemesSeeded();

    const schemeRows =
      typeof params.schemeId === 'number'
        ? await db.select().from(schemes).where(eq(schemes.id, params.schemeId)).limit(1)
        : params.schemeSlug
          ? await db.select().from(schemes).where(eq(schemes.slug, params.schemeSlug)).limit(1)
          : [];

    const scheme = schemeRows[0];
    if (!scheme) return null;

    const activeRules = await db
      .select()
      .from(schemeEligibilityRules)
      .where(
        and(
          eq(schemeEligibilityRules.schemeId, scheme.id),
          eq(schemeEligibilityRules.isActive, true),
        ),
      )
      .limit(1);

    const rule = activeRules[0];
    if (!rule) {
      throw new Error(`No active eligibility rule definition found for scheme "${scheme.slug}".`);
    }

    return {
      schemeId: scheme.id,
      schemeSlug: scheme.slug,
      schemeName: scheme.name,
      officialUrl: scheme.officialUrl,
      ruleVersion: rule.ruleVersion,
      lastVerifiedDate: rule.verifiedAt || scheme.lastVerifiedDate,
      verificationStatus: scheme.verificationStatus,
      requiredFields: (Array.isArray(rule.requiredFields)
        ? rule.requiredFields
        : []) as EligibilityFieldDefinition[],
      inclusionRules: (Array.isArray(rule.inclusionRules)
        ? rule.inclusionRules
        : []) as InclusionRuleDefinition[],
      exclusionRules: (Array.isArray(rule.exclusionRules)
        ? rule.exclusionRules
        : []) as ExclusionRuleDefinition[],
    };
  } catch (err) {
    if (!isDbConnectivityError(err)) throw err;
    console.warn('PostgreSQL unavailable for scheme rules; using local verified seed catalog.');
    return getSeedSchemeRuleContext(params);
  }
}

/**
 * Persists an anonymized deterministic eligibility audit trail record (zero PII).
 * Returns null without failing the advisory flow if PostgreSQL is temporarily unreachable.
 */
export async function persistEligibilityAuditInDb(params: {
  schemeId: number;
  userId?: number | null;
  sanitizedProfile: Record<string, string | number | boolean>;
  assessment: EligibilityAssessmentResult;
}): Promise<number | null> {
  try {
    const inserted = await db
      .insert(eligibilityAssessments)
      .values({
        schemeId: params.schemeId,
        userId: params.userId ?? null,
        submittedProfile: params.sanitizedProfile,
        outcome: params.assessment.outcome,
        matchedRules: params.assessment.matched_criteria,
        failedRules: params.assessment.failed_criteria,
        missingFields: params.assessment.missing_fields,
        explanation: params.assessment.explanation,
        ruleVersion: params.assessment.rule_version,
      })
      .returning({ id: eligibilityAssessments.id });
    return inserted[0]?.id ?? null;
  } catch (err) {
    if (!isDbConnectivityError(err)) throw err;
    console.warn('PostgreSQL unavailable; skipping eligibility audit persistence.');
    return null;
  }
}

/**
 * Loads active versioned eligibility rules for a scheme from PostgreSQL,
 * runs the deterministic rule evaluator, and persists an anonymized audit record
 * (zero sensitive PII stored) to `eligibility_assessments`.
 */
export async function checkSchemeEligibilityInDb(params: {
  schemeSlug?: string;
  schemeId?: number;
  profile: Record<string, unknown>;
  userId?: number | null;
  persistAudit?: boolean;
}): Promise<PersistedEligibilityCheckResult | null> {
  await ensureSchemesSeeded();

  const schemeRows =
    typeof params.schemeId === 'number'
      ? await db.select().from(schemes).where(eq(schemes.id, params.schemeId)).limit(1)
      : params.schemeSlug
        ? await db.select().from(schemes).where(eq(schemes.slug, params.schemeSlug)).limit(1)
        : [];

  const scheme = schemeRows[0];
  if (!scheme) return null;

  const activeRules = await db
    .select()
    .from(schemeEligibilityRules)
    .where(
      and(
        eq(schemeEligibilityRules.schemeId, scheme.id),
        eq(schemeEligibilityRules.isActive, true),
      ),
    )
    .limit(1);

  const rule = activeRules[0];
  if (!rule) {
    throw new Error(`No active eligibility rule definition found for scheme "${scheme.slug}".`);
  }

  const requiredFields = (Array.isArray(rule.requiredFields)
    ? rule.requiredFields
    : []) as EligibilityFieldDefinition[];
  const inclusionRules = (Array.isArray(rule.inclusionRules)
    ? rule.inclusionRules
    : []) as InclusionRuleDefinition[];
  const exclusionRules = (Array.isArray(rule.exclusionRules)
    ? rule.exclusionRules
    : []) as ExclusionRuleDefinition[];

  const evaluation = evaluateSchemeEligibility(
    {
      schemeId: scheme.id,
      schemeSlug: scheme.slug,
      schemeName: scheme.name,
      officialUrl: scheme.officialUrl,
      ruleVersion: rule.ruleVersion,
      lastVerifiedDate: rule.verifiedAt || scheme.lastVerifiedDate,
      verificationStatus: scheme.verificationStatus,
      requiredFields,
      inclusionRules,
      exclusionRules,
    },
    params.profile,
  );

  let assessmentId: number | null = null;
  if (params.persistAudit !== false) {
    const inserted = await db
      .insert(eligibilityAssessments)
      .values({
        schemeId: scheme.id,
        userId: params.userId ?? null,
        submittedProfile: evaluation.sanitizedProfile,
        outcome: evaluation.assessment.outcome,
        matchedRules: evaluation.assessment.matched_criteria,
        failedRules: evaluation.assessment.failed_criteria,
        missingFields: evaluation.assessment.missing_fields,
        explanation: evaluation.assessment.explanation,
        ruleVersion: evaluation.assessment.rule_version,
      })
      .returning({ id: eligibilityAssessments.id });
    assessmentId = inserted[0]?.id ?? null;
  }

  return {
    ...evaluation.assessment,
    assessment_id: assessmentId,
  };
}
