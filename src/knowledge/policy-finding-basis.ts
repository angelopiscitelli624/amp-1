import "server-only";

import type { PoolClient } from "pg";
import { readCausalPanelEvaluation } from "./causal-panel-assessment";
import { causalFingerprint } from "./causal-speed-panel";
import { readInterventionForecast } from "./intervention-forecast-protocol";
import { readInterventionEvaluation } from "./intervention-outcome-evaluation";
import type { EvidenceRecordReference } from "./ontology-types";
import type { ReleasePin } from "./release-types";
import { checkFields, choice, KnowledgeWriteError, object, slug, uuid } from "./write-input";

type Reader = Pick<PoolClient, "query">;

export function readFindingEvaluation(value: unknown) {
  const input = object(value);
  const kind = choice(input, "kind", ["predictive-outcome", "causal-panel"]);
  const id = uuid(input, "id");
  const evaluationSlug = slug(input, "slug");
  if (kind === "causal-panel") {
    checkFields(input, ["kind", "id", "slug"], "Causal finding reference");
    return { kind, id, slug: evaluationSlug } as const;
  }
  checkFields(input, ["kind", "id", "slug", "forecastSlug", "outcomeSlug"], "Predictive finding reference");
  return { kind, id, slug: evaluationSlug, forecastSlug: slug(input, "forecastSlug"), outcomeSlug: slug(input, "outcomeSlug") } as const;
}

export async function resolveFindingEvaluation(client: Reader, selector: ReturnType<typeof readFindingEvaluation>, domain: {
  id: string; slug: string;
}) {
  if (selector.kind === "causal-panel") {
    const record = await readCausalPanelEvaluation(client, selector.slug);
    const fixture = record.protocol.evidenceKind === "fixture";
    const expectedDomain = fixture ? `${record.protocol.caseSlug}-fixture` : record.protocol.caseSlug;
    if (record.id !== selector.id || domain.slug !== expectedDomain) {
      throw new KnowledgeWriteError(422, "The causal assessment must match the exact ID and research case, including fixture scope.");
    }
    const basis = {
      version: 1 as const, ...selector, fixture, supersedesId: record.supersedesId,
      identification: record.snapshot.result.identification, effect: record.snapshot.result.effect,
      uncertainty: record.snapshot.result.uncertainty, evidenceSources: record.snapshot.evidence.sources,
      comparisonInputs: record.comparisonInputs, snapshotSha256: causalFingerprint(record.snapshot),
    };
    return { basis, releases: [], evidence: [], outcomeTarget: null };
  }
  const forecast = await readInterventionForecast(client, selector.forecastSlug);
  const record = await readInterventionEvaluation(client, selector.forecastSlug, selector.slug);
  const outcome = record.snapshot.outcomes.find(({ outcome }) => outcome.slug === selector.outcomeSlug);
  if (forecast.domainId !== domain.id || record.id !== selector.id || record.forecastId !== forecast.id ||
      !outcome || outcome.status !== "scored" || outcome.evidence.domainId !== domain.id) {
    throw new KnowledgeWriteError(422, "The predictive finding must pin a scored outcome in the study's case and forecast.");
  }
  // Current predictive research uses an explicitly classified rolling feed. Legacy,
  // unclassified samples retain their existing research and comparison pathways.
  const fixture = "feed" in outcome.outcome && outcome.outcome.feed.kind === "fixture";
  if (!("feed" in outcome.outcome) || fixture !== domain.slug.endsWith("-fixture")) {
    throw new KnowledgeWriteError(422, "The predictive outcome must declare an observed or fixture feed matching the research case.");
  }
  const basis = {
    version: 1 as const, ...selector, fixture, supersedesId: record.supersedesId, forecastId: forecast.id,
    studyOutcomeId: outcome.evidence.id, benchmarkId: outcome.baselineScore?.evidenceId ?? outcome.outcome.anchorEvidenceId,
    implementationReportIds: record.snapshot.implementationReports.map(({ id }) => id),
    scores: outcome.scores, baselineScore: outcome.baselineScore ?? null,
    comparisonInputs: outcome.comparisonInputs, snapshotSha256: causalFingerprint(record.snapshot),
  };
  const evidence = [...new Set([basis.studyOutcomeId, basis.benchmarkId])].map((id): EvidenceRecordReference =>
    ({ id, kind: "dataset-derived-observation" }));
  return { basis, releases: outcome.comparisonInputs.forecasts.map(({ release }): ReleasePin => release),
    evidence, outcomeTarget: outcome.evidence.target };
}

export type PolicyFindingBasis = Awaited<ReturnType<typeof resolveFindingEvaluation>>["basis"];
export type PredictiveFindingBasis = Extract<PolicyFindingBasis, { kind: "predictive-outcome" }>;

export function policyEvaluationPath(basis: PolicyFindingBasis) {
  return basis.kind === "causal-panel" ? `/api/knowledge/causal-evaluations?slug=${basis.slug}` :
    `/api/knowledge/intervention-forecasts/evaluations?${new URLSearchParams({ forecastSlug: basis.forecastSlug, slug: basis.slug })}`;
}
