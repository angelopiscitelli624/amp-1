import "server-only";

import type { PoolClient } from "pg";
import { housingEvidenceScenarios, type ObservationEvidence } from "./evidence-types";
import type { Provenance } from "./write-handler";
import { choice, KnowledgeWriteError, object, revision, slug, string, uuid } from "./write-input";

type Reader = Pick<PoolClient, "query">;
const fields = `
  id, domain_id as "domainId", slug, 'simulated-binary-observation' as kind, label,
  observed_value as "observedValue",
  jsonb_build_object('entityId', entity_id, 'definitionId', definition_id, 'revision', definition_revision) as target,
  jsonb_build_object('active', likelihood_active, 'inactive', likelihood_inactive) as likelihood,
  likelihood_rationale as "likelihoodRationale",
  jsonb_build_object('author', author, 'source', source, 'rationale', rationale, 'createdAt', recorded_at) as provenance
`;

export async function getEvidence(client: Reader, id: string) {
  const result = await client.query<ObservationEvidence>(
    `select ${fields} from scientific_knowledge.observation_evidence where id = $1`, [id],
  );
  if (!result.rows[0]) throw new KnowledgeWriteError(404, "Observation evidence was not found.");
  return result.rows[0];
}

export async function getEvidenceBySlug(client: Reader, domainId: string, slug: string) {
  const result = await client.query<ObservationEvidence>(
    `select ${fields} from scientific_knowledge.observation_evidence where domain_id = $1 and slug = $2`, [domainId, slug],
  );
  if (!result.rows[0]) throw new KnowledgeWriteError(404, "The simulated follow-up has not been stored.");
  return result.rows[0];
}

export async function getHousingEvidence(client: Reader, query: URLSearchParams) {
  const supplied = query.getAll("evidenceId");
  if (supplied.length) {
    if (supplied.length > 4 || query.has("scenario")) {
      throw new KnowledgeWriteError(400, "Choose one scenario or up to four evidence IDs.");
    }
    const ids = supplied.map((evidenceId) => uuid({ evidenceId }, "evidenceId"));
    if (new Set(ids).size !== ids.length) {
      throw new KnowledgeWriteError(400, "Evidence IDs must be distinct.");
    }
    return Promise.all(ids.map((id) => getEvidence(client, id)));
  }
  const scenario = choice({ scenario: query.get("scenario") ?? "supply" }, "scenario", ["supply", "financing", "both"]);
  const slugs = housingEvidenceScenarios[scenario];
  const result = await client.query<ObservationEvidence>(`
    select ${fields} from scientific_knowledge.observation_evidence
    where slug = any($1::text[]) and domain_id =
      (select id from scientific_knowledge.domains where slug = 'housing-affordability')
    order by array_position($1::text[], slug)
  `, [slugs]);
  if (result.rows.length !== slugs.length) {
    throw new KnowledgeWriteError(404, "The requested housing evidence has not been stored.");
  }
  return result.rows;
}

function probability(input: Record<string, unknown>, key: string) {
  const value = input[key];
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new KnowledgeWriteError(400, `Likelihood ${key} must be a number between 0 and 1.`);
  }
  return value;
}

export async function createEvidence(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  const target = object(input.target);
  const likelihood = object(input.likelihood);
  const active = probability(likelihood, "active");
  const inactive = probability(likelihood, "inactive");
  if (active === 0 && inactive === 0) {
    throw new KnowledgeWriteError(422, "The observed outcome must be possible in at least one state.");
  }
  const result = await client.query<ObservationEvidence>(
    `insert into scientific_knowledge.observation_evidence (
       domain_id, entity_id, definition_id, definition_revision, slug, label, observed_value,
       likelihood_active, likelihood_inactive, likelihood_rationale, source, rationale, author
     ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     returning ${fields}`,
    [uuid(input, "domainId"), uuid(target, "entityId"), uuid(target, "definitionId"), revision(target, "revision"),
      slug(input), string(input, "label", 250), choice(input, "observedValue", ["positive", "negative"]),
      active, inactive, string(input, "likelihoodRationale"), provenance.source, provenance.rationale, provenance.author],
  );
  return result.rows[0];
}
