import "server-only";

import { Pool } from "pg";
import { KnowledgeWriteError } from "./write-input";

let pool: Pool | undefined;

export function knowledgeWriter() {
  const databaseUrl = process.env.KNOWLEDGE_WRITE_DATABASE_URL;
  if (!databaseUrl) throw new KnowledgeWriteError(503, "Knowledge writes are unavailable.");
  if (!pool) {
    pool = new Pool({
      connectionString: databaseUrl,
      connectionTimeoutMillis: 3_000,
      statement_timeout: 8_000,
      max: 5,
    });
    pool.on("error", () => console.error("An idle knowledge writer connection was lost."));
  }
  return pool;
}
