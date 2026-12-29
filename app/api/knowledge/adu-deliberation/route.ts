import { readPublishedAduCitationCatalog } from "../../../policy-lab/massachusetts-adu/workspace/deliberation/load-deliberation";
import { publishAduComment, readAduCommentInput, readAduDiscussion } from "@/src/knowledge/adu-deliberation";
import { authenticateContributor, requireContributorPermission } from "@/src/knowledge/contributor-permissions";
import { releaseResponse } from "@/src/knowledge/release-read";
import { KnowledgeWriteError, object } from "@/src/knowledge/write-input";

export const runtime = "nodejs";
const headers = { "Cache-Control": "no-store" };
const maxBytes = 32_768;

export function GET(request: Request) {
  const before = new URL(request.url).searchParams.get("before");
  return releaseResponse((reader) => readAduDiscussion(reader, before ?? undefined));
}

async function readBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new KnowledgeWriteError(400, "A JSON comment is required.");
  let bytes = 0;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let json = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new KnowledgeWriteError(413, "The comment is too large.");
      }
      json += decoder.decode(value, { stream: true });
    }
    return object(JSON.parse(json + decoder.decode()));
  } catch (error) {
    if (error instanceof KnowledgeWriteError) throw error;
    throw new KnowledgeWriteError(400, "A valid JSON comment is required.");
  } finally {
    reader.releaseLock();
  }
}

export async function POST(request: Request) {
  const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
  const writerUrl = process.env.KNOWLEDGE_WRITE_DATABASE_URL;
  if (!databaseUrl || !writerUrl) {
    return Response.json({ error: "Public posting is unavailable." }, { status: 503, headers });
  }
  if (request.headers.get("sec-fetch-site") === "cross-site") {
    return Response.json({ error: "Post from the research workspace." }, { status: 403, headers });
  }
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
    return Response.json({ error: "Send the comment as JSON." }, { status: 415, headers });
  }
  try {
    const principal = await authenticateContributor(request);
    requireContributorPermission(principal, "comment");
    const input = readAduCommentInput(await readBody(request));
    const catalog = await readPublishedAduCitationCatalog(databaseUrl);
    const comment = await publishAduComment(writerUrl, input, catalog, principal);
    return Response.json(comment, { status: 201, headers });
  } catch (error) {
    if (error instanceof KnowledgeWriteError) {
      return Response.json({ error: error.message }, { status: error.status,
        headers: error.status === 401 ? { ...headers, "WWW-Authenticate": "Bearer" } : headers });
    }
    console.error("ADU discussion comment could not be saved.");
    return Response.json({ error: "Public posting is temporarily unavailable." }, { status: 503, headers });
  }
}
