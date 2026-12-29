import type { ExtractedEntities, RagPipelineDomain, ResolvedLanguage } from '../../types/api.ts';

export interface QueryRewriteResult {
  rewritten_query: string;
  strategy: 'synonym_expansion' | 'cross_lingual_expansion' | 'entity_keyword_focus';
  added_terms: string[];
}

interface SynonymEntry {
  patterns: RegExp;
  expansions: string[];
  crossLingual?: boolean;
}

const DOMAIN_SYNONYM_LEXICON: Record<RagPipelineDomain, SynonymEntry[]> = {
  agriculture: [
    {
      patterns: /\b(paddy|rice|dhaanyam)\b|వరి|ధాన్యం/i,
      expansions: ['paddy', 'rice', 'kharif', 'angrau'],
      crossLingual: true,
    },
    {
      patterns: /\b(bph|brown planthopper|planthopper|hopper)\b|దోమపోటు|సుడిదోమ/i,
      expansions: ['brown planthopper', 'bph', 'ipm', 'drain water', 'alleyways'],
      crossLingual: true,
    },
    {
      patterns: /\b(stem borer|yellow stem borer)\b|కాండం తొలుచు/i,
      expansions: ['stem borer', 'ipm', 'pheromone trap', 'paddy'],
      crossLingual: true,
    },
    {
      patterns: /\b(blast|sheath blight|leaf spot|tikka)\b|అగ్గి తెగులు|మచ్చ తెగులు/i,
      expansions: ['disease', 'fungal', 'management', 'seed treatment'],
      crossLingual: true,
    },
    {
      patterns: /\b(fertilizer|fertiliser|npk|urea|dap|potash|mop|nutrient|manure)\b|ఎరువు|ఎరువులు|యూరియా|డిఎపి/i,
      expansions: ['fertilizer', 'basal', 'top dressing', 'nitrogen', 'phosphorus', 'potash', 'soil test'],
      crossLingual: true,
    },
    {
      patterns: /\b(cotton|kapas|bt cotton)\b|పత్తి/i,
      expansions: ['cotton', 'cicr', 'ipm', 'pink bollworm'],
      crossLingual: true,
    },
    {
      patterns: /\b(pink bollworm|bollworm|pbw|whitefly|aphid|thrips|jassid)\b|గులాబీ రంగు పురుగు|పచ్చ దోమ|తెల్ల దోమ/i,
      expansions: ['pink bollworm', 'sucking pest', 'ipm', 'etl', 'pheromone trap'],
      crossLingual: true,
    },
    {
      patterns: /\b(groundnut|peanut)\b|వేరుశనగ|శనగ/i,
      expansions: ['groundnut', 'icar', 'gypsum', 'tikka'],
      crossLingual: true,
    },
    {
      patterns: /\b(maize|corn)\b|మొక్కజొన్న/i,
      expansions: ['maize', 'iimr', 'fall armyworm', 'nitrogen'],
      crossLingual: true,
    },
    {
      patterns: /\b(fall armyworm|faw|armyworm)\b|కత్తెర పురుగు/i,
      expansions: ['fall armyworm', 'maize', 'ipm', 'whorl'],
      crossLingual: true,
    },
    {
      patterns: /\b(soil|ph|saline|alkaline|zinc|gypsum|micronutrient)\b|మట్టి|నేల/i,
      expansions: ['soil test', 'nutrient', 'management'],
      crossLingual: true,
    },
    {
      patterns: /\b(spray|pesticide|insecticide|fungicide|chemical|control|manage)\b|పురుగు మందు|నివారణ|పిచికారీ/i,
      expansions: ['ipm', 'etl', 'dosage', 'kvk'],
      crossLingual: true,
    },
    {
      patterns: /\b(seed|sowing|spacing|transplanting|nursery|variety)\b|విత్తన|నాట్లు|నారుమడి/i,
      expansions: ['seed rate', 'spacing', 'sowing', 'package of practices'],
      crossLingual: true,
    },
    {
      patterns: /\b(irrigation|water|drip|rainfed|kharif|rabi)\b|నీటిపారుదల|ఖరీఫ్|రబీ/i,
      expansions: ['irrigation', 'critical stage', 'water management'],
      crossLingual: true,
    },
  ],
  schemes: [
    {
      patterns: /\b(pm[-\s]?kisan|kisan samman|samman nidhi|6000|2000)\b|పిఎం\s*కిసాన్|పీఎం\s*కిసాన్/i,
      expansions: ['pm-kisan', 'installment', 'income support', 'landholding', 'exclusion'],
      crossLingual: true,
    },
    {
      patterns: /\b(pmfby|fasal bima|crop insurance|insurance|premium|claim)\b|పంట బీమా|బీమా|ప్రీమియం/i,
      expansions: ['pmfby', 'crop insurance', 'premium', 'kharif', 'rabi', 'cut-off'],
      crossLingual: true,
    },
    {
      patterns: /\b(aif|agri infra|infrastructure fund|warehouse|cold storage|cold chain|godown|grading|subvention|2 crore)\b|గోదాము|కోల్డ్ స్టోరేజ్/i,
      expansions: ['aif', 'agriculture infrastructure fund', 'interest subvention', 'post-harvest', 'cgtmse'],
      crossLingual: true,
    },
    {
      patterns: /\b(annadata|sukhibhava|rythu bharosa|ap scheme|andhra scheme|rsk|ccrc|webland)\b|అన్నదాత|సుఖీభవ|రైతు భరోసా|రైతు సేవా కేంద్రం/i,
      expansions: ['annadata sukhibhava', 'andhra pradesh', 'rsk', 'ccrc', 'e-crop', 'webland'],
      crossLingual: true,
    },
    {
      patterns: /\b(eligib|qualif|criteria|rule|exclud|exclusion|tax|document|apply|register|ekyc|e-kyc)\b|అర్హత|అనర్హత|దరఖాస్తు|పత్రాలు/i,
      expansions: ['eligibility', 'exclusion', 'documents', 'aadhaar', 'application'],
      crossLingual: true,
    },
    {
      patterns: /\b(subsidy|loan|credit|grant|assistance|benefit|amount|money|support|payout)\b|సబ్సిడీ|సహాయం|రుణం|డబ్బులు/i,
      expansions: ['benefits', 'subsidy', 'financial assistance', 'direct benefit'],
      crossLingual: true,
    },
  ],
  livestock: [
    {
      patterns: /\b(cow|cattle|heifer|calf|crossbred|murrah|buffalo|dairy|livestock|milch)\b|ఆవు|గేదె|పశువు|పశువులు|పాడి|దూడ/i,
      expansions: ['dairy', 'cattle', 'buffalo', 'nddb', 'dahd'],
      crossLingual: true,
    },
    {
      patterns: /\b(feed|fodder|ration|nutrition|diet|concentrate|silage|green fodder|dry fodder|mineral|calcium|salt|urea)\b|మేత|పచ్చి మేత|ఎండు మేత|దాణా|లవణ మిశ్రమం|పోషణ/i,
      expansions: ['balanced ration', 'green fodder', 'dry fodder', 'concentrate', 'mineral mixture', 'nutrition'],
      crossLingual: true,
    },
    {
      patterns: /\b(milk|yield|lactat|fat|snf)\b|పాలు|పాల ఉత్పత్తి/i,
      expansions: ['lactating', 'milk yield', 'ration', 'clean milk'],
      crossLingual: true,
    },
    {
      patterns: /\b(vaccin|shot|immuniz|schedule|booster|fmd|hs|bq|brucellosis|lsd|lumpy)\b|టీకా|టీకాలు|గాలికుంటు|గొంతువాపు|జబ్బవాపు/i,
      expansions: ['vaccination', 'fmd', 'hemorrhagic septicemia', 'black quarter', 'brucellosis', 'schedule'],
      crossLingual: true,
    },
    {
      patterns: /\b(deworm|worm|parasite|tick|lice|fly|albendazole|fenbendazole)\b|నట్టల|పురుగులు|పేలు/i,
      expansions: ['deworming', 'parasite', 'calf', 'schedule'],
      crossLingual: true,
    },
    {
      patterns: /\b(mastitis|udder|swollen|clot|blood in milk|teat|dipping)\b|పొదుగు|వాపు|గడ్డలు/i,
      expansions: ['mastitis', 'udder hygiene', 'teat dipping', 'veterinarian', 'cmt'],
      crossLingual: true,
    },
    {
      patterns: /\b(summer|heat|hot|shade|cooling|water|sprinkler|fan|stress|electrolyte)\b|వేసవి|ఎండ|నీడ|వేడి/i,
      expansions: ['summer care', 'heat stress', 'shade', 'cool water', 'ventilation'],
      crossLingual: true,
    },
  ],
};

const CONVERSATIONAL_FILLER_RE =
  /\b(please|kindly|can you|could you|tell me|what is|what are|how to|how do i|give me|explain|about|regarding|my|the|for|with|from|that|this|in|on|of|and|or|is|are|was|were|should|would|need|want|help|know)\b|దయచేసి|చెప్పండి|చెప్పు|ఏమిటి|ఎలా|ఎప్పుడు|ఎంత|గురించి|నాకు|నా|మరియు|లో|కు|కి/gi;

function extractCoreKeywords(text: string): string[] {
  const stripped = text
    .replace(CONVERSATIONAL_FILLER_RE, ' ')
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!stripped) return [];
  return Array.from(
    new Set(
      stripped
        .split(' ')
        .map((tok) => tok.trim().toLowerCase())
        .filter((tok) => tok.length >= 2),
    ),
  );
}

/**
 * Pure, deterministic query rewriter for the Slide 11 Context-Relevance Retry Loop.
 * Generates an expanded or entity-focused retrieval query strictly inside a single domain
 * when first-pass hybrid retrieval returns insufficient evidence.
 *
 * Returns null if no meaningful expansion can be produced (prevents wasted duplicate retries).
 */
export function rewriteQueryForRetry(params: {
  query: string;
  domain: RagPipelineDomain;
  entities?: ExtractedEntities;
  language?: ResolvedLanguage;
}): QueryRewriteResult | null {
  const { query, domain, entities = {}, language } = params;
  const trimmed = query.trim();
  if (!trimmed) return null;

  const lowerQuery = trimmed.toLowerCase();
  const existingTerms = new Set(extractCoreKeywords(lowerQuery));
  const addedTerms: string[] = [];
  let usedCrossLingual = false;

  const pushTerm = (term: string) => {
    const clean = term.trim().toLowerCase();
    if (!clean) return;
    if (lowerQuery.includes(clean)) return;
    if (existingTerms.has(clean)) return;
    if (addedTerms.includes(clean)) return;
    addedTerms.push(clean);
  };

  // 1. Add extracted entity hints not already literally present
  const entityBuckets: (string[] | undefined)[] = [
    entities.crop,
    entities.pest,
    entities.disease,
    entities.fertilizer,
    entities.soil_type,
    entities.season,
    entities.scheme_name,
    entities.location,
    entities.district,
    entities.animal_type,
    entities.symptoms,
  ];
  for (const bucket of entityBuckets) {
    if (!bucket) continue;
    for (const val of bucket) {
      pushTerm(val);
    }
  }

  // 2. Domain-specific bilingual synonym & concept expansion
  const lexicon = DOMAIN_SYNONYM_LEXICON[domain] ?? [];
  const hasTeluguScript = language === 'te' || /[\u0C00-\u0C7F]/.test(trimmed);

  for (const entry of lexicon) {
    if (entry.patterns.test(trimmed)) {
      if (entry.crossLingual && hasTeluguScript) {
        usedCrossLingual = true;
      }
      for (const term of entry.expansions) {
        pushTerm(term);
      }
    }
  }

  // Cap added terms so BM25 & embeddings stay focused instead of diluted
  const cappedAdded = addedTerms.slice(0, 8);
  const coreKeywords = extractCoreKeywords(trimmed);

  if (cappedAdded.length > 0) {
    const baseText = coreKeywords.length > 0 ? coreKeywords.join(' ') : trimmed;
    const rewritten = `${baseText} ${cappedAdded.join(' ')}`.trim();
    if (rewritten.toLowerCase() === lowerQuery) return null;
    return {
      rewritten_query: rewritten,
      strategy: usedCrossLingual ? 'cross_lingual_expansion' : 'synonym_expansion',
      added_terms: cappedAdded,
    };
  }

  // 3. Fallback retry: strip conversational filler words to focus sparse BM25 + dense matching
  if (coreKeywords.length >= 2) {
    const focused = coreKeywords.join(' ');
    if (focused.toLowerCase() !== lowerQuery && focused.length + 4 < lowerQuery.length) {
      return {
        rewritten_query: focused,
        strategy: 'entity_keyword_focus',
        added_terms: [],
      };
    }
  }

  return null;
}
