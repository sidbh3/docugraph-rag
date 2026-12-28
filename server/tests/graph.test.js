/**
 * LangGraph pipeline tests with a fake retriever.
 *
 * These run in zero-key demo mode (no OPENAI_API_KEY in the test
 * environment), which exercises the heuristic path of every node —
 * the same graph wiring the LLM path uses.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { buildRagGraph } from "../src/rag/graph.js";

const CHUNKS = [
  {
    id: "c1",
    documentId: "doc1",
    fileName: "policy.pdf",
    chunkIndex: 0,
    page: 3,
    text: "Employees may work remotely for up to three days per week. Remote work requires manager approval.",
    score: 0.03,
  },
  {
    id: "c2",
    documentId: "doc1",
    fileName: "policy.pdf",
    chunkIndex: 1,
    page: 4,
    text: "The office cafeteria serves lunch between noon and two in the afternoon.",
    score: 0.02,
  },
];

test("graph answers from relevant chunks with citations and a 6-node trace", async () => {
  const graph = buildRagGraph({ retriever: async () => CHUNKS });
  const result = await graph.invoke({
    question: "How many days per week can employees work remotely?",
    userId: "user1",
    documentIds: ["doc1"],
    history: [],
  });

  assert.match(result.answer, /three days per week/);
  assert.match(result.answer, /\[1\]/);
  assert.equal(result.citations[0].fileName, "policy.pdf");
  assert.equal(result.citations[0].page, 3);
  assert.equal(result.validation.grounded, true);

  const visited = result.trace.map((entry) => entry.node);
  assert.deepEqual(visited, [
    "queryUnderstanding",
    "queryRewriting",
    "documentRetrieval",
    "contextRelevanceChecking",
    "answerGeneration",
    "answerValidation",
  ]);
});

test("graph retries rewriting when retrieval is irrelevant, then abstains", async () => {
  let calls = 0;
  const graph = buildRagGraph({
    retriever: async () => {
      calls += 1;
      return [CHUNKS[1]]; // cafeteria chunk never answers the question
    },
  });
  const result = await graph.invoke({
    question: "What is the quantum entanglement budget for the Mars mission?",
    userId: "user1",
    documentIds: ["doc1"],
    history: [],
  });

  assert.ok(calls > 1, "retrieval should be retried after query rewriting");
  assert.equal(result.answer, "I could not find that in your documents.");
  assert.deepEqual(result.citations, []);
});

test("chitchat skips retrieval entirely", async () => {
  let calls = 0;
  const graph = buildRagGraph({
    retriever: async () => {
      calls += 1;
      return CHUNKS;
    },
  });
  const result = await graph.invoke({
    question: "Hello!",
    userId: "user1",
    documentIds: [],
    history: [],
  });

  assert.equal(calls, 0);
  assert.match(result.answer, /Upload a document/);
});
