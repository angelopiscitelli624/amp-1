import "server-only";

import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import type { Provenance as RecordedProvenance } from "./graph-types";
import { readHoldoutFindingSelector, resolveHoldoutFinding, type HoldoutFindingBasis } from "./holdout-finding-basis";
import { evidenceRecordKinds, type EvidenceRecordReference, type HypothesisProperties } from "./ontology-types";
import { readFindingEvaluation, resolveFindingEvaluation, type PolicyFindingBasis } from "./policy-finding-basis";
import type { ReleasePin } from "./release-types";
import { replaySavedHeldOutComparison } from "./saved-held-out-comparison";
import type { Provenance } from "./write-handler";
import { checkFields, choice, KnowledgeWriteError, list, object, sha256Fingerprint, slug, string, uuid } from "./write-input";

type Reader = Pick<PoolClient, "query">;
const directions = ["consistent", "inconsistent", "inconclusive"] as const;
type Finding = {
  id: string; studyId: string; hypothesisId: string; slug: string; direction: typeof directions[number];
  result: string; interpretation: string; evidence: EvidenceRecordReference[];
  comparison: { id: string; slug: string; estimate: number; samplingInterval95: { lower: number; upper: number } } | null;
  evaluationBasis: PolicyFindingBasis | HoldoutFindingBasis | null;
  supersedesId: string | null;
  evidenceNeeded: string | null;
  provenance: RecordedProvenance;
};
type Disagreement = {
  id: string; hypothesisId: string; firstFindingId: string; secondFindingId: string;
  summary: string; provenance: RecordedProvenance;
};
type Explanation = {
  id: string; disagreementId: string; slug: string; explanation: string; provenance: RecordedProvenance;
};

const provenanceSql = `jsonb_build_object('author', author, 'source', source, 'rationale', rationale,
  'createdAt', recorded_at, 'contributorId', contributor_id) as provenance`;
const findingFields = `id, study_id as "studyId", hypothesis_id as "hypothesisId", slug, direction, result, interpretation, evidence,
  evaluation_basis as "evaluationBasis", supersedes_id as "supersedesId", evidence_needed as "evidenceNeeded",
  (select jsonb_build_object('id', comparison.id, 'slug', comparison.slug, 'estimate', comparison.snapshot -> 'estimate',
      'samplingInterval95', comparison.snapshot -> 'samplingInterval95')
   from scientific_knowledge.structural_intervention_comparisons as comparison
   where comparison.id = research_findings.comparison_id) as comparison, ${provenanceSql}`;
const disagreementFields = `id, hypothesis_id as "hypothesisId", first_finding_id as "firstFindingId",
  second_finding_id as "secondFindingId", summary, ${provenanceSql}`;
const explanationFields = `id, disagreement_id as "disagreementId", slug, explanation, ${provenanceSql}`;
export const policyFindingReplayKind = "policy-research-finding";
export const holdoutFindingReplayKind = "research-holdout-finding";

export async function readResearchFinding(client: Reader, id: string) {
  const { rows: [record] } = await client.query<Finding>(
    `select ${findingFields} from scientific_knowledge.research_findings where id = $1`, [id]);
  if (!record) throw new KnowledgeWriteError(404, "Research finding was not found.");
  return record;
}

async function readFindingStudy(client: Reader, studyId: string, hypothesisId: string) {
  const { rows: [study] } = await client.query<{
    domain: { id: string; slug: string }; releases: ReleasePin[]; target: HypothesisProperties["target"];
  }>(`
    select jsonb_build_object('id', domain.id, 'slug', domain.slug) as domain,
      study.releases, definition.hypothesis -> 'target' as target
    from scientific_knowledge.research_studies study
    join scientific_knowledge.research_questions question on question.id = study.question_id
    join scientific_knowledge.domains domain on domain.id = question.domain_id
    join scientific_knowledge.research_hypotheses hypothesis on hypothesis.id = $2 and hypothesis.question_id = question.id
    join scientific_knowledge.definition_revisions definition on
      (definition.domain_id, definition.entity_id, definition.definition_id, definition.revision) =
      (hypothesis.domain_id, hypothesis.entity_id, hypothesis.definition_id, hypothesis.definition_revision)
    where study.id = $1 and $2 = any(study.hypothesis_ids)
  `, [studyId, hypothesisId]);
  if (!study) throw new KnowledgeWriteError(422, "The finding hypothesis must be pinned to the study.");
  return study;
}

function findingReplayInputs(record: Finding) {
  return { kind: record.evaluationBasis?.kind === "held-out-comparison" ? holdoutFindingReplayKind : policyFindingReplayKind,
    version: 1 as const, findingId: record.id,
    evaluationSha256: record.evaluationBasis!.snapshotSha256 };
}

export function withFindingReplay(record: Finding): Finding & { replayInputs?: ReturnType<typeof findingReplayInputs> } {
  return record.evaluationBasis ? { ...record, replayInputs: findingReplayInputs(record) } : record;
}

export async function replayPolicyFinding(client: Reader, input: Record<string, unknown>,
  replay: (client: Reader, value: unknown) => Promise<unknown>,
) {
  checkFields(input, ["kind", "version", "findingId", "evaluationSha256"], "Policy finding replay");
  const record = await readResearchFinding(client, uuid(input, "findingId"));
  const archived = record.evaluationBasis;
  if (!archived || archived.kind === "held-out-comparison" || archived.snapshotSha256 !== sha256Fingerprint(input, "evaluationSha256")) {
    throw new KnowledgeWriteError(422, "The finding's archived evaluation fingerprint does not match.");
  }
  const study = await readFindingStudy(client, record.studyId, record.hypothesisId);
  const { basis } = await resolveFindingEvaluation(client, archived, study.domain);
  if (!isDeepStrictEqual(basis, archived)) throw new KnowledgeWriteError(422, "The finding no longer resolves to its archived evaluation.");
  const regenerated = object(await replay(client, basis.comparisonInputs));
  const matches = basis.kind === "causal-panel" ? regenerated.matches === true :
    isDeepStrictEqual(regenerated.scores, basis.scores) &&
    isDeepStrictEqual(regenerated.baselineScore ?? null, basis.baselineScore);
  return { inputs: findingReplayInputs(record), matches, evaluation: regenerated };
}

export async function replayHoldoutFinding(client: Reader, input: Record<string, unknown>) {
  checkFields(input, ["kind", "version", "findingId", "evaluationSha256"], "Holdout finding replay");
  const record = await readResearchFinding(client, uuid(input, "findingId"));
  const archived = record.evaluationBasis;
  if (archived?.kind !== "held-out-comparison" || archived.snapshotSha256 !== sha256Fingerprint(input, "evaluationSha256")) {
    throw new KnowledgeWriteError(422, "The finding's archived holdout fingerprint does not match.");
  }
  const study = await readFindingStudy(client, record.studyId, record.hypothesisId);
  const { basis } = await resolveHoldoutFinding(client, archived, study.domain.id);
  if (!isDeepStrictEqual(basis, archived)) throw new KnowledgeWriteError(422, "The finding no longer resolves to its archived holdout.");
  const { matches, result } = await replaySavedHeldOutComparison(client, basis.id);
  return { inputs: findingReplayInputs(record), matches, evaluation: result };
}

export async function readStudyFindings(client: Reader, studyIds: string[]) {
  if (!studyIds.length) return { findings: [], disagreements: [], disagreementExplanations: [] };
  const { rows } = await client.query<Finding>(
    `select ${findingFields} from scientific_knowledge.research_findings
     where study_id = any($1::uuid[]) order by recorded_at, id`, [studyIds]);
  const findings = rows.map(withFindingReplay);
  if (findings.length < 2) return { findings, disagreements: [], disagreementExplanations: [] };

  // Restrict each read to the records already returned, including during concurrent writes.
  const { rows: disagreements } = await client.query<Disagreement>(
    `select ${disagreementFields} from scientific_knowledge.research_disagreements
     where first_finding_id = any($1::uuid[]) and second_finding_id = any($1::uuid[])
     order by recorded_at, id`, [findings.map(({ id }) => id)]);
  if (!disagreements.length) return { findings, disagreements, disagreementExplanations: [] };
  const { rows: disagreementExplanations } = await client.query<Explanation>(
    `select ${explanationFields} from scientific_knowledge.research_disagreement_explanations
     where disagreement_id = any($1::uuid[]) order by recorded_at, id`, [disagreements.map(({ id }) => id)]);
  return { findings, disagreements, disagreementExplanations };
}

export async function listPolicyFindingLinks(client: Reader, domainSlug: string) {
  const { rows } = await client.query<{ id: string; questionSlug: string; kind: PolicyFindingBasis["kind"] }>(`
    select finding.id, question.slug as "questionSlug", finding.evaluation_basis ->> 'kind' as kind
    from scientific_knowledge.research_findings finding
    join scientific_knowledge.research_studies study on study.id = finding.study_id
    join scientific_knowledge.research_questions question on question.id = study.question_id
    join scientific_knowledge.domains domain on domain.id = question.domain_id
    where domain.slug = $1 and (finding.evaluation_basis ->> 'fixture')::boolean is false
      and not exists (select 1 from scientific_knowledge.research_findings newer where newer.supersedes_id = finding.id)
    order by finding.recorded_at desc, finding.id desc
  `, [domainSlug]);
  return rows;
}

export async function writeStudyFinding(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  const kind = choice(input, "kind", ["finding", "disagreement", "explanation"]);
  const common = ["kind", "source", "rationale"];
  const attribution = [provenance.author, provenance.source, provenance.rationale, provenance.contributorId ?? null];
  if (kind === "finding") {
    checkFields(input, [...common, "studyId", "hypothesisId", "slug", "direction", "result", "interpretation", "evidence",
      "comparisonId", "evaluation", "supersedesId", "evidenceNeeded"], "Research finding");
    const studyId = uuid(input, "studyId");
    const hypothesisId = uuid(input, "hypothesisId");
    const direction = choice(input, "direction", directions);
    const evidence = list(input, "evidence", (pin) => {
      checkFields(pin, ["kind", "id"], "Finding evidence pin");
      return { kind: choice(pin, "kind", evidenceRecordKinds), id: uuid(pin, "id") };
    });
    if (new Set(evidence.map(({ kind, id }) => `${kind}/${id}`)).size !== evidence.length) {
      throw new KnowledgeWriteError(400, "Supply at least one evidence pin and list each pin only once.");
    }
    const comparisonId = input.comparisonId === undefined ? null : uuid(input, "comparisonId");
    const supersedesId = input.supersedesId === undefined ? null : uuid(input, "supersedesId");
    const evidenceNeeded = input.evidenceNeeded === undefined ? null : string(input, "evidenceNeeded");
    let basis: Finding["evaluationBasis"] = null;
    if (input.evaluation !== undefined) {
      if (comparisonId) throw new KnowledgeWriteError(400, "Use one evaluation basis per finding.");
      const study = await readFindingStudy(client, studyId, hypothesisId);
      const selector = object(input.evaluation);
      const resolved = selector.kind === "held-out-comparison" ?
        await resolveHoldoutFinding(client, readHoldoutFindingSelector(selector), study.domain.id) :
        await resolveFindingEvaluation(client, readFindingEvaluation(selector), study.domain);
      basis = resolved.basis;
      const target = resolved.outcomeTarget;
      if (target && (target.entityId !== study.target?.entityId || target.definitionId !== study.target.definitionId ||
          target.revision !== study.target.revision)) {
        throw new KnowledgeWriteError(422, "The research hypothesis must target the evaluated outcome definition.");
      }
      if (resolved.releases.length !== study.releases.length ||
          resolved.releases.some((pin) => !study.releases.some((record) => isDeepStrictEqual(pin, record))) ||
          resolved.evidence.length !== evidence.length ||
          resolved.evidence.some((pin) => !evidence.some((record) => isDeepStrictEqual(pin, record)))) {
        throw new KnowledgeWriteError(422, "Study releases and finding evidence must match the pinned evaluation.");
      }
      if (basis.kind === "causal-panel" && basis.identification === "uncertain" &&
          (direction !== "inconclusive" || !evidenceNeeded)) {
        throw new KnowledgeWriteError(422, "An uncertain causal assessment supports an inconclusive finding and a documented evidence need.");
      }
      if (supersedesId) {
        if (basis.kind === "held-out-comparison") throw new KnowledgeWriteError(422, "Register a new finding for a new holdout.");
        const previous = await readResearchFinding(client, supersedesId);
        const prior = previous.evaluationBasis;
        if (!prior || basis.kind !== prior.kind || basis.supersedesId !== prior.id || previous.hypothesisId !== hypothesisId ||
            (basis.kind === "predictive-outcome" && prior.kind === "predictive-outcome" && basis.outcomeSlug !== prior.outcomeSlug)) {
          throw new KnowledgeWriteError(422, "A linked finding must follow the corrected evaluation for the same hypothesis and measure.");
        }
      }
    } else if (supersedesId || evidenceNeeded || !evidence.length) {
      throw new KnowledgeWriteError(400, "Supply legacy evidence or an exact policy evaluation for this finding.");
    }
    const { rows: [record] } = await client.query<Finding>(
      `insert into scientific_knowledge.research_findings
         (study_id, hypothesis_id, slug, direction, result, interpretation, evidence, comparison_id, author, source, rationale, contributor_id,
          evaluation_basis, outcome_evaluation_id, causal_evaluation_id, supersedes_id, evidence_needed, holdout_comparison_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) returning ${findingFields}`,
      [studyId, hypothesisId, slug(input), direction, string(input, "result"), string(input, "interpretation"),
        JSON.stringify(evidence), comparisonId, ...attribution, basis && JSON.stringify(basis),
        basis?.kind === "predictive-outcome" ? basis.id : null, basis?.kind === "causal-panel" ? basis.id : null, supersedesId, evidenceNeeded,
        basis?.kind === "held-out-comparison" ? basis.id : null]);
    return withFindingReplay(record);
  }

  if (kind === "disagreement") {
    checkFields(input, [...common, "hypothesisId", "firstFindingId", "secondFindingId", "summary"], "Research disagreement");
    const [first, second] = [uuid(input, "firstFindingId"), uuid(input, "secondFindingId")].sort();
    if (first === second) throw new KnowledgeWriteError(400, "Choose two distinct findings.");
    const { rows: [record] } = await client.query<Disagreement>(
      `insert into scientific_knowledge.research_disagreements
         (hypothesis_id, first_finding_id, second_finding_id, summary, author, source, rationale, contributor_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8) returning ${disagreementFields}`,
      [uuid(input, "hypothesisId"), first, second, string(input, "summary"), ...attribution]);
    return record;
  }

  checkFields(input, [...common, "disagreementId", "slug", "explanation"], "Disagreement explanation");
  const { rows: [record] } = await client.query<Explanation>(
    `insert into scientific_knowledge.research_disagreement_explanations
       (disagreement_id, slug, explanation, author, source, rationale, contributor_id)
     values ($1,$2,$3,$4,$5,$6,$7) returning ${explanationFields}`,
    [uuid(input, "disagreementId"), slug(input), string(input, "explanation"), ...attribution]);
  return record;
}
