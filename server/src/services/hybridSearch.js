/**
 * Hybrid search: vector similarity + BM25 keyword ranking, fused
 * with Reciprocal Rank Fusion (RRF).
 *
 * Why hybrid? Vector search understands meaning but can miss exact
 * strings (invoice numbers, function names, IDs). BM25 nails exact
 * terms but has no idea that "car" and "automobile" are related.
 * Running both and fusing ranks gets the strengths of each.
 *
 * Two execution paths, same fusion logic:
 * 1. Atlas path (ATLAS_VECTOR_INDEX set): `$vectorSearch` for the
 *    semantic leg + `$text` for the keyword leg — scales to millions
 *    of chunks because the database does the work.
 * 2. Local path (default): candidates are loaded from MongoDB and
 *    scored in-app (cosine + BM25). Works on any MongoDB with no
 *    index setup; candidate count is capped to bound memory.
 */
import mongoose from "mongoose";
import { Chunk } from "../models/Chunk.js";
import { embedQuery, activeEmbeddingModel } from "./embeddings.js";
import { bm25Scores, cosineSimilarity, reciprocalRankFusion } from "../utils/text.js";
import { env } from "../config/env.js";

// Upper bound for the in-app path. Beyond this, use Atlas Vector
// Search so scoring happens inside the database.
const MAX_LOCAL_CANDIDATES = 3000;
// Each leg contributes this many candidates to the fusion.
const LEG_SIZE = 30;

function toResult(chunk, fusedScore, vectorScore, keywordScore) {
  return {
    id: chunk._id.toString(),
    documentId: chunk.documentId.toString(),
    fileName: chunk.fileName,
    chunkIndex: chunk.chunkIndex,
    page: chunk.page ?? null,
    text: chunk.text,
    score: Number(fusedScore.toFixed(6)),
    vectorScore: Number((vectorScore || 0).toFixed(4)),
    keywordScore: Number((keywordScore || 0).toFixed(4)),
  };
}

/**
 * Fuse the two ranked legs into one result list.
 * Exported separately so the fusion behaviour is unit-testable
 * without a database.
 */
export function fuseResults({ vectorRanked, keywordRanked, chunksById, topK }) {
  const fused = reciprocalRankFusion([
    { ids: vectorRanked.map((entry) => entry.id), weight: 1 },
    { ids: keywordRanked.map((entry) => entry.id), weight: 1 },
  ]);
  const vectorScoreById = new Map(vectorRanked.map((e) => [e.id, e.score]));
  const keywordScoreById = new Map(keywordRanked.map((e) => [e.id, e.score]));

  return [...fused.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, topK)
    .map(([id, fusedScore]) =>
      toResult(
        chunksById.get(id),
        fusedScore,
        vectorScoreById.get(id),
        keywordScoreById.get(id),
      ),
    );
}

/** Local path: score the user's chunks in-app. */
async function localHybridSearch({ userId, documentIds, query, queryVector, topK }) {
  const filter = { userId, embeddingModel: activeEmbeddingModel() };
  if (documentIds?.length) filter.documentId = { $in: documentIds };

  const chunks = await Chunk.find(filter)
    .limit(MAX_LOCAL_CANDIDATES)
    .lean();
  if (!chunks.length) return [];

  const keywordScores = bm25Scores(query, chunks);
  const scored = chunks.map((chunk, index) => ({
    chunk,
    id: chunk._id.toString(),
    vectorScore: cosineSimilarity(queryVector, chunk.embedding),
    keywordScore: keywordScores[index],
  }));

  const vectorRanked = [...scored]
    .sort((a, b) => b.vectorScore - a.vectorScore)
    .slice(0, LEG_SIZE)
    .map(({ id, vectorScore }) => ({ id, score: vectorScore }));
  const keywordRanked = [...scored]
    .filter((entry) => entry.keywordScore > 0)
    .sort((a, b) => b.keywordScore - a.keywordScore)
    .slice(0, LEG_SIZE)
    .map(({ id, keywordScore }) => ({ id, score: keywordScore }));

  return fuseResults({
    vectorRanked,
    keywordRanked,
    chunksById: new Map(chunks.map((chunk) => [chunk._id.toString(), chunk])),
    topK,
  });
}

/** Atlas path: let MongoDB run both legs. Falls back to local on error. */
async function atlasHybridSearch({ userId, documentIds, query, queryVector, topK }) {
  const userObjectId = new mongoose.Types.ObjectId(userId);
  const docFilter = documentIds?.length
    ? { documentId: { $in: documentIds.map((id) => new mongoose.Types.ObjectId(id)) } }
    : {};

  const vectorLeg = Chunk.aggregate([
    {
      $vectorSearch: {
        index: env.atlasVectorIndex,
        path: "embedding",
        queryVector,
        numCandidates: LEG_SIZE * 10,
        limit: LEG_SIZE,
        filter: { userId: userObjectId, ...docFilter },
      },
    },
    { $addFields: { legScore: { $meta: "vectorSearchScore" } } },
  ]);

  const keywordLeg = Chunk.find(
    { userId, ...docFilter, $text: { $search: query } },
    { score: { $meta: "textScore" } },
  )
    .sort({ score: { $meta: "textScore" } })
    .limit(LEG_SIZE)
    .lean();

  const [vectorChunks, keywordChunks] = await Promise.all([vectorLeg, keywordLeg]);
  const chunksById = new Map(
    [...vectorChunks, ...keywordChunks].map((chunk) => [chunk._id.toString(), chunk]),
  );

  return fuseResults({
    vectorRanked: vectorChunks.map((c) => ({ id: c._id.toString(), score: c.legScore })),
    keywordRanked: keywordChunks.map((c) => ({ id: c._id.toString(), score: c.score })),
    chunksById,
    topK,
  });
}

/**
 * Search one user's chunks (optionally restricted to some documents).
 * This is the retriever injected into the LangGraph pipeline; tests
 * inject a fake with the same signature.
 *
 * @returns {Promise<Array>} ranked chunks with fused + per-leg scores
 */
export async function hybridSearch({ userId, documentIds = [], query, topK = env.retrievalTopK }) {
  const queryVector = await embedQuery(query);
  if (env.atlasVectorIndex) {
    try {
      return await atlasHybridSearch({ userId, documentIds, query, queryVector, topK });
    } catch (error) {
      // A misconfigured Atlas index should degrade to local search,
      // not break chat entirely.
      console.warn(`[hybridSearch] Atlas path failed, using local: ${error.message}`);
    }
  }
  return localHybridSearch({ userId, documentIds, query, queryVector, topK });
}
