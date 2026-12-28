/**
 * Chat-model access via LangChain.
 *
 * Nodes never construct a model themselves; they call `invokeJson` /
 * `invokeText` here. When no API key is configured these return null
 * and each node falls back to a deterministic heuristic, so the whole
 * graph still runs (and is unit-testable) with zero keys and zero cost.
 */
import { ChatOpenAI } from "@langchain/openai";
import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { env, hasLlm } from "../config/env.js";

let chatModel = null;

function getChatModel() {
  if (!hasLlm()) return null;
  if (!chatModel) {
    chatModel = new ChatOpenAI({
      apiKey: env.openAiApiKey,
      model: env.openAiModel,
      // Low temperature: RAG answers should be grounded, not creative.
      temperature: 0.1,
      ...(env.openAiBaseUrl ? { configuration: { baseURL: env.openAiBaseUrl } } : {}),
    });
  }
  return chatModel;
}

/** Flatten a LangChain message content payload into plain text. */
function contentToText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === "string" ? part : part.text || "")).join("");
  }
  return "";
}

/**
 * Ask the model for free text. Returns null in zero-key demo mode.
 * @returns {Promise<string|null>}
 */
export async function invokeText(systemPrompt, userPrompt) {
  const model = getChatModel();
  if (!model) return null;
  const response = await model.invoke([
    new SystemMessage(systemPrompt),
    new HumanMessage(userPrompt),
  ]);
  return contentToText(response.content).trim();
}

/**
 * Ask the model for a JSON object. The prompt must describe the shape;
 * parsing is defensive (code fences stripped, first {...} extracted)
 * because models occasionally wrap JSON in prose.
 * Returns null in demo mode or when the reply is not valid JSON,
 * letting the caller use its heuristic fallback either way.
 */
export async function invokeJson(systemPrompt, userPrompt) {
  const text = await invokeText(
    `${systemPrompt}\nRespond with a single valid JSON object only. No markdown, no code fences, no explanation.`,
    userPrompt,
  );
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]);
    } catch {
      return null;
    }
  }
}
