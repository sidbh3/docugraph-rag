/**
 * MongoDB connection (Mongoose).
 *
 * Chunk embeddings live in MongoDB alongside the chunk text, so one
 * database serves auth, documents, chat history and vector storage.
 * On Atlas the same collection can be indexed with Vector Search.
 */
import mongoose from "mongoose";
import { env } from "./env.js";

export async function connectDb(uri = env.mongoUri) {
  mongoose.set("strictQuery", true);
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000 });
  console.log(`[db] connected to MongoDB (${mongoose.connection.name})`);
  return mongoose.connection;
}

export async function disconnectDb() {
  await mongoose.disconnect();
}
