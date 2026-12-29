import { type NextRequest } from "next/server";

import { readKnowledgeGraph } from "@/src/knowledge/graph";

const slugPattern = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const headers = { "Cache-Control": "no-store" };

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const domain = params.get("domain");
  const framework = params.get("framework");
  const requestedRevision = params.get("revision");
  const revision = requestedRevision === null ? null : Number(requestedRevision);

  if (!domain || !slugPattern.test(domain) || !framework || !slugPattern.test(framework)) {
    return Response.json({ error: "Provide valid domain and framework slugs." }, { status: 400, headers });
  }
  if (
    revision !== null &&
    (!/^[1-9][0-9]*$/.test(requestedRevision ?? "") || revision > 2_147_483_647)
  ) {
    return Response.json({ error: "Revision must be a positive integer." }, { status: 400, headers });
  }
  const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
  if (!databaseUrl) {
    return Response.json({ error: "Knowledge database is unavailable." }, { status: 503, headers });
  }

  try {
    const graph = await readKnowledgeGraph(databaseUrl, domain, framework, revision);
    if (graph === null) {
      return Response.json({ error: "Framework revision was not found." }, { status: 404, headers });
    }
    return Response.json(graph, { headers });
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    console.error("Knowledge graph read failed.", code);
    return Response.json({ error: "Knowledge database is unavailable." }, { status: 503, headers });
  }
}
