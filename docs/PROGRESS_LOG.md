# AgriGuide — Project Metadata & Ongoing Updates Log

> **Append-Only Log Policy:** This file tracks project metadata, environment readiness, gap status, and all ongoing implementation updates. **Every new update MUST be appended (concatenated) to the end of the `## Update History` section** with timestamp, scope, status, files touched, verification results, and next steps/blockers. Never overwrite or delete prior update entries.

---

## Project Metadata

| Field | Value |
| --- | --- |
| **Project Root** | `d:\PROJECTS\AgriGuide-Main-main` |
| **Primary Live Runtime** | Node.js `v24.24.0` + Express + TypeScript (`server.ts`, `tsx`) |
| **Secondary / Parity Runtime** | Python `3.13.0` + FastAPI (`backend/app/main.py`) — partial parity |
| **Frontend** | React 19 + TypeScript + Vite 8 + Tailwind CSS v4 (7 routes in `src/App.tsx`) |
| **Database** | PostgreSQL (Drizzle ORM `src/db/schema.ts`, 11 tables; SQLAlchemy parity in `backend/app/models/models.py`) |
| **Knowledge Base (Baseline)** | 11 Markdown guides (`data/knowledge_base/`: agriculture 4, schemes 4, livestock 3) |
| **Scheme Catalog (Baseline)** | 4 schemes (`pm-kisan`, `pmfby`, `aif`, `ap-annadata-sukhibhava`) in `src/db/seedSchemes.ts` |
| **Unit / Contract Tests** | 10 test suites (`tests/phase1-*.test.ts` through `tests/phase10-*.test.ts`) |
| **Last Baseline Eval** | `2026-12-11T08:58:31.159Z` (`evaluation/results/summary_report.json`) |
| **Git Repository** | Not initialized in workspace root |
| **Log Created** | `2026-12-25T17:03:01+05:30` |

### Baseline Evaluation Snapshot (`evaluation/results/summary_report.json`)

| Suite | Dataset Size | Key Metrics |
| --- | --- | --- |
| **NLP Pipeline** | 40 queries | Language `1.0`, Domain `1.0`, Macro-F1 `1.0`, Routing EM `1.0`, Intent `0.975`, Entity Micro-F1 `0.9943`, Avg latency `2.109 ms` |
| **RAG Retrieval** | 18 queries + 3 OOD | Hit@1 `1.0`, MRR `1.0`, Recall@3 `1.0`, NDCG@3 `1.0`, P@3 `0.4259`, Domain Isolation `1.0`, OOD Rejection `1.0`, P50/P95 `535 / 571 ms` |
| **Eligibility Engine** | 24 cases | Exact Match `1.0` (`24/24`), PII Sanitization `passed`, P50/P95 `0.01 / 0.2 ms` |
| **Voice (Vachana AI)** | EN + TE round-trip | FFmpeg MP3 & live Vachana verified (prior run), TTS mean `1570 ms`, STT mean `444 ms` |

### Environment Variable Readiness (Values Redacted)

| Variable Group | Status | Notes |
| --- | --- | --- |
| `SQL_HOST`, `SQL_DB_NAME`, `SQL_USER`, `SQL_PASSWORD`, `SQL_ADMIN_USER`, `SQL_ADMIN_PASSWORD` | `<SET>` | PostgreSQL credentials present in `.env` |
| `GEMINI_API_KEY`, `GEMINI_TEXT_MODEL`, `GEMINI_EMBEDDING_MODEL` | `<SET>` | Gemini synthesis & embeddings configured |
| `VACHANA_API_KEY_ID`, `VACHANA_STT_*`, `VACHANA_TTS_*`, `VACHANA_AUDIO_*` | `<SET>` | Vachana AI speech config present |
| `APP_URL`, `CORS_ALLOWED_ORIGINS` | `<SET>` | Local/app origin config present |
| `QDRANT_URL`, `QDRANT_API_KEY` | `<EMPTY>` | Optional; falls back to PostgreSQL JSONB cosine ranking |
| `VITE_FIREBASE_*` (6 keys), `FIREBASE_PROJECT_ID` | `<EMPTY>` | Needed for live Firebase Auth |
| `ADMIN_EMAILS` | `<EMPTY>` | Needed for admin allowlist enforcement |
| `VITE_API_BASE_URL` | `<EMPTY>` | Needed if frontend (Vercel) targets separate backend URL |
| `JWT_SECRET_KEY` (Python FastAPI) | `<NOT IN .env>` | Required by `backend/app/core/security.py` |
| Multi-LLM vendor keys (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, etc.) | `<NOT IN .env>` | Only needed for cross-vendor LLM benchmarking |

### Local Tooling & Python Package Readiness

| Tool / Package | Status |
| --- | --- |
| `node` (`v24.24.0`), `npm`, `git` | Available |
| `python` (`3.13.0`), `py` | Available |
| `ffmpeg`, `tesseract`, `pdftoppm`, `docker`, `gcloud`, `vercel` | **NOT FOUND** on local PATH |
| Python: `uvicorn`, `pydantic` | Installed |
| Python: `fastapi`, `sqlalchemy`, `qdrant_client`, `google.genai`, `rank_bm25`, `sentence_transformers`, `transformers`, `pypdf`, `jose`, `pytest` | **MISSING** in global Python |

---

## Feature Gap & Readiness Matrix

| # | Feature / Gap | Bucket | What Can Be Done Now | Direct Sources / Keys / Tools Required for Full Completion |
| --- | --- | --- | --- | --- |
| 1 | **Context-relevance retry / query rewriting loop** (Slide 11) | Complete Now | Implement deterministic EN/TE synonym & cross-lingual query rewriting + second-pass retrieval retry in `src/server/rag/pipelines/orchestrator.ts` & `hybridRetriever.ts`, plus unit tests & retry telemetry. Optional LLM rewrite can reuse existing `GEMINI_API_KEY`. | None required for deterministic loop (uses existing `GEMINI_API_KEY` if LLM rewrite enabled). |
| 2 | **Recursive / conversational eligibility questioning** (Slide 11) | Complete Now | Track active scheme & collected fields across conversation turns in `chatRouter.ts` + DB metadata, prompt for next missing field in EN/TE, auto-re-evaluate on reply, and render quick-answer prompt chips in `src/pages/AssistantPage.tsx` (retaining PII stripping). | None required. |
| 3 | **Automated evaluation depth (faithfulness, citation attribution, expanded datasets)** (Slides 5 & 9) | Complete Now (partial for multi-LLM / human) | Expand NLP/RAG/eligibility datasets, add programmatic `[S1]` citation-validity & claim-grounding evaluator, optional Gemini LLM-as-judge grading (existing `GEMINI_API_KEY`), multi-model Gemini tier comparison, and generate a structured trust-indicator study kit (questionnaire + rubric template). | Extra vendor API keys for cross-provider LLM comparison; real farmers/agronomists for human trust-indicator study (Di Scala & de Boer [4]). |
| 4 | **Python FastAPI backend endpoint parity** (Slide 13) | Complete Code Now (env needed to run) | Implement `/api/chat`, `/api/voice/transcribe`, `/api/voice/synthesize`, document upload/ingestion/delete, `/api/retrieval/test`, and real Gemini/Qdrant integration in `backend/app/api/routes.py` reusing existing helper modules. | Python venv + `pip install` of `requirements.txt` (internet), `ffmpeg` for audio transcoding, `JWT_SECRET_KEY` (or Firebase token verifier), plus `QDRANT_URL` if testing live Qdrant. |
| 5 | **OCR ingestion for scanned PDFs** (Slide 14) | Complete Code Now (choice of backend) | Wire pluggable OCR adapter in `src/server/rag/documentExtractor.ts` when `unpdf` returns empty text. Option A: Gemini PDF/multimodal OCR (uses existing `GEMINI_API_KEY`, zero local binaries). Option B: Tesseract OCR adapter. | Option A: none (verify live `GEMINI_API_KEY` quota/cost). Option B: install `tesseract` + Telugu (`tel`) pack + `pdftoppm`. |
| 6 | **Expand curated knowledge base & scheme catalog** (Slide 14) | Needs Direct Sources | Draft expanded ingestion pipeline / schemas / templates and add verified public-guideline entries if approved. | Official ICAR, ANGRAU, CICR, IIMR, NDDB, DAHD, and **Telugu-language** PDFs/pamphlets; verified Central/AP Government Orders (GOs) for new schemes and resolving `requires_verification` flags. |
| 7 | **NLP / Embeddings stack alignment (HF / Sentence Transformers / Qdrant)** (Slide 13) | Needs Infra / Packages | Keep dual-provider abstraction; wire Qdrant/e5 parity config in FastAPI backend. | `QDRANT_URL` + `QDRANT_API_KEY` for managed vector DB; Python ML deps (`sentence-transformers`, `transformers`, PyTorch) + ~0.5–1.2 GB model weights download + corpus re-embedding for 768-dim parity. |
| 8 | **Production deployment (Cloud Run / Vercel / SSL / Monitoring)** (Slide 13–15) | Needs Cloud Infra & Keys | Prepare/validate deployment configs (`vercel.json`, `backend/Dockerfile`, `.env.example`, health/readiness checks). | `docker`, `gcloud`, `vercel` CLIs, cloud project & billing, managed secrets, SSL domain, `VITE_API_BASE_URL`, `VITE_FIREBASE_*`, `FIREBASE_PROJECT_ID`, `ADMIN_EMAILS`, `QDRANT_URL`, `QDRANT_API_KEY`. |
| 9 | **Human / Expert trust-indicator user study** (Slide 5 [4]) | Needs Humans | Create survey instrument, scoring rubric, and analysis script. | Real participating farmers / KVK agronomists / veterinarians and informed consent responses. |

---

## Update History

### Update #001 — `2026-12-25T17:03:01+05:30` | Baseline Audit & Gap Readiness Matrix
- **Type:** Audit / Planning (no application source code modified)
- **Author:** AI Assistant
- **Scope:** Verified workspace structure, `.env` key presence (values redacted), local CLI/runtime availability, Python package status, `backend/app/api/routes.py`, `src/server/rag/documentExtractor.ts`, `src/server/rag/hybridRetriever.ts`, `src/server/rag/pipelines/orchestrator.ts`, `src/server/routes/chatRouter.ts`, `src/server/rag/vectorStore.ts`, `src/server/llm/groundedSynthesizer.ts`, `src/server/voice/audioUtils.ts`, `src/server/eligibility/eligibilityEngine.ts`, `src/server/routes/schemesRouter.ts`, `src/db/seedSchemes.ts`, `evaluation/results/summary_report.json`, and `vercel.json`.
- **Key Findings:**
  1. Core live Node/Express environment already has `SQL_*`, `GEMINI_API_KEY`, and `VACHANA_API_KEY_ID` set (live network reachability not yet probed in this session).
  2. Missing environment configuration: `QDRANT_URL`/`QDRANT_API_KEY`, all Firebase keys (`VITE_FIREBASE_*`, `FIREBASE_PROJECT_ID`), `ADMIN_EMAILS`, `VITE_API_BASE_URL`, and Python `JWT_SECRET_KEY`.
  3. Local tools missing from PATH: `ffmpeg`, `tesseract`, `pdftoppm`, `docker`, `gcloud`, `vercel`.
  4. Python `3.13.0` only has `uvicorn` and `pydantic` installed globally; `fastapi`, `sqlalchemy`, `qdrant_client`, `google.genai`, `sentence_transformers`, `transformers`, `pypdf`, `rank_bm25`, `jose`, and `pytest` are missing.
  5. Workspace is not currently a git repository.
  6. Note discrepancy to verify later: `src/db/seedSchemes.ts` / `docs/evaluation_results.md` vs. FastAPI `backend/app/config/settings.py` default `chunk_size_tokens=450, overlap=80` (vs `320/60` default in `hybrid_engine.py`).
- **Artifacts Created:**
  - `docs/PROGRESS_LOG.md` (this append-only metadata and updates tracker)
- **Recommended Execution Order (Next Updates):**
  1. Context-relevance retry / query rewriting loop (`orchestrator.ts` + `hybridRetriever.ts` + tests).
  2. Recursive / conversational eligibility questioning (`chatRouter.ts` + `AssistantPage.tsx` + tests).
  3. Pluggable scanned-PDF OCR via existing `GEMINI_API_KEY` (`documentExtractor.ts`).
  4. Expanded automated evals + citation attribution & faithfulness evaluator + trust-study kit (`evaluation/`).
  5. Python FastAPI endpoint parity (`backend/app/api/routes.py`) + `.env.example`.
  6. External-dependency items once keys/sources/CLIs are provided (Qdrant, Firebase, official ICAR/Telugu PDFs & GOs, Cloud Run/Vercel deployment, human study).
- **Open Blockers / User Decisions Needed:**
  - Confirm which items to implement first.
  - Provide missing keys/sources when ready for Qdrant, Firebase Auth/Admin, external LLM benchmarking, real ICAR/Telugu PDFs & scheme GOs, and production deployment.

---

### Update #002 — `2026-12-25T17:13:26+05:30` | Items #1 & #2 Implemented: Query-Rewriting Retry Loop & Recursive Conversational Eligibility
- **Type:** Feature Implementation + Tests + UI Update
- **Author:** AI Assistant
- **Status:** Completed (unit-tested, typechecked, Vite production build green)
- **Scope:**
  1. **Context-relevance retry / query rewriting loop (Slide 11)**
     - Added `src/server/rag/queryRewriter.ts` with pure, deterministic EN/TE synonym and cross-lingual expansion dictionaries isolated by domain (`agriculture`, `schemes`, `livestock`), entity hint injection, conversational filler stripping fallback, and no-op suppression (`null` return).
     - Added `enableRetry?: boolean` and `maxRetries?: number` to `HybridRetrievalOptions` in `src/server/rag/hybridRetriever.ts`.
     - Upgraded `src/server/rag/pipelines/orchestrator.ts` with `runDomainWithRelevanceRetry(...)` (strict single-domain isolation across retries, up to 1 default retry capped at 2, keeps retry only when sufficient or strictly higher top `rerank_score`, merges safety notes & veterinary alerts, emits `retry_metadata` with `retried`, `attempts`, `retried_domains`, `recovered_domains`, and `rewrites`).
     - Fixed multi-retry telemetry tracking so `rewriteInfos` accumulates all rewrites instead of only the last one.
  2. **Recursive / conversational eligibility questioning (Slide 11)**
     - Added `src/server/eligibility/conversationalEligibility.ts` (zero LLM, zero DB, deterministic):
       - Reconstructs active pending scheme state from `messages.nlpMetadata.eligibility_state` (no DB schema migration required).
       - `detectPendingEligibilityReply(...)` prevents short follow-up replies (`Yes`, `No`, `అవును`, `కాదు`, `1.5 crore`, `Andhra Pradesh`) from being rejected as `out_of_domain` while a question is pending.
       - `extractFieldAnswerFromReply(...)` & `extractMultiFieldAttributesFromText(...)` parse EN/TE booleans (negation-first), numbers (including crore/lakh & Telugu units), and select option aliases, plus multi-attribute single-turn extraction.
       - Fixed JS `\b` ASCII word-boundary bug for Telugu script phrases (`అవును`, `కాదు`, `కోట్ల`, `లక్షలు`).
       - `buildMissingFieldPrompt(...)` generates bilingual EN/TE follow-up questions and quick-reply chip options.
       - `evaluateConversationalEligibilityTurn(...)` accumulates fields across turns, enforces PII stripping via `sanitizeEligibilityProfile`, determines next missing field, and clears active questioning once outcome reaches `Eligible` or `Not eligible`.
     - Added `loadSchemeRuleContextFromDb(...)` and `persistEligibilityAuditInDb(...)` to `src/server/eligibility/eligibilityService.ts`.
     - Updated `src/server/llm/groundedSynthesizer.ts` with optional `nextEligibilityPrompt` (`<NEXT_ELIGIBILITY_QUESTION>` prompt block).
     - Updated `src/server/routes/chatRouter.ts` to accept optional `scheme_slug`, load up to 8 recent messages (preserving last-4-turn LLM context window), wire both the retry loop and recursive eligibility turn, persist `retrieval_retry`, `eligibility_state`, `eligibility_prompt`, and `eligibility_progress` inside assistant `messages.nlpMetadata`, and return them in `ChatResponsePayload`.
     - Updated `src/types/api.ts`, `src/services/apiClient.ts`, and `src/pages/AssistantPage.tsx` (optional retry badge `Query refined (N passes, recovered)`, progress counter `X/Y answered`, inline next-question display, and clickable quick-reply chips sending structured `scheme_slug` + `farmer_profile`).
- **Files Created:**
  - `src/server/rag/queryRewriter.ts`
  - `src/server/eligibility/conversationalEligibility.ts`
  - `tests/phase11-retry-and-eligibility.test.ts`
- **Files Modified:**
  - `src/types/api.ts`
  - `src/server/rag/hybridRetriever.ts`
  - `src/server/rag/pipelines/orchestrator.ts`
  - `src/server/eligibility/eligibilityService.ts`
  - `src/server/llm/groundedSynthesizer.ts`
  - `src/server/routes/chatRouter.ts`
  - `src/services/apiClient.ts`
  - `src/pages/AssistantPage.tsx`
- **Verification Results:**
  - `npm.cmd run lint` (`tsc --noEmit`): **PASS** (0 errors)
  - Full test suite initial run (`npm.cmd test`): **62 passed / 4 failed** out of 66 — caught 2 Telugu `\b` regex boundary bugs in `phase11` (fixed immediately) and 2 pre-existing environment failures in `tests/phase9-voice.test.ts` (`spawn ffmpeg ENOENT`, since `ffmpeg` is not installed locally).
  - Re-run `npx.cmd tsx --test tests/phase11-retry-and-eligibility.test.ts`: **10/10 PASS** (all retry & recursive eligibility tests green; combined non-ffmpeg tests: **64/64 PASS**).
  - `npm.cmd run build` (`vite build`): **PASS** (`dist/assets/index-DKB7rJy0.js`, 14.66s). Pre-existing non-blocking Vite warning: `vite.config.ts` uses `__dirname`.
- **Known Limitations / Notes:**
  - Live end-to-end DB + Gemini chat round-trip was not executed in this step (unit/contract verified locally).
  - `tests/phase9-voice.test.ts` FFmpeg transcoding tests require `ffmpeg` on local PATH.
  - Note: Gap Matrix items #1 and #2 in this file are now **Implemented (Node/Express)**; live DB/Gemini smoke test can be run whenever DB is reachable.
- **Recommended Next Steps:**
  1. Item #3: Pluggable scanned-PDF OCR adapter in `src/server/rag/documentExtractor.ts` (Gemini PDF/multimodal OCR using existing `GEMINI_API_KEY`).
  2. Item #4: Expanded evaluation datasets + automated citation-attribution / faithfulness evaluator + human trust-study kit (`evaluation/`).
  3. Item #5: Python FastAPI endpoint parity (`backend/app/api/routes.py`) + root `.env.example` + chunk-size default alignment.

---

### Update #003 — `2026-12-25T17:19:00+05:30` | Voice Input (STT) Root-Cause Fix: Client-Side WAV Encoding & WebM Guard
- **Type:** Bug Fix + Tests + Live Verification
- **Author:** AI Assistant
- **Status:** Completed & live-verified via Vachana AI TTS → 16 kHz WAV → STT round-trip
- **Issue Reported:** Screenshot on `localhost:3000/assistant` (Brave browser) showed: `"Voice transcription is unavailable right now. Please type your question below."` after recording voice input.
- **Root Causes Identified:**
  1. **WebM format rejected by Vachana AI STT (`prisma-v3.0`):** Brave/Chromium `MediaRecorder` recorded `audio/webm;codecs=opus` (`recording.webm`), `apiClient.ts` hardcoded `recording.webm`, and `vachanaService.ts` forwarded raw WebM to `https://api.vachana.ai/stt/v3`. Live probe confirmed Vachana returns **HTTP 400 `UNSUPPORTED_AUDIO_FORMAT`** (`Supported formats: ogg, m4a, flac, mp3, wav, aac`) for both `audio/webm;codecs=opus` and `audio/webm`, whereas `audio/wav` returns **HTTP 200**.
  2. **Non-`ApiError` / missing backend feedback:** The exact screenshot message maps to the non-`ApiError` catch branch in `AssistantPage.tsx` (e.g., network/unreachable backend or unexpected non-JSON payload). At probe time, `localhost:3000` was not reachable (`Unable to connect to the remote server`).
  3. **MIME & filename mismatch:** Codec parameters (e.g., `;codecs=opus`) were not stripped before forwarding, and `detectAudioFormat` lacked `ftyp` detection for `m4a`/`mp4`.
- **Changes Applied:**
  - `src/hooks/useVoiceRecorder.ts`:
    - Added pure, unit-testable `stripMimeCodec`, `resolveAudioFileName`, `resampleLinear`, and `encodePcm16WavBytes`.
    - Added `normalizeRecordingForStt(...)` to decode browser recordings via Web Audio API (`AudioContext.decodeAudioData`), mix to mono, resample to 16 kHz, and emit a genuine 16-bit PCM `audio/wav` Blob directly in the browser (zero FFmpeg dependency).
    - Reordered preferred `MediaRecorder` MIME types to prefer `audio/ogg;codecs=opus`, `audio/ogg`, `audio/mp4` before `audio/webm`.
  - `src/services/apiClient.ts`:
    - Replaced hardcoded `'recording.webm'` with `resolveAudioFileName(audioBlob.type)`.
    - Added explicit `typeof data.text === 'string'` response check so unexpected/non-JSON responses throw a clear `ApiError`.
  - `src/server/voice/audioUtils.ts`:
    - Added `stripAudioMimeParameters(...)`, `ftyp` detection for `m4a`/`mp4`, and `transcodeAudioToWav(...)` (FFmpeg fallback for direct WebM API uploads when FFmpeg is installed).
  - `src/server/voice/vachanaService.ts`:
    - Detects actual container magic bytes, strips MIME codec parameters, transcodes WebM to 16 kHz mono WAV when FFmpeg is available, or returns a clear **HTTP 415** explaining WebM is unsupported when FFmpeg is absent.
    - Normalizes forwarded MIME type and filename to match real audio container, and surfaces upstream Vachana JSON `error.message`.
  - `src/pages/AssistantPage.tsx`:
    - Differentiated unreachable server (`TypeError`) from API/provider errors with a clearer diagnostic message.
  - `tests/phase12-voice-stt-fix.test.ts`:
    - Added 5 unit tests covering MIME stripping, filename resolution, 48→16 kHz resampling, WAV header/format detection, `m4a`/`webm` detection, and WebM HTTP 415 rejection when FFmpeg is missing.
- **Verification Results:**
  - Live Vachana STT MIME probe: `audio/webm;codecs=opus` → HTTP 400 `UNSUPPORTED_AUDIO_FORMAT`, `audio/webm` → HTTP 400, `audio/wav` → **HTTP 200**.
  - Live speech round-trip (Vachana TTS `timbre-v2.5` → `resampleLinear` → `encodePcm16WavBytes` 16 kHz mono WAV → `transcribeWithVachana` `prisma-v3.0`): **PASS** — transcribed `"Which fertiliser is suitable for paddy?"` (`language: "en"`).
  - `npm.cmd run lint` (`tsc --noEmit`): **PASS** (0 errors).
  - `npx.cmd tsx --test tests/phase12-voice-stt-fix.test.ts`: **5/5 PASS**.
  - `npm.cmd run build` (`vite build`): **PASS** (`658ms`).
- **Operational Notes:**
  - Refresh the browser tab (`Ctrl+Shift+R`) and ensure the backend server (`npm run dev`) is running on `http://localhost:3000`.
  - TTS audio playback (`POST /api/voice/synthesize`) still requires `ffmpeg` on host PATH to transcode Vachana TTS raw 48 kHz PCM (`application/octet-stream`) to MP3.

---

### Update #004 — `2026-12-25T17:28:00+05:30` | Diagnosed `/api/chat` 502 Error (Neon DB DNS Refused)
- **Type:** Live Diagnostics + Error-Handling Improvement
- **Author:** AI Assistant
- **Status:** Root cause identified & confirmed; actionable DB error message added to `chatRouter.ts`
- **Issue Reported:** After voice transcription succeeded (`"Hello, hello. How do I control brown balanthroper in cracked paddy?"`), `/api/chat` returned `"Unable to complete the advisory request right now. Please try again."`
- **Live Verification Results:**
  1. **Voice STT (`Vachana AI`):** **Working** (confirmed in user screenshot).
  2. **NLP Pipeline:** **Working** (`agriculture`, `pest_disease_management`, `['agriculture']`).
  3. **Gemini Text (`gemini-4-hydrogen`):** **Working** (`OK`).
  4. **Gemini Embeddings (`gemini-embedding-2`):** **Working** (`dim=3072`).
  5. **PostgreSQL (Neon DB):** **BLOCKED by local DNS resolver** — `pg` failed with `ENOTFOUND` (`-3008`), and Windows `Resolve-DnsName` returned `DNS operation refused` for the configured Neon pooler host. Querying Google DNS (`8.8.8.8`) directly via `nslookup` resolved the hostname cleanly to valid IPs.
- **Changes Applied:**
  - `src/server/routes/chatRouter.ts`: Differentiated DB connectivity/DNS errors (`ENOTFOUND`, `ECONNREFUSED`, `ETIMEDOUT`, `EAI_AGAIN`, `Failed query`, `connection timeout`) as HTTP **503** with an explicit DNS/network message instead of a generic 502.
- **User Action Required:**
  - Switch Windows IPv4 DNS to `8.8.8.8` / `8.8.4.4` (Google) or `1.1.1.1` (Cloudflare), run `ipconfig /flushdns`, and retry the query.
  - Note: Once DB resolves, also note voice misheard `"brown planthopper"` as `"brown balanthroper"` and `"Kharif"` as `"cracked"` — the new query-rewriting retry loop can be tested directly on real/paraphrased queries.

---

### Update #005 — `2026-12-25T17:35:05+05:30` | Resilient Local Verified Corpus Fallback for Live `/api/chat`
- **Type:** Resilience / Offline-DB Fallback + Live Verification
- **Author:** AI Assistant
- **Status:** Completed & live-verified (both Agriculture RAG & multi-turn PM-KISAN eligibility return real grounded Gemini answers even when Neon PostgreSQL DNS is blocked)
- **Motivation:** Local ISP/router DNS refuses lookups for `*.aws.neon.tech` (`ENOTFOUND` / `DNS operation refused`), causing `/api/chat` to abort before running RAG or Gemini synthesis.
- **Changes Applied:**
  - `src/db/dbError.ts`: Shared `isDbConnectivityError(error)` detector covering `ENOTFOUND`, `ECONNREFUSED`, `ETIMEDOUT`, `EAI_AGAIN`, `EHOSTUNREACH`, `Failed query`, `connection timeout`, and `Connection terminated`.
  - `src/server/rag/localCorpusFallback.ts`: Loads and chunks the real 11 verified Markdown guides (`CURATED_KNOWLEDGE_CORPUS` in `data/knowledge_base/`) using `chunkDocumentText(raw, { chunkSizeTokens: 360, chunkOverlapTokens: 60 })`, caches isolated per-domain candidates, and serves BM25 + local cosine dense hits.
  - `src/server/rag/hybridRetriever.ts`: Automatically falls back to `searchLocalVerifiedCorpus` + `fuseAndRerank` on DB connectivity errors (preserving domain isolation, RRF fusion, reranking, safety notes, and the query-rewriting retry loop).
  - `src/server/eligibility/eligibilityService.ts`: Added `getSeedSchemeRuleContext(...)`, made `loadSchemeRuleContextFromDb(...)` fall back to `INITIAL_VERIFIED_SCHEMES` on DB outage, and made `persistEligibilityAuditInDb(...)` return `null` gracefully when DB is unreachable.
  - `src/server/routes/chatRouter.ts`:
    - Added ephemeral in-memory session cache (`fallbackSessionStore`, capped at 200 sessions) keyed by `session_token` used only during DB outages so both 4-turn chat history and recursive multi-turn eligibility questioning continue working seamlessly.
    - Returns `persistence_mode: 'postgres' | 'local_fallback'` (and `conversation_id: 0`, `message_id: 0` during fallback so no fake DB IDs are emitted).
  - `src/types/api.ts` & `src/pages/AssistantPage.tsx`:
    - Added optional `persistence_mode` type and subtle badge (`Local verified corpus (DB offline)`) for transparency.
    - Only sends `conversation_id` when `> 0`.
- **Verification Results:**
  - `npm.cmd run lint` (`tsc --noEmit`): **PASS** (0 errors).
  - `npm.cmd run build` (`vite build`): **PASS** (`664ms`).
  - Live `/api/chat` test #1 (`"How do I control brown planthopper in Kharif paddy?"`): **HTTP 200**, `persistence_mode: 'local_fallback'`, `5` real chunks retrieved, grounded `gemini-4-hydrogen` IPM answer returned.
  - Live `/api/chat` multi-turn test #2 (`PM-KISAN` → `"No"`):
    - Turn 1: **HTTP 200**, `local_fallback`, `Needs more information`, `1/4`, prompted `is_institutional_landholder`.
    - Turn 2 (`"No"`): **HTTP 200**, `local_fallback`, `Needs more information`, `2/4`, prompted `is_income_tax_payer`.
- **Notes / Follow-up:**
  - Switching Windows IPv4 DNS to `8.8.8.8` / `1.1.1.1` restores full Neon PostgreSQL persistence automatically.
  - Future optimization: add a short DB-down circuit breaker so `hybridRetriever.ts` skips waiting on a failing DNS lookup during active outages.

---

### Update #006 — `2026-12-25T17:42:00+05:30` | Voice Output (TTS) Fix: Honest Browser-Native WAV Fallback Without FFmpeg
- **Type:** Bug Fix + Tests + Live Verification
- **Author:** AI Assistant
- **Status:** Completed & live-verified for both English and Telugu (`Nalini`)
- **Issue Reported:** Clicking `Listen (MP3)` produced: `"Audio synthesis or MP3 validation failed: spawn ffmpeg ENOENT"`.
- **Root Cause:**
  - Live probe confirmed Vachana AI TTS (`timbre-v2.5`) always returns raw 48 kHz s16le linear PCM (`application/octet-stream`), ignoring `audio_format`/`output_format`/`format`/`response_format`/`container` MP3 parameters.
  - Because `ffmpeg` is not installed on local PATH, `ensureValidMp3Audio` failed with `spawn ffmpeg ENOENT`.
- **Changes Applied:**
  - `src/server/voice/audioUtils.ts`:
    - Kept `isValidMp3Buffer(...)` and `ensureValidMp3Audio(...)` strictly validating MP3 magic bytes (never labels WAV as MP3).
    - Added `isFfmpegNotFoundError(error)` and pure `wrapPcm16InWavBuffer(pcmBuffer, sampleRate, channels)` emitting a genuine 44-byte RIFF/WAVE header around raw s16le linear PCM.
  - `src/server/voice/vachanaService.ts`:
    - Still produces magic-byte-validated **MP3** (`audio/mpeg`) whenever `ffmpeg` is available on host PATH.
    - When `ffmpeg` is missing (`ENOENT`) and upstream returns raw PCM or WAV, returns genuine RIFF/WAVE **`audio/wav`** (`format: 'wav'`, `transcoded: false`).
  - `src/server/routes/voiceRouter.ts`:
    - Returns honest `Content-Type: result.mimeType` (`audio/mpeg` or `audio/wav`), `Content-Length`, and `X-TTS-Format` header.
  - `src/pages/AssistantPage.tsx`:
    - Updated button label to `Listen` (`Generating audio...`) and genericized playback error wording to stay honest across MP3/WAV responses.
  - `tests/phase12-voice-stt-fix.test.ts`:
    - Added 2 unit tests covering `wrapPcm16InWavBuffer` (genuine WAV header + still rejected by `isValidMp3Buffer`) and `isFfmpegNotFoundError`.
- **Verification Results:**
  - `npm.cmd run lint` (`tsc --noEmit`): **PASS** (0 errors).
  - `npx.cmd tsx --test tests/phase12-voice-stt-fix.test.ts`: **7/7 PASS**.
  - `npm.cmd run build` (`vite build`): **PASS** (`749ms`).
  - Live `synthesizeWithVachana` test (no FFmpeg):
    - **EN:** `wav`, `audio/wav`, `368684` bytes, `detected: wav`, `voice: Nalini`.
    - **TE:** `wav`, `audio/wav`, `215084` bytes, `detected: wav`, `voice: Nalini`.
- **Operational Notes:**
  - Restart `npm run dev` and hard-refresh `http://localhost:3000/assistant` (`Ctrl+Shift+R`) to test `Listen` immediately.
  - Installing `ffmpeg` later automatically restores MP3 transcoding without any code changes.

---

### Update #007 — `2026-12-29T13:00:00+05:30` | Local Git Repository Initialized & Secret-Scanned
- **Type:** Repository Setup / Release Prep
- **Author:** AI Assistant
- **Status:** Local git repo initialized on `main` and committed; awaiting GitHub plugin sign-in or remote URL to create public repo & push
- **Security Checks:**
  - Confirmed `.gitignore` excludes `.env*` (except `!.env.example` and `!backend/.env.example`), `node_modules/`, `dist/`, `build/`, `uploads/`, and `firebase-applet-config.json`.
  - Confirmed `git check-ignore -v .env` matches `.gitignore:7:.env*`.
  - Scanned all non-ignored text files for common secret patterns (API keys, private keys, DB URLs/hosts); **0 findings**.
  - Verified `backend/.env.example` contains only blank placeholders and non-secret defaults.
- **Git Setup:**
  - Initialized repository at `d:\PROJECTS\AgriGuide-Main-main\.git` on branch `main`.
  - Configured author from global git config (`Adithya-Yadav18`).
- **Blocker / Next Step for Public Push:**
  - `gh` CLI is not installed locally and the Antigravity **GitHub** plugin is not yet added/signed in.
  - Once the user installs/signs into the GitHub plugin (or provides an empty public GitHub repo URL), create/link the public repo and run `git push -u origin main`.

---

### Update #008 — `2026-12-29T13:03:13+05:30` | Public GitHub Repository Created & Pushed
- **Type:** Repository Publish
- **Author:** AI Assistant
- **Status:** Completed & verified
- **Repository Details:**
  - **URL:** https://github.com/Adithya-Yadav18/AgriGuide
  - **Visibility:** `PUBLIC`
  - **Default Branch:** `main`
  - **Initial Commit Pushed:** `d1672d2`
  - **Direct ZIP Download:** https://github.com/Adithya-Yadav18/AgriGuide/archive/refs/heads/main.zip
- **Verification:**
  - `gh repo view Adithya-Yadav18/AgriGuide` confirmed `visibility: PUBLIC` and `defaultBranchRef: main`.
  - `.env` and all secret files excluded via `.gitignore`.
- **Notes for Collaborators:**
  - Download the ZIP or clone `https://github.com/Adithya-Yadav18/AgriGuide.git`.
  - Run `npm install`, create a local `.env` with your own credentials (`GEMINI_API_KEY`, `VACHANA_API_KEY_ID`, `SQL_*`, etc.), and run `npm run dev`.
  - Even without PostgreSQL reachable, `/api/chat` falls back cleanly to the local verified corpus (`data/knowledge_base/`) and `INITIAL_VERIFIED_SCHEMES`.
