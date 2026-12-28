/**
 * Server entry point: connect to MongoDB, then start listening.
 * Fails fast with a readable message if MongoDB is unreachable,
 * instead of serving requests that all error later.
 */
import { createApp } from "./app.js";
import { connectDb } from "./config/db.js";
import { env, hasLlm } from "./config/env.js";

try {
  await connectDb();
} catch (error) {
  console.error(`[fatal] Could not connect to MongoDB: ${error.message}`);
  console.error("Check MONGODB_URI in server/.env (see .env.example / docker-compose.yml).");
  process.exit(1);
}

createApp().listen(env.port, () => {
  console.log(`[server] DocuGraph API on http://localhost:${env.port}`);
  console.log(
    hasLlm()
      ? `[server] LLM mode: LangChain ChatOpenAI (${env.openAiModel})`
      : "[server] LLM mode: zero-key demo (extractive answers). Set OPENAI_API_KEY for LLM answers.",
  );
});
