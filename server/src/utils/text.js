/**
 * Text + ranking utilities shared by ingestion and hybrid search.
 *
 * Hybrid search needs two independent signals:
 *   1. Vector similarity  -> semantic match ("car" ~ "automobile")
 *   2. BM25 keyword score -> exact match (names, IDs, error codes)
 * The two ranked lists are merged with Reciprocal Rank Fusion (RRF),
 * which only uses ranks, so the very different score scales of cosine
 * similarity and BM25 never need to be normalised against each other.
 */

// Small English stop-word list: these words carry almost no retrieval
// signal and would otherwise dominate BM25 term frequencies.
const STOP_WORDS = new Set(
  "a an the and or but if then else of at by for with about into through after over between out against during without before under around among is are was were be been being have has had do does did will would shall should can could may might must i you he she it we they this that these those am as to from in on".split(
    " ",
  ),
);

/** Lower-case word tokens, stop-words removed. Used by BM25 + embeddings. */
export function tokenize(text = "") {
  return (text.toLowerCase().match(/[a-z0-9][a-z0-9_-]*/g) || []).filter(
    (token) => token.length > 1 && !STOP_WORDS.has(token),
  );
}

/** Cosine similarity between two equal-length numeric vectors. */
export function cosineSimilarity(a = [], b = []) {
  if (!a.length || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (!normA || !normB) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * BM25 keyword scoring over an in-memory candidate set.
 *
 * BM25 improves on plain TF-IDF with term-frequency saturation (the
 * 10th occurrence of a word matters far less than the 2nd) and
 * document-length normalisation (long chunks don't win just by
 * containing more words).
 *
 * @param {string} query
 * @param {Array<{text: string}>} docs candidate chunks
 * @returns {number[]} one BM25 score per doc, same order as `docs`
 */
export function bm25Scores(query, docs) {
  const queryTerms = [...new Set(tokenize(query))];
  if (!queryTerms.length || !docs.length) return docs.map(() => 0);

  const docTokens = docs.map((doc) => tokenize(doc.text));
  const avgLength =
    docTokens.reduce((sum, tokens) => sum + tokens.length, 0) / docs.length || 1;

  // Document frequency per query term -> inverse document frequency.
  const idf = new Map(
    queryTerms.map((term) => {
      const df = docTokens.filter((tokens) => tokens.includes(term)).length;
      // The +0.5 smoothing is the standard Robertson IDF variant; it
      // keeps the value positive even when a term is in every doc.
      return [term, Math.log(1 + (docs.length - df + 0.5) / (df + 0.5))];
    }),
  );

  const k1 = 1.5; // term-frequency saturation
  const b = 0.75; // length normalisation strength

  return docTokens.map((tokens) => {
    const frequencies = new Map();
    for (const token of tokens) {
      frequencies.set(token, (frequencies.get(token) || 0) + 1);
    }
    let score = 0;
    for (const term of queryTerms) {
      const tf = frequencies.get(term) || 0;
      if (!tf) continue;
      const denominator = tf + k1 * (1 - b + (b * tokens.length) / avgLength);
      score += idf.get(term) * ((tf * (k1 + 1)) / denominator);
    }
    return score;
  });
}

/**
 * Reciprocal Rank Fusion of several ranked id lists.
 *
 * score(id) = sum over lists of weight / (k + rank), rank starting at 1.
 * k = 60 is the value from the original RRF paper; it dampens the
 * influence of any single list's top position.
 *
 * @param {Array<{ids: string[], weight?: number}>} rankedLists
 * @returns {Map<string, number>} fused score per id (higher is better)
 */
export function reciprocalRankFusion(rankedLists, k = 60) {
  const fused = new Map();
  for (const { ids, weight = 1 } of rankedLists) {
    ids.forEach((id, index) => {
      fused.set(id, (fused.get(id) || 0) + weight / (k + index + 1));
    });
  }
  return fused;
}

/** Collapse whitespace so chunk text is clean for prompts and display. */
export function normaliseWhitespace(text = "") {
  return text.replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

/** Short preview used in citations and the UI. */
export function excerpt(text = "", maxLength = 280) {
  const clean = normaliseWhitespace(text).replace(/\n/g, " ");
  return clean.length > maxLength ? `${clean.slice(0, maxLength)}…` : clean;
}
