import "server-only";

import { knowledgeErrorBody } from "./composition-diagnostics";
import { knowledgeReader } from "./graph";
import { KnowledgeWriteError } from "./write-input";

const headers = { "Cache-Control": "no-store" };

export async function releaseResponse(action: (client: ReturnType<typeof knowledgeReader>) => Promise<object>) {
  const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
  if (!databaseUrl) {
    return Response.json({ error: "Knowledge database is unavailable." }, { status: 503, headers });
  }
  try {
    return Response.json(await action(knowledgeReader(databaseUrl)), { headers });
  } catch (error) {
    if (error instanceof KnowledgeWriteError) {
      return Response.json(knowledgeErrorBody(error), { status: error.status,
        headers: error.status === 401 ? { ...headers, "WWW-Authenticate": "Bearer" } : headers });
    }
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    console.error("Scientific release read failed.", code);
    return Response.json({ error: "Knowledge database is unavailable." }, { status: 503, headers });
  }
}
