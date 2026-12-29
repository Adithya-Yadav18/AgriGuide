import fs from 'node:fs/promises';
import path from 'node:path';
import type { RagPipelineDomain } from '../../types/api.ts';
import { Bm25Index, type Bm25SearchHit } from './bm25Index.ts';
import { chunkDocumentText } from './chunker.ts';
import { buildLocalHashedEmbedding } from './embeddings.ts';
import { CURATED_KNOWLEDGE_CORPUS } from './pipelines/corpusSeeder.ts';
import { rankByCosineSimilarity, type DenseSearchHit } from './vectorStore.ts';

export interface LocalCorpusCandidate {
  chunkId: string;
  documentId: string;
  title: string;
  organization: string;
  domain: RagPipelineDomain;
  content: string;
  sectionHeading: string | null;
  sourceUrl: string | null;
  lastVerifiedDate: string;
  embedding: number[];
  embeddingProviderName: string;
}

const cachedByDomain = new Map<RagPipelineDomain, LocalCorpusCandidate[]>();
let loadingPromise: Promise<void> | null = null;

async function ensureLocalCorpusLoaded(): Promise<void> {
  if (cachedByDomain.size > 0) return;
  if (loadingPromise) return loadingPromise;

  loadingPromise = (async () => {
    const temp = new Map<RagPipelineDomain, LocalCorpusCandidate[]>();
    let docIndex = 0;

    for (const entry of CURATED_KNOWLEDGE_CORPUS) {
      docIndex += 1;
      const domain = entry.metadata.domain;
      const absPath = path.resolve(process.cwd(), entry.relativePath);
      const raw = await fs.readFile(absPath, 'utf-8');
      const chunks = chunkDocumentText(raw, { chunkSizeTokens: 360, chunkOverlapTokens: 60 });

      const list = temp.get(domain) ?? [];
      for (const chunk of chunks) {
        list.push({
          chunkId: `local-${domain}-${docIndex}-${chunk.chunkIndex}`,
          documentId: `local-doc-${docIndex}`,
          title: entry.metadata.title,
          organization: entry.metadata.sourceOrganization,
          domain,
          content: chunk.content,
          sectionHeading: chunk.sectionHeading,
          sourceUrl: entry.metadata.sourceUrl ?? null,
          lastVerifiedDate: entry.metadata.lastVerifiedDate,
          embedding: buildLocalHashedEmbedding(
            `${entry.metadata.title} ${chunk.sectionHeading ?? ''} ${chunk.content}`,
          ),
          embeddingProviderName: 'local-hashed-multilingual-256',
        });
      }
      temp.set(domain, list);
    }

    for (const [domain, list] of temp.entries()) {
      cachedByDomain.set(domain, list);
    }
  })().finally(() => {
    loadingPromise = null;
  });

  return loadingPromise;
}

/**
 * Loads isolated in-domain retrieval candidates + BM25 + local cosine dense hits
 * strictly from the verified Markdown guides in `data/knowledge_base/`.
 * Used automatically when PostgreSQL is temporarily unreachable (e.g., DNS failure).
 */
export async function searchLocalVerifiedCorpus(
  domain: RagPipelineDomain,
  query: string,
  candidatePool = 15,
): Promise<{
  candidates: LocalCorpusCandidate[];
  denseHits: DenseSearchHit[];
  bm25Hits: Bm25SearchHit[];
}> {
  await ensureLocalCorpusLoaded();
  const candidates = cachedByDomain.get(domain) ?? [];
  if (candidates.length === 0) {
    return { candidates: [], denseHits: [], bm25Hits: [] };
  }

  const bm25 = new Bm25Index(
    candidates.map((c) => ({
      id: c.chunkId,
      text: `${c.title} ${c.sectionHeading ?? ''} ${c.content}`,
    })),
  );
  const bm25Hits = bm25.search(query, candidatePool);

  const queryVector = buildLocalHashedEmbedding(query);
  const denseHits = rankByCosineSimilarity(
    queryVector,
    candidates.map((c) => ({ id: c.chunkId, vector: c.embedding })),
    candidatePool,
  );

  return { candidates, denseHits, bm25Hits };
}
