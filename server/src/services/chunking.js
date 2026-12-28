/**
 * Chunking with LangChain's RecursiveCharacterTextSplitter.
 *
 * Why these numbers:
 * - 900 characters (~220 tokens) is large enough to contain a complete
 *   idea/paragraph, small enough that retrieval stays precise and the
 *   prompt is not flooded with irrelevant text.
 * - 150 characters of overlap means a sentence split across a boundary
 *   still appears whole in at least one chunk.
 * - The splitter tries paragraph -> line -> sentence -> word breaks in
 *   that order, so chunks end at natural boundaries where possible.
 *
 * Page numbers are preserved per chunk for citations.
 */
import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";

export const CHUNK_SIZE = 900;
export const CHUNK_OVERLAP = 150;

const splitter = new RecursiveCharacterTextSplitter({
  chunkSize: CHUNK_SIZE,
  chunkOverlap: CHUNK_OVERLAP,
  separators: ["\n\n", "\n", ". ", " ", ""],
});

/**
 * Split extracted segments into chunks.
 * @param {Array<{page: number|null, text: string}>} segments
 * @returns {Promise<Array<{text: string, page: number|null, chunkIndex: number}>>}
 */
export async function chunkSegments(segments) {
  const chunks = [];
  for (const segment of segments) {
    const pieces = await splitter.splitText(segment.text);
    for (const piece of pieces) {
      const text = piece.trim();
      // Tiny fragments (page numbers, stray headers) only add noise
      // to retrieval, so they are dropped.
      if (text.length < 30) continue;
      chunks.push({ text, page: segment.page, chunkIndex: chunks.length });
    }
  }
  return chunks;
}
