import "server-only";

import type { PoolClient } from "pg";
import { readEntityDefinitionReference } from "./definition-reference";
import { listEvidenceQuality } from "./evidence-quality";
import type { Provenance as RecordedProvenance } from "./graph-types";
import { evidenceRecordKinds, type EntityDefinitionReference, type EvidenceRecordReference, type HypothesisProperties } from "./ontology-types";
import type { ReleasePin } from "./release-types";
import { readStudyFindings } from "./research-findings";
import { listResearchRevisions } from "./research-revisions";
import { readReleaseSummaries } from "./releases";
import type { Provenance } from "./write-handler";
import { checkFields, choice, KnowledgeWriteError, list, object, revision, sha256Fingerprint, slug, string, uuid } from "./write-input";
import { writeDefinition } from "./write-records";

type Reader = Pick<PoolClient, "query">;
type Question = { id: string; domainId: string; slug: string; question: string; scope: string; provenance: RecordedProvenance };
type Hypothesis = {
  id: string; questionId: string; slug: string; definition: EntityDefinitionReference; label: string;
  hypothesis: HypothesisProperties; provenance: RecordedProvenance;
};
type Population = { description: string; geography: string; period: string };
type Operationalization = { kind: "binary"; id: string } |
  { kind: "released-gaussian"; releaseId: string; index: number };
type Evidence = EvidenceRecordReference & { role: "baseline" | "outcome" | "context"; label: string };
type Study = {
  id: string; questionId: string; slug: string; title: string; timing: "retrospective" | "prospective" | "exploratory";
  design: string; population: Population; evidenceCollection: string; analysisPlan: string; limitations: string;
  hypothesisIds: string[]; releases: ReleasePin[]; operationalizations: Operationalization[]; evidence: Evidence[];
  evaluationId: string | null; evaluationSlug: string | null; provenance: RecordedProvenance;
};

const provenanceSql = `jsonb_build_object('author', author, 'source', source, 'rationale', rationale, 'createdAt', recorded_at)`;
const questionFields = `id, domain_id as "domainId", slug, question, scope, ${provenanceSql} as provenance`;
const studyFields = `id, question_id as "questionId", slug, title, timing, design, population,
  evidence_collection as "evidenceCollection", analysis_plan as "analysisPlan", limitations,
  hypothesis_ids as "hypothesisIds", releases, operationalizations, evidence, evaluation_id as "evaluationId",
  (select slug from scientific_knowledge.structural_intervention_evaluations
    where id = research_studies.evaluation_id) as "evaluationSlug",
  (${provenanceSql} || jsonb_strip_nulls(jsonb_build_object('contributorId', contributor_id))) as provenance`;

async function readHypotheses(client: Reader, questionId: string, id?: string) {
  const { rows } = await client.query<Hypothesis>(
    `select link.id, link.question_id as "questionId", link.slug,
      jsonb_build_object('entityId', link.entity_id, 'definitionId', link.definition_id,
        'revision', link.definition_revision) as definition,
      definition.label, definition.hypothesis,
      jsonb_build_object('author', link.author, 'source', link.source, 'rationale', link.rationale,
        'createdAt', link.recorded_at) as provenance
     from scientific_knowledge.research_hypotheses as link
     join scientific_knowledge.definition_revisions as definition
       on (definition.domain_id, definition.entity_id, definition.definition_id, definition.revision) =
          (link.domain_id, link.entity_id, link.definition_id, link.definition_revision)
     where link.question_id = $1 and ($2::uuid is null or link.id = $2)
     order by link.recorded_at, link.id`, [questionId, id ?? null]);
  return rows;
}

export async function listResearchQuestions(client: Reader) {
  const { rows } = await client.query<Question>(
    `select ${questionFields} from scientific_knowledge.research_questions order by slug`);
  return rows;
}

export async function hasResearchStudy(client: Reader, questionSlug: string, studySlug: string) {
  const { rowCount } = await client.query(
    `select 1 from scientific_knowledge.research_studies as study
     join scientific_knowledge.research_questions as question on question.id = study.question_id
     where question.slug = $1 and study.slug = $2`, [questionSlug, studySlug]);
  return rowCount === 1;
}

export async function readResearchQuestion(client: Reader, questionSlug: string) {
  const { rows: [question] } = await client.query<Question>(
    `select ${questionFields} from scientific_knowledge.research_questions where slug = $1`, [questionSlug]);
  if (!question) throw new KnowledgeWriteError(404, "Research question was not found.");

  // Read studies first so a concurrent registration cannot introduce an unseen hypothesis link.
  const { rows: studies } = await client.query<Study>(
    `select ${studyFields} from scientific_knowledge.research_studies where question_id = $1 order by recorded_at, slug`,
    [question.id]);
  const hypotheses = await readHypotheses(client, question.id);
  const releaseIds = [...new Set(studies.flatMap(({ releases }) => releases.map(({ id }) => id)))];
  const studyIds = studies.map(({ id }) => id);
  const [modelReleases, evidenceQuality, studyFindings] = await Promise.all([
    readReleaseSummaries(client, releaseIds),
    listEvidenceQuality(client, studyIds),
    readStudyFindings(client, studyIds),
  ]);
  const revisions = await listResearchRevisions(client, studyFindings.disagreements.map(({ id }) => id),
    studyFindings.findings.map(({ id }) => id));
  return { question, hypotheses, studies, modelReleases, evidenceQuality, ...studyFindings, revisions };
}

function distinct<T>(entries: T[], key: (entry: T) => string, label: string) {
  if (new Set(entries.map(key)).size !== entries.length) {
    throw new KnowledgeWriteError(400, `Specify each ${label} once per study.`);
  }
  return entries;
}

function readStudyPins(input: Record<string, unknown>) {
  const hypothesisIds = distinct(list(input, "hypotheses", (pin) => uuid(pin, "id")), (id) => id, "hypothesis");
  const releases = distinct(list(input, "releases", (pin) => ({
    id: uuid(pin, "id"), snapshotSha256: sha256Fingerprint(pin, "snapshotSha256"),
  })), ({ id }) => id, "release");
  const operationalizations = distinct(list<Operationalization>(input, "operationalizations", (pin) => {
    const kind = choice(pin, "kind", ["binary", "released-gaussian"]);
    if (kind === "binary") return { kind, id: uuid(pin, "id") };
    // Measurement positions are one-based in requests and in the study display.
    return { kind, releaseId: uuid(pin, "releaseId"), index: revision(pin, "index") };
  }), (pin) => pin.kind === "binary" ? pin.id : `${pin.releaseId}/${pin.index}`, "operationalization");
  const evidence = distinct(list<Evidence>(input, "evidence", (pin) => ({
    kind: choice(pin, "kind", evidenceRecordKinds), id: uuid(pin, "id"),
    role: choice(pin, "role", ["baseline", "outcome", "context"]), label: string(pin, "label", 250),
  })), ({ kind, id }) => `${kind}/${id}`, "evidence record");
  return { hypothesisIds, releases, operationalizations, evidence };
}

export async function writeResearchRecord(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  const kind = choice(input, "kind", ["question", "hypothesis", "study"]);
  const attribution = [provenance.author, provenance.source, provenance.rationale];
  const common = ["kind", "source", "rationale"];
  if (kind === "question") {
    checkFields(input, [...common, "domainId", "slug", "question", "scope"], "Research question");
    const { rows: [record] } = await client.query<Question>(
      `insert into scientific_knowledge.research_questions (domain_id, slug, question, scope, author, source, rationale)
       values ($1, $2, $3, $4, $5, $6, $7) returning ${questionFields}`,
      [uuid(input, "domainId"), slug(input), string(input, "question"), string(input, "scope"), ...attribution]);
    return record;
  }

  const questionId = uuid(input, "questionId");
  if (kind === "hypothesis") {
    checkFields(input, [...common, "questionId", "slug", "definition", "newDefinition"], "Research hypothesis");
    if (("definition" in input) === ("newDefinition" in input)) {
      throw new KnowledgeWriteError(400, "Specify exactly one of definition or newDefinition.");
    }
    const { rows: [question] } = await client.query<{ domainId: string }>(
      `select domain_id as "domainId" from scientific_knowledge.research_questions where id = $1`, [questionId]);
    if (!question) throw new KnowledgeWriteError(404, "Research question was not found.");
    const hypothesisSlug = slug(input);
    let definition: EntityDefinitionReference;
    if ("newDefinition" in input) {
      const draft = object(input.newDefinition);
      checkFields(draft, ["label", "description", "hypothesis"], "Hypothesis definition");
      definition = await writeDefinition(client, { ...draft, domainId: question.domainId, entityKind: "hypothesis" }, provenance);
    } else {
      definition = readEntityDefinitionReference(input.definition);
    }
    const { entityId, definitionId, revision: version } = definition;
    const { rows: [{ id }] } = await client.query<{ id: string }>(
      `insert into scientific_knowledge.research_hypotheses
         (question_id, domain_id, slug, entity_id, definition_id, definition_revision, author, source, rationale)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       returning id`, [questionId, question.domainId, hypothesisSlug, entityId, definitionId, version, ...attribution]);
    const [record] = await readHypotheses(client, questionId, id);
    return record;
  }

  checkFields(input, [...common, "questionId", "slug", "title", "timing", "design", "population",
    "evidenceCollection", "analysisPlan", "limitations", "hypotheses", "releases", "operationalizations",
    "evidence", "evaluationId"], "Research study");
  const scope = object(input.population);
  checkFields(scope, ["description", "geography", "period"], "Study population");
  const population: Population = {
    description: string(scope, "description"), geography: string(scope, "geography"), period: string(scope, "period"),
  };
  const { hypothesisIds, releases, operationalizations, evidence } = readStudyPins(input);
  const evaluationId = input.evaluationId === undefined ? null : uuid(input, "evaluationId");
  const { rows: [record] } = await client.query<Study>(
    `insert into scientific_knowledge.research_studies
       (question_id, slug, title, timing, design, population, evidence_collection, analysis_plan, limitations,
        hypothesis_ids, releases, operationalizations, evidence, evaluation_id, author, source, rationale, contributor_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) returning ${studyFields}`,
    [questionId, slug(input), string(input, "title", 250), choice(input, "timing", ["retrospective", "prospective", "exploratory"]),
      string(input, "design"), population, string(input, "evidenceCollection"), string(input, "analysisPlan"),
      string(input, "limitations"), hypothesisIds, JSON.stringify(releases), JSON.stringify(operationalizations),
      JSON.stringify(evidence), evaluationId, ...attribution, provenance.contributorId ?? null]);
  return record;
}
