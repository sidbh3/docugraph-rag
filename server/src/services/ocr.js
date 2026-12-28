/**
 * OCR with Tesseract.js (runs locally, no API key, no per-page cost).
 *
 * A single worker is created lazily and reused: spinning up Tesseract
 * loads the English language model, which is far too slow to repeat
 * for every page of a scanned PDF.
 */
import { createWorker } from "tesseract.js";

let workerPromise = null;

function getWorker() {
  if (!workerPromise) {
    workerPromise = createWorker("eng").catch((error) => {
      // Don't cache a rejected promise forever — allow a later retry.
      workerPromise = null;
      throw error;
    });
  }
  return workerPromise;
}

/**
 * Recognise text in one image buffer (PNG/JPG/WEBP/...).
 * @returns {Promise<{text: string, confidence: number}>}
 *   confidence is Tesseract's 0-100 mean word confidence.
 */
export async function ocrImage(buffer) {
  const worker = await getWorker();
  const { data } = await worker.recognize(buffer);
  return { text: data.text || "", confidence: data.confidence ?? 0 };
}

/** OCR several page images sequentially (one worker = one job at a time). */
export async function ocrImages(buffers) {
  const pages = [];
  for (const buffer of buffers) {
    pages.push(await ocrImage(buffer));
  }
  return pages;
}

/** Release the worker (used by tests / graceful shutdown). */
export async function terminateOcr() {
  if (workerPromise) {
    const worker = await workerPromise.catch(() => null);
    workerPromise = null;
    await worker?.terminate();
  }
}
