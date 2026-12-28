/**
 * Ingestion pipeline: file buffer -> text (OCR if needed) -> chunks
 * -> embeddings -> MongoDB.
 *
 * Runs after the upload response is sent, updating the Document
 * record as it goes, so the UI can poll PROCESSING -> READY/FAILED.
 * (At larger scale this is the step you would move to a job queue
 * such as BullMQ; the function boundary is already queue-shaped.)
 */
import { Document, DocumentStatus } from "../models/Document.js";
import { Chunk } from "../models/Chunk.js";
import { extractText } from "./extraction.js";
import { chunkSegments } from "./chunking.js";
import { embedTexts, activeEmbeddingModel } from "./embeddings.js";

export async function ingestDocument(documentId, buffer, fileName) {
  try {
    // 1) Extract text (OCR fallback for scans/images inside).
    const { segments, method, pageCount } = await extractText(buffer, fileName);

    // 2) Split into overlapping, page-aware chunks.
    const chunks = await chunkSegments(segments);
    if (!chunks.length) throw new Error("Document produced no usable text chunks.");

    // 3) Embed all chunks with the active provider.
    const embeddings = await embedTexts(chunks.map((chunk) => chunk.text));

    // 4) Persist. Re-ingesting replaces old chunks atomically-ish:
    //    delete first so a retry never duplicates content.
    const document = await Document.findById(documentId);
    if (!document) return; // deleted while processing
    await Chunk.deleteMany({ documentId });
    await Chunk.insertMany(
      chunks.map((chunk, index) => ({
        userId: document.userId,
        documentId,
        fileName,
        chunkIndex: chunk.chunkIndex,
        text: chunk.text,
        page: chunk.page,
        embedding: embeddings[index],
        embeddingModel: activeEmbeddingModel(),
      })),
    );

    await Document.findByIdAndUpdate(documentId, {
      status: DocumentStatus.READY,
      extractionMethod: method,
      pageCount,
      chunkCount: chunks.length,
      charCount: segments.reduce((sum, s) => sum + s.text.length, 0),
      error: null,
    });
  } catch (error) {
    console.error(`[ingestion] document ${documentId} failed:`, error.message);
    await Document.findByIdAndUpdate(documentId, {
      status: DocumentStatus.FAILED,
      error: error.message,
    }).catch(() => {});
  }
}
