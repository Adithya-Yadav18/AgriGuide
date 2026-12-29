import type {
  EligibilityAssessmentResult,
  EligibilityFollowUpPrompt,
  EligibilityOutcome,
  EligibilityProgress,
  EligibilityPromptOption,
  ExtractedEntities,
  ResolvedLanguage,
} from '../../types/api.ts';
import {
  evaluateSchemeEligibility,
  inferSchemeAndProfileFromText,
  sanitizeEligibilityProfile,
  type EligibilityFieldDefinition,
  type SchemeRuleContext,
} from './eligibilityEngine.ts';

export interface ConversationalEligibilityState {
  active_scheme_slug: string;
  collected_profile: Record<string, string | number | boolean>;
  last_asked_field_key: string | null;
  last_outcome: EligibilityOutcome;
  updated_at: string;
}

export interface ConversationalEligibilityTurnResult {
  evaluated: boolean;
  continued_session: boolean;
  assessment: EligibilityAssessmentResult | null;
  prompt: EligibilityFollowUpPrompt | null;
  progress: EligibilityProgress | null;
  state: ConversationalEligibilityState | null;
  should_persist_audit: boolean;
  sanitized_profile: Record<string, string | number | boolean>;
}

const TELUGU_FIELD_QUESTIONS: Record<string, string> = {
  owns_cultivable_land: 'మీ కుటుంబానికి భూ రికార్డులలో సాగు భూమి ఉందా?',
  is_institutional_landholder: 'ఆ భూమి వ్యక్తిగత కుటుంబానికి బదులుగా ఏదైనా సంస్థ పేరుపై ఉందా?',
  is_income_tax_payer: 'గత అసెస్‌మెంట్ సంవత్సరంలో మీ కుటుంబంలో ఎవరైనా ఆదాయపు పన్ను (Income Tax) చెల్లించారా?',
  has_constitutional_or_govt_exclusion:
    'మీ కుటుంబంలో ఎవరైనా రాజ్యాంగ పదవి, రెగ్యులర్ ప్రభుత్వ ఉద్యోగం (Group D/MTS మినహా), లేదా నెలకు ₹10,000+ పెన్షన్ పొందుతున్నారా?',
  state: 'మీ సాగు భూమి ఏ రాష్ట్రంలో ఉంది?',
  crop_notified_in_area: 'మీ జిల్లా మరియు సీజన్‌లో మీరు వేసిన పంట PMFBY కింద నోటిఫై చేయబడిందా?',
  has_insurable_interest: 'మీరు భూ యజమానా లేదా చట్టబద్ధమైన కౌలు / వాటాదారు రైతా?',
  enrolled_before_cutoff: 'మీరు సీజనల్ గడువు తేదీ (cut-off date) కంటే ముందే నమోదు చేసుకుంటున్నారా?',
  applicant_type: 'మీ దరఖాస్తుదారు వర్గం ఏమిటి?',
  project_is_post_harvest_or_community_asset:
    'ఈ ప్రాజెక్ట్ కోత అనంతర మౌలిక సదుపాయాలు (గోదాము, కోల్డ్ చైన్, గ్రేడింగ్) లేదా కమ్యూనిటీ వ్యవసాయ ఆస్తి కోసమా?',
  loan_amount_crores: 'మీరు కోరుతున్న రుణం మొత్తం ఎంత (₹ కోట్లలో)? (₹2 కోట్ల వరకు వడ్డీ రాయితీ లభిస్తుంది)',
  has_ap_land_or_ccrc: 'మీ వద్ద ఆంధ్రప్రదేశ్ Webland రికార్డులు లేదా చెల్లుబాటు అయ్యే CCRC కౌలు కార్డు ఉందా?',
};

const TELUGU_YES_NO_OPTIONS: EligibilityPromptOption[] = [
  { label: 'అవును (Yes)', value: true },
  { label: 'కాదు (No)', value: false },
];

const ENGLISH_YES_NO_OPTIONS: EligibilityPromptOption[] = [
  { label: 'Yes', value: true },
  { label: 'No', value: false },
];

const SELECT_OPTION_LABELS_TE: Record<string, string> = {
  'Andhra Pradesh': 'ఆంధ్రప్రదేశ్ (Andhra Pradesh)',
  Telangana: 'తెలంగాణ (Telangana)',
  Karnataka: 'కర్ణాటక (Karnataka)',
  'Tamil Nadu': 'తమిళనాడు (Tamil Nadu)',
  'Other Indian State': 'ఇతర రాష్ట్రం (Other)',
  'Individual Farmer': 'వ్యక్తిగత రైతు (Individual Farmer)',
  'FPO / Cooperative / PACS': 'FPO / సహకార సంఘం / PACS',
  'Agri-Entrepreneur / Startup': 'అగ్రి-ఎంట్రప్రెన్యూర్ / స్టార్టప్',
  'Non-Agricultural Commercial Entity': 'వ్యవసాయేతర వాణిజ్య సంస్థ',
};

const LOAN_AMOUNT_QUICK_OPTIONS: EligibilityPromptOption[] = [
  { label: '₹0.5 crore (50 lakhs)', value: 0.5 },
  { label: '₹1.5 crore', value: 1.5 },
  { label: '₹2 crore', value: 2 },
  { label: '₹3 crore', value: 3 },
];

const YES_PATTERNS =
  /^\s*(?:yes|yeah|yep|yup|true|correct|sure|affirmative|i do|i am|we do|we are|have|own)\b|\b(?:yes i do|yes i am|i own land|i have ccrc|i have webland|before cutoff|before cut-off|before deadline|post[- ]?harvest|cold storage|cold chain|warehouse|grading unit|notified crop)\b|(?:^|[\s,.;!?])(?:అవును|ఉంది|ఉన్నాయి|అవును ఉంది|సరే|గడువు లోపు|ముందే)(?=$|[\s,.;!?])/i;

const NO_PATTERNS =
  /^\s*(?:no|nope|nah|false|none|never|i don'?t|i do not|we don'?t|we do not|not)\b|\b(?:do not|don'?t|not a|not an|non[\s-]?tax|no tax|no land|landless|no exclusion|not notified|after cutoff|after cut-off|missed cutoff|missed deadline|no ccrc|no webland|individual family)\b|(?:^|[\s,.;!?])(?:కాదు|లేదు|లేవు|కాదు లేదు|చెల్లించను|కట్టను|లేరు|లేని|తర్వాత)(?=$|[\s,.;!?])/i;

/**
 * Generates a bilingual prompt + quick-reply chips for a missing eligibility field.
 */
export function buildMissingFieldPrompt(
  schemeSlug: string,
  field: EligibilityFieldDefinition,
  language: ResolvedLanguage,
): EligibilityFollowUpPrompt {
  const question =
    language === 'te'
      ? (TELUGU_FIELD_QUESTIONS[field.key] ?? `${field.label} (దయచేసి తెలియజేయండి)`)
      : field.label;

  let options: EligibilityPromptOption[] = [];
  if (field.type === 'boolean') {
    options = language === 'te' ? TELUGU_YES_NO_OPTIONS : ENGLISH_YES_NO_OPTIONS;
  } else if (field.type === 'select' && field.options?.length) {
    options = field.options.map((opt) => ({
      label: language === 'te' ? (SELECT_OPTION_LABELS_TE[opt] ?? opt) : opt,
      value: opt,
    }));
  } else if (field.key === 'loan_amount_crores') {
    options = LOAN_AMOUNT_QUICK_OPTIONS;
  }

  return {
    scheme_slug: schemeSlug,
    field_key: field.key,
    field_label: field.label,
    field_type: field.type,
    question,
    options,
    ...(field.helper ? { helper: field.helper } : {}),
  };
}

/**
 * Parses a natural-language user reply (English or Telugu) strictly for a target field.
 * Checks negation before positive substrings so "not a taxpayer" maps safely to false.
 */
export function extractFieldAnswerFromReply(
  field: EligibilityFieldDefinition,
  replyText: string,
): string | number | boolean | undefined {
  const text = replyText.trim();
  if (!text) return undefined;
  const lower = text.toLowerCase();

  if (field.type === 'boolean') {
    if (NO_PATTERNS.test(lower)) return false;
    if (YES_PATTERNS.test(lower)) return true;
    return undefined;
  }

  if (field.type === 'number') {
    const croreMatch = lower.match(/(\d+(?:\.\d+)?)\s*(?:(?:cr|crores?)\b|కోట్లు|కోట్ల|కోటి)/i);
    if (croreMatch) {
      const value = Number(croreMatch[1]);
      return Number.isFinite(value) && value >= 0 ? value : undefined;
    }

    const lakhMatch = lower.match(/(\d+(?:\.\d+)?)\s*(?:(?:lakh|lakhs|lac|lacs)\b|లక్షలు|లక్షల|లక్ష)/i);
    if (lakhMatch) {
      const value = Number(lakhMatch[1]) / 100;
      return Number.isFinite(value) && value >= 0 ? Number(value.toFixed(4)) : undefined;
    }

    // Bare number reply when user is answering a numeric prompt directly
    const bareMatch = lower.match(/^\s*[₹$]?\s*(\d+(?:\.\d+)?)\s*$/);
    if (bareMatch) {
      const value = Number(bareMatch[1]);
      return Number.isFinite(value) && value >= 0 ? value : undefined;
    }

    return undefined;
  }

  if (field.type === 'select' && field.options?.length) {
    // 1. Exact/substring match against canonical option values
    for (const opt of field.options) {
      if (lower.includes(opt.toLowerCase())) return opt;
    }

    // 2. Bilingual aliases for known select options
    if (field.key === 'state') {
      if (/\b(ap|andhra|guntur|krishna|prakasam|nellore|kurnool|anantapur|chittoor|godavari|vizag|visakhapatnam)\b|ఆంధ్రప్రదేశ్|ఆంధ్ర/i.test(lower)) {
        return field.options.find((o) => o === 'Andhra Pradesh');
      }
      if (/\b(ts|telangana|hyderabad|warangal|nizamabad|karimnagar)\b|తెలంగాణ/i.test(lower)) {
        return field.options.find((o) => o === 'Telangana');
      }
      if (/\b(karnataka|bengaluru|mysuru)\b|కర్ణాటక/i.test(lower)) {
        return field.options.find((o) => o === 'Karnataka');
      }
      if (/\b(tamil\s*nadu|\btn\b|chennai)\b|తమిళనాడు/i.test(lower)) {
        return field.options.find((o) => o === 'Tamil Nadu');
      }
      if (/\b(other|maharashtra|odisha|kerala|punjab|up|bihar)\b|ఇతర రాష్ట్రం/i.test(lower)) {
        return field.options.find((o) => o === 'Other Indian State');
      }
    }

    if (field.key === 'applicant_type') {
      if (/\b(fpo|cooperative|co-operative|pacs|shg|farmer producer)\b|సహకార/i.test(lower)) {
        return field.options.find((o) => o === 'FPO / Cooperative / PACS');
      }
      if (/\b(entrepreneur|startup|agri-?business|processor)\b|స్టార్టప్|ఎంట్రప్రెన్యూర్/i.test(lower)) {
        return field.options.find((o) => o === 'Agri-Entrepreneur / Startup');
      }
      if (/\b(non[- ]?agricultural|commercial entity|non[- ]?agri|real estate|retail shop)\b|వాణిజ్య సంస్థ/i.test(lower)) {
        return field.options.find((o) => o === 'Non-Agricultural Commercial Entity');
      }
      if (/\b(individual|farmer|myself|single farmer|వ్యక్తిగత|రైతు)\b/i.test(lower)) {
        return field.options.find((o) => o === 'Individual Farmer');
      }
    }
  }

  return undefined;
}

/**
 * Extracts multiple eligibility field attributes mentioned in a single rich user message.
 */
export function extractMultiFieldAttributesFromText(
  fields: EligibilityFieldDefinition[],
  text: string,
): Record<string, string | number | boolean> {
  const extracted: Record<string, string | number | boolean> = {};
  const lower = text.toLowerCase();
  const fieldKeys = new Set(fields.map((f) => f.key));

  if (fieldKeys.has('is_institutional_landholder')) {
    if (/not\s+(?:an?\s+)?institutional|individual\s+(?:family|farmer)\s+land|personal\s+land/i.test(lower)) {
      extracted['is_institutional_landholder'] = false;
    } else if (/institutional\s+land(?:holder)?|trust\s+land|company\s+owned\s+land|సంస్థ\s*పేరుపై/i.test(lower)) {
      extracted['is_institutional_landholder'] = true;
    }
  }

  if (fieldKeys.has('has_constitutional_or_govt_exclusion')) {
    if (
      /no\s+(?:govt|government|constitutional|pension)\s*(?:job|service|post|exclusion)?|not\s+(?:a\s+)?(?:govt|government)\s+(?:employee|officer)|no\s+one\s+(?:works|in\s+government)/i.test(
        lower,
      )
    ) {
      extracted['has_constitutional_or_govt_exclusion'] = false;
    } else if (
      /\b(govt|government)\s+(?:employee|officer|service)\b|constitutional\s+post|pension\s+(?:over|above|>=?)\s*(?:rs\.?|₹)?\s*10,?000/i.test(
        lower,
      )
    ) {
      extracted['has_constitutional_or_govt_exclusion'] = true;
    }
  }

  if (fieldKeys.has('crop_notified_in_area')) {
    if (/crop\s+is\s+not\s+notified|not\s+notified\s+crop|unnotified/i.test(lower)) {
      extracted['crop_notified_in_area'] = false;
    } else if (/notified\s+crop|crop\s+is\s+notified/i.test(lower)) {
      extracted['crop_notified_in_area'] = true;
    }
  }

  if (fieldKeys.has('has_insurable_interest')) {
    if (/no\s+insurable\s+interest|no\s+agreement|no\s+tenancy/i.test(lower)) {
      extracted['has_insurable_interest'] = false;
    } else if (/owner[- ]?cultivator|documented\s+tenant|sharecropper|insurable\s+interest|pattadar/i.test(lower)) {
      extracted['has_insurable_interest'] = true;
    }
  }

  if (fieldKeys.has('enrolled_before_cutoff')) {
    if (/after\s+(?:the\s+)?cut[- ]?off|missed\s+(?:the\s+)?cut[- ]?off|late\s+enrollment|deadline\s+passed/i.test(lower)) {
      extracted['enrolled_before_cutoff'] = false;
    } else if (/before\s+(?:the\s+)?cut[- ]?off|within\s+deadline|on\s+time/i.test(lower)) {
      extracted['enrolled_before_cutoff'] = true;
    }
  }

  if (fieldKeys.has('project_is_post_harvest_or_community_asset')) {
    if (/not\s+post[- ]?harvest|buying\s+a\s+car|personal\s+house|residential/i.test(lower)) {
      extracted['project_is_post_harvest_or_community_asset'] = false;
    } else if (/warehouse|cold\s+storage|cold\s+chain|godown|grading|sorting|processing\s+unit|post[- ]?harvest|community\s+asset/i.test(lower)) {
      extracted['project_is_post_harvest_or_community_asset'] = true;
    }
  }

  if (fieldKeys.has('has_ap_land_or_ccrc')) {
    if (/no\s+(?:ap\s+)?webland|no\s+ccrc|without\s+ccrc/i.test(lower)) {
      extracted['has_ap_land_or_ccrc'] = false;
    } else if (/\bwebland\b|\bccrc\b|crop\s+cultivator\s+rights/i.test(lower)) {
      extracted['has_ap_land_or_ccrc'] = true;
    }
  }

  // Extract select & numeric fields when unambiguous
  for (const field of fields) {
    if (field.type === 'select' || field.type === 'number') {
      const val = extractFieldAnswerFromReply(field, text);
      if (val !== undefined) {
        extracted[field.key] = val;
      }
    }
  }

  return extracted;
}

/**
 * Reconstructs the most recent active conversational eligibility state from prior assistant message metadata.
 */
export function extractActiveEligibilityState(
  priorMessages: { role: string; nlpMetadata?: unknown }[],
): ConversationalEligibilityState | null {
  for (let i = priorMessages.length - 1; i >= 0; i -= 1) {
    const msg = priorMessages[i];
    if (msg.role !== 'assistant' || !msg.nlpMetadata || typeof msg.nlpMetadata !== 'object') {
      continue;
    }
    const meta = msg.nlpMetadata as Record<string, unknown>;
    const rawState = meta['eligibility_state'];
    if (!rawState || typeof rawState !== 'object') {
      return null;
    }
    const state = rawState as Partial<ConversationalEligibilityState>;
    if (
      typeof state.active_scheme_slug === 'string' &&
      state.active_scheme_slug.length > 0 &&
      state.last_outcome === 'Needs more information' &&
      state.last_asked_field_key
    ) {
      const profile =
        state.collected_profile && typeof state.collected_profile === 'object'
          ? (state.collected_profile as Record<string, string | number | boolean>)
          : {};
      return {
        active_scheme_slug: state.active_scheme_slug,
        collected_profile: profile,
        last_asked_field_key: state.last_asked_field_key,
        last_outcome: state.last_outcome,
        updated_at: typeof state.updated_at === 'string' ? state.updated_at : new Date().toISOString(),
      };
    }
    return null;
  }
  return null;
}

/**
 * Pure helper to determine whether a message is likely answering the currently awaited eligibility field
 * (prevents bare replies like "Yes", "No", "అవును", or "1.5 crore" from being rejected as out_of_domain).
 */
export function detectPendingEligibilityReply(params: {
  query: string;
  language: ResolvedLanguage;
  priorState: ConversationalEligibilityState | null;
  explicitProfile?: Record<string, unknown>;
  explicitSchemeSlug?: string;
  getSchemeContext: (slug: string) => SchemeRuleContext | null;
}): { isContinuation: boolean; schemeSlug: string | null; extractedAnswer?: string | number | boolean } {
  const { query, priorState, explicitProfile, explicitSchemeSlug, getSchemeContext } = params;

  if (explicitSchemeSlug) {
    return { isContinuation: true, schemeSlug: explicitSchemeSlug };
  }

  if (!priorState || priorState.last_outcome !== 'Needs more information' || !priorState.last_asked_field_key) {
    return { isContinuation: false, schemeSlug: null };
  }

  if (explicitProfile && Object.keys(explicitProfile).length > 0) {
    return { isContinuation: true, schemeSlug: priorState.active_scheme_slug };
  }

  const ctx = getSchemeContext(priorState.active_scheme_slug);
  if (!ctx) return { isContinuation: false, schemeSlug: null };

  const targetField = ctx.requiredFields.find((f) => f.key === priorState.last_asked_field_key);
  if (!targetField) return { isContinuation: false, schemeSlug: null };

  const answer = extractFieldAnswerFromReply(targetField, query);
  if (answer !== undefined) {
    return {
      isContinuation: true,
      schemeSlug: priorState.active_scheme_slug,
      extractedAnswer: answer,
    };
  }

  return { isContinuation: false, schemeSlug: null };
}

/**
 * Runs one turn of deterministic multi-turn (recursive) scheme eligibility questioning.
 * Zero LLM dependency — keeps PII stripping and rule determinism intact.
 */
export function evaluateConversationalEligibilityTurn(params: {
  query: string;
  entities: ExtractedEntities;
  language: ResolvedLanguage;
  nlpIntent: string;
  explicitSchemeSlug?: string;
  explicitProfile?: Record<string, unknown>;
  priorState: ConversationalEligibilityState | null;
  schemeContext: SchemeRuleContext | null;
  continuedSession: boolean;
}): ConversationalEligibilityTurnResult {
  const {
    query,
    entities,
    language,
    nlpIntent,
    explicitSchemeSlug,
    explicitProfile,
    priorState,
    schemeContext,
    continuedSession,
  } = params;

  const empty: ConversationalEligibilityTurnResult = {
    evaluated: false,
    continued_session: false,
    assessment: null,
    prompt: null,
    progress: null,
    state: null,
    should_persist_audit: false,
    sanitized_profile: {},
  };

  if (!schemeContext) return empty;

  const inferred = inferSchemeAndProfileFromText(query, entities);
  const multiExtracted = extractMultiFieldAttributesFromText(schemeContext.requiredFields, query);

  const isSameSchemeContinuation =
    continuedSession &&
    priorState !== null &&
    priorState.active_scheme_slug === schemeContext.schemeSlug;

  const mergedRawProfile: Record<string, unknown> = {
    ...(isSameSchemeContinuation ? priorState.collected_profile : {}),
    ...inferred.partialProfile,
    ...multiExtracted,
  };

  // If continuing a pending question, parse the direct reply for the exact field we asked
  if (isSameSchemeContinuation && priorState.last_asked_field_key) {
    const askedField = schemeContext.requiredFields.find(
      (f) => f.key === priorState.last_asked_field_key,
    );
    if (askedField) {
      const replyVal = extractFieldAnswerFromReply(askedField, query);
      if (replyVal !== undefined) {
        mergedRawProfile[askedField.key] = replyVal;
      }
    }
  }

  // Explicit structured answers from UI quick-reply chips always take highest precedence
  if (explicitProfile && Object.keys(explicitProfile).length > 0) {
    Object.assign(mergedRawProfile, explicitProfile);
  }

  const shouldEvaluate =
    isSameSchemeContinuation ||
    Boolean(explicitSchemeSlug) ||
    nlpIntent === 'scheme_eligibility' ||
    Object.keys(mergedRawProfile).length > 0 ||
    /eligib|qualif|apply|అర్హత|అర్హుల/i.test(query);

  if (!shouldEvaluate) return empty;

  const sanitizedForCheck = sanitizeEligibilityProfile(mergedRawProfile, schemeContext.requiredFields);
  const evaluation = evaluateSchemeEligibility(schemeContext, sanitizedForCheck);
  const totalCount = schemeContext.requiredFields.length;
  const collectedCount = Object.keys(evaluation.sanitizedProfile).length;
  const nextFieldKey =
    evaluation.assessment.outcome === 'Needs more information'
      ? (evaluation.missingFieldKeys[0] ?? null)
      : null;

  const nextFieldDef = nextFieldKey
    ? schemeContext.requiredFields.find((f) => f.key === nextFieldKey)
    : undefined;

  const prompt = nextFieldDef
    ? buildMissingFieldPrompt(schemeContext.schemeSlug, nextFieldDef, language)
    : null;

  const progress: EligibilityProgress = {
    scheme_slug: schemeContext.schemeSlug,
    collected_count: collectedCount,
    total_count: totalCount,
    next_field_key: nextFieldKey,
  };

  const state: ConversationalEligibilityState = {
    active_scheme_slug: schemeContext.schemeSlug,
    collected_profile: evaluation.sanitizedProfile,
    last_asked_field_key: nextFieldKey,
    last_outcome: evaluation.assessment.outcome,
    updated_at: new Date().toISOString(),
  };

  const shouldPersistAudit =
    evaluation.assessment.outcome !== 'Needs more information' ||
    collectedCount > 0;

  return {
    evaluated: true,
    continued_session: isSameSchemeContinuation,
    assessment: evaluation.assessment,
    prompt,
    progress,
    state,
    should_persist_audit: shouldPersistAudit,
    sanitized_profile: evaluation.sanitizedProfile,
  };
}
