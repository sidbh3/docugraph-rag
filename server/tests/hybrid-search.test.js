/**
 * Unit tests for the hybrid-search maths: BM25, cosine, RRF fusion
 * and the local embedding. No database or API key needed.
 * Run with: npm test
 */
import test from "node:test";
import assert from "node:assert/strict";
import { bm25Scores, cosineSimilarity, reciprocalRankFusion } from "../src/utils/text.js";
import { localEmbed } from "../src/services/embeddings.js";
import { fuseResults } from "../src/services/hybridSearch.js";

test("BM25 ranks the chunk containing the exact term first", () => {
  const docs = [
    { text: "The refund policy allows returns within thirty days." },
    { text: "Invoice INV-2049 was paid by bank transfer." },
    { text: "Our office is located in Noida, sector sixty two." },
  ];
  const scores = bm25Scores("invoice INV-2049", docs);
  assert.ok(scores[1] > scores[0]);
  assert.ok(scores[1] > scores[2]);
});

test("cosine similarity is 1 for identical vectors, 0 for orthogonal", () => {
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(cosineSimilarity([], [1]), 0);
});

test("local embeddings are normalised and self-similar", () => {
  const a = localEmbed("hybrid search combines vector and keyword ranking");
  const b = localEmbed("hybrid search combines vector and keyword ranking");
  const c = localEmbed("the chef chopped onions for the evening meal");
  assert.equal(a.length, 384);
  assert.ok(Math.abs(cosineSimilarity(a, b) - 1) < 1e-9);
  assert.ok(cosineSimilarity(a, b) > cosineSimilarity(a, c));
});

test("RRF rewards ids ranked highly by both legs", () => {
  const fused = reciprocalRankFusion([
    { ids: ["a", "b", "c"] },
    { ids: ["b", "a", "d"] },
  ]);
  // a and b are top-2 in both lists; c and d appear once, lower.
  assert.ok(fused.get("a") > fused.get("c"));
  assert.ok(fused.get("b") > fused.get("d"));
  assert.ok(Math.abs(fused.get("a") - fused.get("b")) < 1e-12);
});

test("fuseResults merges legs, keeps per-leg scores, respects topK", () => {
  const chunk = (id) => ({
    _id: id,
    documentId: "doc1",
    fileName: "policy.pdf",
    chunkIndex: 0,
    page: 2,
    text: `chunk ${id}`,
  });
  const results = fuseResults({
    vectorRanked: [
      { id: "a", score: 0.91 },
      { id: "b", score: 0.72 },
    ],
    keywordRanked: [
      { id: "b", score: 4.2 },
      { id: "c", score: 2.1 },
    ],
    chunksById: new Map(["a", "b", "c"].map((id) => [id, chunk(id)])),
    topK: 2,
  });
  assert.equal(results.length, 2);
  assert.equal(results[0].id, "b"); // ranked by both legs
  assert.equal(results[0].vectorScore, 0.72);
  assert.equal(results[0].keywordScore, 4.2);
});
