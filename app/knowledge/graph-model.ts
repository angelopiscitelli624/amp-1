import type { ClaimLink, Entity, Graph } from "@/src/knowledge/graph-types";
import { frameworkMembership } from "@/src/knowledge/framework-membership";
import type { CompiledFactorGraph, CompiledLinearGaussian } from "@/src/knowledge/compiler-types";
import type { CompositionDiagnostic } from "@/src/knowledge/composition-diagnostics";
import type { replayCalibratedAffineTrace, replayFixedAffineTrace, replayMixedCompositionOmission,
  replayMixedCompositionTrace } from "@/src/knowledge/composition-inference";
import type { GaussianPoissonManifest, PublishedGaussianPoisson } from "@/src/knowledge/model-composition-types";
import type { evaluateCompositionDraft } from "@/src/knowledge/composition-draft";
import type { forecastIntervention } from "@/src/knowledge/intervention-forecast";
import type { compareCompiledBinaryReleases, getBinaryComparisonOptions } from "@/src/knowledge/binary-model-comparison";
import type { getHeldOutComparisonOptions, HeldOutComparison, HeldOutPlan } from "@/src/knowledge/held-out-comparison";
import type { HousingModelComparisonOverview, ScientificHousingComparison, ToyInference } from "@/src/knowledge/inference-types";
import type { ScientificModelSensitivity } from "@/src/knowledge/sensitivity-types";
import type { HousingEvidenceScenario } from "@/src/knowledge/evidence-types";
import type { HousingFollowUp, HousingInformationGain } from "@/src/knowledge/information-gain-types";
import type { BinaryOperationalization } from "@/src/knowledge/measurement-types";
import type { replayOrdinalResponseTrace } from "@/src/knowledge/ordinal-inference";
import type { executePoissonRelease, replayPoissonPrediction, replayPoissonPriorSensitivity, replayPoissonTrainingOmission } from "@/src/knowledge/poisson-inference";
import type { CompiledPoisson } from "@/src/knowledge/poisson-types";
import type { ReleaseListing } from "@/src/knowledge/release-activation";
import type { ReleasePin, ReleaseValidation, ScientificRelease } from "@/src/knowledge/release-types";
import type { compilePublishedComposition } from "@/src/knowledge/releases";
import type { compileGaussianPoisson, GaussianPoissonExecution, replayGaussianPoissonOmission, replayGaussianPoissonPrediction,
  replayGaussianPoissonPriorSensitivity, replayGaussianPoissonTrainingOmission } from "@/src/knowledge/gaussian-poisson-composition";
import type { getStructuralComparisonOptions } from "@/src/knowledge/structural-comparison-options";
import type { compareMixedReleases } from "@/src/knowledge/mixed-comparison";
import type { compareStructuralReleases } from "@/src/knowledge/structural-inference";
import type { listSavedMixedComparisons, replaySavedMixedComparison, SavedMixedCompositionComparison } from "@/src/knowledge/saved-mixed-composition-comparison";
import type { getSavedHeldOutComparison, listSavedHeldOutComparisons, replaySavedHeldOutComparison } from "@/src/knowledge/saved-held-out-comparison";
import type { FixedInterventionAssignment } from "@/src/knowledge/structural-model-types";
export type { Claim, ClaimLink, Entity, EntityKind, Graph, Provenance } from "@/src/knowledge/graph-types";

export type RecordRef = { type: "entity" | "claim"; id: string };
export type SavedRevision =
  | { type: "entity"; id: string; definitionId: string; previous?: number; revision: number; scientificStatus?: string;
      source: string; rationale: string }
  | { type: "claim"; id: string; previous?: number; revision: number; source: string; rationale: string };

export const relationLabels: Record<ClaimLink["kind"], string> = {
  supports: "Supports",
  challenges: "Challenges",
  contradicts: "Contradicts",
  derives_from: "Derives from",
};

export class ApiError extends Error {
  constructor(public status: number, message: string, public compatibilityDiagnostic?: CompositionDiagnostic) {
    super(message);
  }
}

async function request<T>(url: string, options: RequestInit) {
  const response = await fetch(url, { ...options, cache: "no-store" });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new ApiError(response.status, body.error || "The knowledge API could not complete the request.", body.compatibilityDiagnostic);
  }
  return response.json() as Promise<T>;
}

export function loadGraph(domain: string, framework: string, revision = "", signal?: AbortSignal) {
  const query = new URLSearchParams({ domain, framework });
  if (revision) query.set("revision", revision);
  return request<Graph>(`/api/knowledge/graph?${query}`, { signal });
}

export function replayGaussianOmission(execution: object, variableId: string) {
  const query = new URLSearchParams({ diagnostic: "gaussian-omission-v1", variableId });
  return request<ReturnType<typeof import("@/src/knowledge/structural-inference").replayGaussianOmission>>(
    `/api/knowledge/inference/execution/replay?${query}`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(execution) },
  );
}

export async function replayOrdinalTrace(releaseId: string, evidenceIds: string[], variableId: string) {
  type Replay = ReturnType<typeof replayOrdinalResponseTrace>;
  const inference = new URLSearchParams({ format: "execution-v1" });
  for (const id of evidenceIds) inference.append("evidenceId", id);
  const { request: execution } = await request<Pick<Replay, "request">>(`/api/knowledge/releases/${releaseId}/inference?${inference}`, {});
  const query = new URLSearchParams({ diagnostic: "ordinal-response-v1", variableId });
  return request<Replay>(`/api/knowledge/inference/execution/replay?${query}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(execution),
  });
}

export function replayForecastScoreTrace(inputs: object, archive?: Record<string, string>) {
  const query = new URLSearchParams({ ...archive, trace: "forecast-score" });
  return request<{
    trace: Awaited<ReturnType<typeof import("@/src/knowledge/forecast-score-trace").deriveForecastScoreTrace>>;
    scores: Array<{ releaseId: string; observedMinusForecast: number; absoluteError?: number; withinPredictiveInterval?: boolean }>;
    baselineScore?: ReturnType<typeof import("@/src/knowledge/forecast-score-comparison").scoreForecastBaseline>;
  }>(`/api/knowledge/inference/comparison/replay?${query}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(inputs),
  });
}

export function definitionStatusOptions(kind: Entity["kind"], scientificStatus: string | undefined, signal: AbortSignal) {
  const query = new URLSearchParams({ entityKind: kind });
  if (scientificStatus) query.set("scientificStatus", scientificStatus);
  return request<{ nextStatuses: string[] }>(`/api/knowledge/definitions?${query}`, { signal });
}

export function writeRecord<T>(endpoint: "claims" | "definitions" | "membership" | "membership/apply-draft" | "releases" | "releases/successor" | "releases/activate" | "releases/restore" |
  "intervention-studies" | "intervention-studies/records" | "intervention-studies/review" | "intervention-studies/successor" | "intervention-studies/decision" |
  "mixed-composition-comparisons" | "held-out-comparisons" |
  "measurement/operationalizations" | "measurement/observations" | "inference/binary-information-gain/follow-up/review" |
  "inference/binary-information-gain/follow-up/decision" | "inference/binary-information-gain/follow-up/decision/evidence",
  token: string, data: object) {
  return request<T>(`/api/knowledge/${endpoint}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(data),
  });
}

export function writeBinaryFollowUp(token: string, data: {
  numeratorReleaseId: string; denominatorReleaseId: string; evidenceIds: string[]; operationalizationId: string;
  observedValue: string; source: string; rationale: string;
  numeratorModelPrior?: number; modelPriorRationale?: string;
}) {
  return request<{ completed: { evidence: { id: string } } }>("/api/knowledge/inference/binary-information-gain/follow-up", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(data),
  });
}

export function releaseHistory(domain: string, framework: string, signal?: AbortSignal) {
  const query = new URLSearchParams({ domain, framework });
  return request<ReleaseListing>(`/api/knowledge/releases?${query}`, { signal });
}

export function runCompositionDraft(data: unknown) {
  return request<Awaited<ReturnType<typeof evaluateCompositionDraft>>>("/api/knowledge/inference/composition-draft", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
}

export function checkRelease(graph: Graph) {
  const query = new URLSearchParams({
    domain: graph.domain.slug, framework: graph.framework.slug, revision: String(graph.framework.revision),
  });
  return request<{ validation: ReleaseValidation }>(`/api/knowledge/releases/validate?${query}`, {});
}

export function checkBinaryRelease(graph: Graph, binaryFactorGraph: object) {
  return request<{ validation: ReleaseValidation; factorCount?: number }>("/api/knowledge/releases/validate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ domain: graph.domain.slug, framework: graph.framework.slug, revision: graph.framework.revision, binaryFactorGraph }),
  });
}

export function checkStructuralRelease(graph: Graph, structuralModel: { id: string; revision: number }, structuralEvidenceIds: string[]) {
  return request<{ validation: ReleaseValidation; equationCount?: number; evidenceCount?: number }>("/api/knowledge/releases/validate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      domain: graph.domain.slug, framework: graph.framework.slug, revision: graph.framework.revision, structuralModel, structuralEvidenceIds,
    }),
  });
}

export function checkGaussianPoissonRelease(graph: Graph, composition: GaussianPoissonManifest) {
  return request<{ validation: ReleaseValidation; composition?: PublishedGaussianPoisson }>("/api/knowledge/releases/validate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ domain: graph.domain.slug, framework: graph.framework.slug, revision: graph.framework.revision, composition }),
  });
}

export function observationProcedures(domainId: string, signal: AbortSignal) {
  const query = new URLSearchParams({ domainId });
  return request<{ operationalizations: BinaryOperationalization[] }>(`/api/knowledge/measurement/operationalizations?${query}`, { signal });
}

export function openRelease(id: string, signal?: AbortSignal) {
  return request<ScientificRelease>(`/api/knowledge/releases/${id}`, { signal });
}

export function compileRelease(id: string) {
  return request<CompiledFactorGraph | CompiledLinearGaussian | CompiledPoisson["model"] |
    Awaited<ReturnType<typeof compilePublishedComposition>>["model"] | Awaited<ReturnType<typeof compileGaussianPoisson>>["model"]>(
    `/api/knowledge/releases/${id}/compile`, {},
  );
}

export function runPoissonRelease(id: string) {
  return request<ReturnType<typeof executePoissonRelease>["run"]>(`/api/knowledge/releases/${id}/inference?format=execution-v1`, {});
}

export async function replayCompositionTrace(
  id: string, evidenceIds: string[], variableId: string,
  diagnostic: "affine-gaussian-v1" | "indexed-affine-gaussian-v1" | "calibrated-affine-gaussian-v1" | "mixed-composition-conditioning-v1" |
    "mixed-composition-observation-omission-v1",
) {
  type Replay = Awaited<ReturnType<typeof replayFixedAffineTrace | typeof replayCalibratedAffineTrace |
    typeof replayMixedCompositionTrace | typeof replayMixedCompositionOmission>>;
  const inferenceQuery = new URLSearchParams({ format: "execution-v1" });
  for (const evidenceId of evidenceIds) inferenceQuery.append("evidenceId", evidenceId);
  const { request: execution } = await request<{ request: Replay["request"] }>(
    `/api/knowledge/releases/${id}/inference?${inferenceQuery}`, {},
  );
  const query = new URLSearchParams({ diagnostic, variableId });
  return request<Replay>(`/api/knowledge/inference/execution/replay?${query}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(execution),
  });
}

export function runGaussianPoissonRelease(id: string, evidenceIds: string[]) {
  const query = new URLSearchParams({ format: "execution-v1" });
  for (const evidenceId of evidenceIds) query.append("evidenceId", evidenceId);
  return request<GaussianPoissonExecution>(`/api/knowledge/releases/${id}/inference?${query}`, {});
}

export function replayGaussianPoissonTrace(execution: GaussianPoissonExecution["request"]) {
  return request<Awaited<ReturnType<typeof replayGaussianPoissonPrediction>>>(
    "/api/knowledge/inference/execution/replay?diagnostic=gaussian-poisson-prediction-v1",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(execution) },
  );
}

export function replayGaussianPoissonOmissionTrace(execution: GaussianPoissonExecution["request"]) {
  return request<Awaited<ReturnType<typeof replayGaussianPoissonOmission>>>(
    "/api/knowledge/inference/execution/replay?diagnostic=gaussian-poisson-observation-omission-v1",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(execution) },
  );
}

export function replayGaussianPoissonTrainingOmissionTrace(execution: GaussianPoissonExecution["request"]) {
  return request<Awaited<ReturnType<typeof replayGaussianPoissonTrainingOmission>>>(
    "/api/knowledge/inference/execution/replay?diagnostic=gaussian-poisson-training-row-omission-v1",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(execution) },
  );
}

export function replayPoissonPredictionTrace(execution: Awaited<ReturnType<typeof runPoissonRelease>>["request"], countEvidenceId: string) {
  const query = new URLSearchParams({ diagnostic: "poisson-prediction-v1", countEvidenceId });
  return request<ReturnType<typeof replayPoissonPrediction>>(`/api/knowledge/inference/execution/replay?${query}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(execution),
  });
}

export function replayPoissonOmissionTrace(execution: Awaited<ReturnType<typeof runPoissonRelease>>["request"], countEvidenceId: string) {
  const query = new URLSearchParams({ diagnostic: "poisson-training-row-omission-v1", countEvidenceId });
  return request<ReturnType<typeof replayPoissonTrainingOmission>>(`/api/knowledge/inference/execution/replay?${query}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(execution),
  });
}

export function replayPoissonPriorSensitivityTrace(inputs: ReturnType<typeof replayPoissonPriorSensitivity>["trace"]["inputs"]) {
  return request<ReturnType<typeof replayPoissonPriorSensitivity>>(
    "/api/knowledge/inference/execution/replay?diagnostic=poisson-coefficient-prior-sensitivity-v1",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(inputs) },
  );
}

export function replayGaussianPoissonPriorSensitivityTrace(
  inputs: Awaited<ReturnType<typeof replayGaussianPoissonPriorSensitivity>>["trace"]["inputs"],
) {
  return request<Awaited<ReturnType<typeof replayGaussianPoissonPriorSensitivity>>>(
    "/api/knowledge/inference/execution/replay?diagnostic=gaussian-poisson-coefficient-prior-sensitivity-v1",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(inputs) },
  );
}

export function runInterventionForecast(releaseId: string, assignments: FixedInterventionAssignment[]) {
  return request<ReturnType<typeof forecastIntervention>>(`/api/knowledge/releases/${releaseId}/intervention-forecast`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ assignments }),
  });
}

export function binaryComparisonOptions(id: string, signal?: AbortSignal) {
  return request<Awaited<ReturnType<typeof getBinaryComparisonOptions>>>(
    `/api/knowledge/releases/${id}/comparison-options`, { signal },
  );
}

export function compareBinaryModels(query: URLSearchParams) {
  return request<ReturnType<typeof compareCompiledBinaryReleases>["comparison"]>(
    `/api/knowledge/inference/binary-model-comparison?${query}`, {},
  );
}

export async function replayBinaryEvidenceUpdates(release: ReleasePin, evidenceIds: string[], variableId: string) {
  const inferenceQuery = new URLSearchParams({ format: "execution-v1" });
  for (const id of evidenceIds) inferenceQuery.append("evidenceId", id);
  const { request: execution } = await request<{ request: { release: ReleasePin } }>(
    `/api/knowledge/releases/${release.id}/inference?${inferenceQuery}`, {},
  );
  if (execution.release.id !== release.id || execution.release.snapshotSha256 !== release.snapshotSha256) {
    throw new Error("The conditioning release does not match the comparison pin.");
  }
  const query = new URLSearchParams({ diagnostic: "binary-evidence-update-v1", variableId });
  return request<{ trace: ReturnType<typeof import("@/src/knowledge/binary-evidence-trace").traceBinaryEvidence> }>(
    `/api/knowledge/inference/execution/replay?${query}`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(execution) },
  );
}

export function structuralComparisonOptions(id: string, signal: AbortSignal) {
  return request<Awaited<ReturnType<typeof getStructuralComparisonOptions>>>(
    `/api/knowledge/releases/${id}/comparison-options?family=structural`, { signal },
  );
}

export function heldOutComparisonOptions(id: string, signal: AbortSignal) {
  return request<Awaited<ReturnType<typeof getHeldOutComparisonOptions>>>(
    `/api/knowledge/releases/${id}/comparison-options?family=holdout`, { signal },
  );
}

export function runHeldOutComparison(plan: HeldOutPlan) {
  return request<HeldOutComparison>("/api/knowledge/inference/comparison", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(plan),
  });
}

export function replayHeldOutComparison(inputs: HeldOutComparison["inputs"]) {
  return request<HeldOutComparison>("/api/knowledge/inference/comparison/replay", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(inputs),
  });
}

export function replayArchivedSnapshot(inputs: object) {
  return request<{ matches: boolean }>("/api/knowledge/inference/comparison/replay", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(inputs),
  });
}

export function savedHeldOutComparisons(releaseId: string, signal: AbortSignal) {
  return request<Awaited<ReturnType<typeof listSavedHeldOutComparisons>>>(
    `/api/knowledge/held-out-comparisons?${new URLSearchParams({ releaseId })}`, { signal },
  );
}

export function openSavedHeldOutComparison(id: string) {
  return request<Awaited<ReturnType<typeof getSavedHeldOutComparison>>>(
    `/api/knowledge/held-out-comparisons?${new URLSearchParams({ id })}`, {},
  );
}

export function replaySavedHeldOutComparisonRun(id: string) {
  return request<Awaited<ReturnType<typeof replaySavedHeldOutComparison>>>(
    `/api/knowledge/held-out-comparisons?${new URLSearchParams({ id, replay: "true" })}`, {},
  );
}

type StructuralComparison = ReturnType<typeof compareStructuralReleases> | Awaited<ReturnType<typeof compareMixedReleases>>;

export function compareStructuralModels(query: URLSearchParams) {
  return request<StructuralComparison>(`/api/knowledge/inference/structural-model-comparison?${query}`, {});
}

export function replayStructuralComparison(inputs: StructuralComparison["inputs"]) {
  return request<StructuralComparison>("/api/knowledge/inference/comparison/replay", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(inputs),
  });
}

export function savedMixedComparisons(releaseId: string, signal: AbortSignal) {
  return request<Awaited<ReturnType<typeof listSavedMixedComparisons>>>(
    `/api/knowledge/mixed-composition-comparisons?${new URLSearchParams({ releaseId })}`, { signal },
  );
}

export function openSavedMixedComparison(id: string) {
  return request<SavedMixedCompositionComparison>(`/api/knowledge/mixed-composition-comparisons?${new URLSearchParams({ id })}`, {});
}

export function replaySavedMixedComparisonRun(id: string) {
  return request<Awaited<ReturnType<typeof replaySavedMixedComparison>>>(
    `/api/knowledge/mixed-composition-comparisons?${new URLSearchParams({ id, replay: "true" })}`, {},
  );
}

export function runReleaseInference(id: string) {
  return request<ToyInference>(`/api/knowledge/releases/${id}/inference`, {});
}

export function compareReleaseInference(query: URLSearchParams, signal?: AbortSignal) {
  const scientific = new URLSearchParams(query);
  scientific.set("format", "scientific-v1");
  return request<ScientificHousingComparison>(`/api/knowledge/inference/comparison?${scientific}`, { signal });
}

export function replayHousingComparison(inputs: ScientificHousingComparison["inputs"]) {
  return request<ScientificHousingComparison>("/api/knowledge/inference/comparison/replay", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(inputs),
  });
}

export const scenarioLabels: Record<HousingEvidenceScenario, string> = {
  supply: "Supply only", financing: "Financing only", both: "Both observations",
};

export function getModelComparisonOverview(signal: AbortSignal) {
  return request<HousingModelComparisonOverview>("/api/knowledge/inference/model-comparison", { signal });
}

export function getModelSensitivity(query: URLSearchParams, signal: AbortSignal) {
  const scientificQuery = new URLSearchParams(query);
  scientificQuery.set("format", "scientific-v1");
  return request<ScientificModelSensitivity>(`/api/knowledge/inference/sensitivity?${scientificQuery}`, { signal });
}

export function getHousingInformationGain(signal: AbortSignal) {
  return request<HousingInformationGain>("/api/knowledge/inference/information-gain", { signal });
}

export async function getHousingFollowUp(kind: "financing" | "supply", signal: AbortSignal) {
  try {
    const path = kind === "supply" ? "follow-up/supply" : "follow-up";
    return await request<HousingFollowUp>(`/api/knowledge/inference/information-gain/${path}`, { signal });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return undefined;
    throw error;
  }
}

export function selectedRevision(graph: Graph, saved: SavedRevision) {
  if (saved.type === "claim") return graph.claims.find((claim) => claim.id === saved.id)?.revision;
  const definition = graph.entities.find((entity) => entity.id === saved.id)?.definition;
  return definition?.id === saved.definitionId ? definition.revision : undefined;
}

export function membershipUpdate(graph: Graph, change: SavedRevision | {
  type: "remove"; record: RecordRef; source: string; rationale: string;
}) {
  const removed = change.type === "remove" ? change.record : undefined;
  const membership = frameworkMembership(graph);
  const definitions = membership.definitions.filter(({ entityId }) => removed?.type !== "entity" || entityId !== removed.id)
    .map((member) => change.type === "entity" && change.id === member.entityId ? {
      ...member, revision: change.revision, role: change.scientificStatus === "retired" ? "references" as const : member.role,
    } : member);
  const claims = membership.claims.filter(({ claimId }) => removed?.type !== "claim" || claimId !== removed.id)
    .map((member) => change.type === "claim" && change.id === member.claimId ? { ...member, revision: change.revision } : member);
  if (change.type === "entity" && change.previous === undefined) {
    definitions.push({ entityId: change.id, definitionId: change.definitionId, revision: change.revision, role: "adopts" });
  }
  if (change.type === "claim" && change.previous === undefined) {
    claims.push({ claimId: change.id, revision: change.revision, role: "proposes" });
  }
  return {
    ...membership,
    source: change.source,
    rationale: change.rationale,
    definitions,
    claims,
    claimLinks: membership.claimLinks.filter(({ fromClaimId, toClaimId }) =>
      removed?.type !== "claim" || (fromClaimId !== removed.id && toClaimId !== removed.id)),
  };
}
