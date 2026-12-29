import "server-only";

import type { PoolClient } from "pg";
import { knowledgeErrorBody } from "./composition-diagnostics";
import { authenticateContributor, requireContributorPermission, type Contributor, type ContributorPermission } from "./contributor-permissions";
import { knowledgeWriter } from "./knowledge-writer";
import { KnowledgeWriteError, object, string } from "./write-input";

const headers = { "Cache-Control": "no-store" };

export type Provenance = { author: string; source: string; rationale: string; contributorId?: string };

type Operation = (
  client: PoolClient,
  input: Record<string, unknown>,
  provenance: Provenance,
  principal: Contributor,
) => Promise<object>;

type Permission = ContributorPermission | ((input: Record<string, unknown>) => ContributorPermission);

export function writeHandler(operation: Operation, permission: Permission = "administer",
  { allowTargetContributorId = false, authenticate = authenticateContributor } = {}) {
  return async function POST(request: Request) {
    const databaseUrl = process.env.KNOWLEDGE_WRITE_DATABASE_URL;
    if (!databaseUrl) {
      return Response.json({ error: "Knowledge writes are unavailable." }, { status: 503, headers });
    }
    try {
      const principal = await authenticate(request);
      if (typeof permission === "string") requireContributorPermission(principal, permission);
      const json: unknown = await request.json().catch(() => {
        throw new KnowledgeWriteError(400, "Request body must be valid JSON.");
      });
      const input = object(json);
      if (typeof permission === "function") requireContributorPermission(principal, permission(input));
      const provenance = {
        author: principal.name,
        contributorId: principal.id,
        source: string(input, "source", 2_000),
        rationale: string(input, "rationale"),
      };
      if ("author" in input || ("contributorId" in input && !allowTargetContributorId)) {
        throw new KnowledgeWriteError(400, "The server assigns authorship from contributor credentials.");
      }
      const client = await knowledgeWriter().connect();
      let destroyClient = false;
      try {
        await client.query("begin");
        const result = await operation(client, input, provenance, principal);
        await client.query("commit");
        return Response.json(result, { status: 201, headers });
      } catch (error) {
        try {
          await client.query("rollback");
        } catch {
          destroyClient = true;
        }
        throw error;
      } finally {
        client.release(destroyClient);
      }
    } catch (error) {
      if (error instanceof KnowledgeWriteError) {
        return Response.json(knowledgeErrorBody(error), { status: error.status,
          headers: error.status === 401 ? { ...headers, "WWW-Authenticate": "Bearer" } : headers });
      }
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (code === "23505") {
        return Response.json({ error: "A record or membership with this identity already exists." }, { status: 409, headers });
      }
      if (code === "23514" && error instanceof Error && "constraint" in error &&
          (error.constraint === "definition_scientific_status" || error.constraint === "definition_evidence_artifact" ||
           error.constraint === "definition_artifact_kind" || error.constraint === "release_measurement_construct" ||
           error.constraint === "definition_hypothesis_properties" || error.constraint === "definition_evidence_details" ||
           error.constraint === "artifact_validation" || error.constraint === "artifact_content_locked" ||
           error.constraint === "artifact_retirement_adoption" || error.constraint === "framework_claim_source" ||
           error.constraint === "framework_claim_context_kind" || error.constraint === "framework_definition_source" ||
           error.constraint === "release_composition_contract" || error.constraint === "evidence_quality_study_pin" ||
           error.constraint === "research_finding_study_pins" || error.constraint === "research_disagreement_studies")) {
        return Response.json({ error: error.message }, { status: 422, headers });
      }
      if (code === "23503" || code === "23514") {
        return Response.json({ error: "References, domain, or relationship constraints are inconsistent." }, { status: 422, headers });
      }
      console.error("Knowledge write failed.", code);
      const status = typeof code === "string" && /^(08|53|57P0|ECONN|ETIMEDOUT)/.test(code) ? 503 : 500;
      return Response.json({ error: "Knowledge write failed." }, { status, headers });
    }
  };
}
