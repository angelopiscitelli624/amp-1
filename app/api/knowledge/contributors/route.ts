import { authenticateContributor, requireContributorPermission } from "@/src/knowledge/contributor-permissions";
import { readCredentialAudit, writeContributorCredential } from "@/src/knowledge/contributor-credentials";
import { knowledgeWriter } from "@/src/knowledge/knowledge-writer";
import { writeHandler } from "@/src/knowledge/write-handler";
import { KnowledgeWriteError } from "@/src/knowledge/write-input";

export const runtime = "nodejs";
export const POST = writeHandler(writeContributorCredential, "administer", { allowTargetContributorId: true });
const headers = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  try {
    requireContributorPermission(await authenticateContributor(request), "administer");
    return Response.json(await readCredentialAudit(knowledgeWriter(), new URL(request.url).searchParams), { headers });
  } catch (error) {
    if (error instanceof KnowledgeWriteError) {
      return Response.json({ error: error.message }, {
        status: error.status,
        headers: error.status === 401 ? { ...headers, "WWW-Authenticate": "Bearer" } : headers,
      });
    }
    console.error("Contributor audit read failed.");
    return Response.json({ error: "Contributor history is unavailable." }, { status: 503, headers });
  }
}
