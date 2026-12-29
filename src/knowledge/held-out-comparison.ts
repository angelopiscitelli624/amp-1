import "server-only";

import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import type { ArtifactLocation } from "./compiler-types";
import { readReleasePin } from "./comparison-inputs";
import {
  comparisonUncertainty, comparisonUncertaintyInput, hasRecordedUncertainty, varianceComponent, type ComparisonUncertainty,
} from "./comparison-uncertainty";
import type { DatasetEvidence } from "./dataset-evidence-types";
import { ExecutionError, type ExecutionDiagnostic } from "./execution-diagnostics";
import { completeMeasurementCoverageIssue, measurementObservationIssue } from "./gaussian-observations";
import { compileGaussianPoisson, prepareGaussianPoissonConditioning } from "./gaussian-poisson-composition";
import { datasetEvidencePin, gaussianLogDensity, gaussianMeasurementVariableId, type RecordedExecution } from "./inference-engine";
import { preparePoissonConditioning } from "./poisson-inference";
import type { PoissonRelease } from "./poisson-types";
import { type ReleasePin, type ScientificRelease } from "./release-types";
import { getPinnedRelease, getRelease } from "./releases";
import { prepareStructuralConditioning } from "./structural-inference";
import type { GaussianMeasurement } from "./structural-model-types";
import type { ReleasedMeasurementModelPin } from "./measurement-model-types";
import { observationCoverageIssue, readReferencePeriod, samePopulation } from "./variable-contract";
import { checkFields, KnowledgeWriteError, object, string, uuid } from "./write-input";

export const heldOutComparisonKind = "held-out-predictive-comparison";

type Candidate = ReturnType<typeof readCandidate>;
const pairedGroupMethod = "paired-group-total-standard-error-v1";
type GroupedValidation = { kind: "grouped-geography"; samplingRationale?: string };
export type HeldOutPlan = {
  forecastCutoff: string;
  holdoutEvidenceIds: string[];
  numerator: Candidate;
  denominator: Candidate;
  validation?: GroupedValidation;
};
type PredictiveUncertainty =
  | { conditionalCountVariance: number; coefficientVariance: number; measurementVariance: number; predictorVariance?: number }
  | { propagatedVariance: number; coefficientVariance: null; measurementVariance: number };
type ScoredPrediction = {
  status: "scored";
  logScore: number;
  mean: number;
  variance: number;
  uncertainty: PredictiveUncertainty;
};
type Prediction = (ScoredPrediction | {
  status: "missing" | "failed";
  diagnostic: ExecutionDiagnostic;
}) & { uncertaintyReport?: ComparisonUncertainty };

function evidenceIds(input: Record<string, unknown>, key: string) {
  const ids = input[key];
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 64) {
    throw new KnowledgeWriteError(400, `Supply 1 to 64 ordered IDs in ${key}.`);
  }
  const parsed = ids.map((id) => uuid({ id }, "id"));
  if (new Set(parsed).size !== parsed.length) throw new KnowledgeWriteError(400, `${key} must be distinct.`);
  return parsed;
}

function readCandidateReleasePin(value: unknown) {
  const pin = object(value);
  checkFields(pin, ["id", "snapshotSha256"], "Release pin");
  return readReleasePin(pin);
}

function readCandidate(value: unknown) {
  const input = object(value);
  checkFields(input, ["release", "preOutcomeRelease", "trainingEvidenceIds", "gaussianConditioningEvidenceIds", "availabilityRationale"],
    "Holdout candidate");
  return {
    release: readCandidateReleasePin(input.release),
    ...(input.preOutcomeRelease !== undefined && { preOutcomeRelease: readCandidateReleasePin(input.preOutcomeRelease) }),
    availabilityRationale: string(input, "availabilityRationale", 2000),
    ...(input.trainingEvidenceIds !== undefined && { trainingEvidenceIds: evidenceIds(input, "trainingEvidenceIds") }),
    ...(input.gaussianConditioningEvidenceIds !== undefined && {
      gaussianConditioningEvidenceIds: evidenceIds(input, "gaussianConditioningEvidenceIds"),
    }),
  };
}

function reject(message: string): never {
  throw new KnowledgeWriteError(422, message);
}

function verifyPreOutcomeCandidate(
  frozen: ScientificRelease, evaluation: ScientificRelease, candidate: Candidate, holdoutIds: string[], forecastCutoff: string,
) {
  const before = frozen.snapshot;
  const after = evaluation.snapshot;
  const standaloneGaussian = (snapshot: typeof before) => snapshot.structuralModel && !snapshot.composition &&
    !snapshot.poissonModel && !snapshot.ordinalMeasurement && !snapshot.ordinalMeasurements;
  if (!standaloneGaussian(before) || !standaloneGaussian(after) ||
      frozen.domainId !== evaluation.domainId || frozen.frameworkId !== evaluation.frameworkId || frozen.version >= evaluation.version) {
    reject("A pre-outcome pin must identify an earlier standalone linear-Gaussian release in the evaluation release's framework.");
  }
  if (!isDeepStrictEqual(before.structuralModel, after.structuralModel)) {
    reject("The evaluation release changed the frozen structural model.");
  }
  if (!isDeepStrictEqual(before.gaussianMeasurement, after.gaussianMeasurement) ||
      !isDeepStrictEqual(before.gaussianMeasurements, after.gaussianMeasurements)) {
    reject("The evaluation release changed the frozen measurement models.");
  }
  if (!isDeepStrictEqual(before.trainingEvidence ?? [], after.trainingEvidence ?? [])) {
    reject("The evaluation release changed the frozen model-fitting evidence.");
  }
  const frozenEvidence = before.structuralEvidence ?? [];
  if (!isDeepStrictEqual(candidate.trainingEvidenceIds, frozenEvidence.map(({ id }) => id))) {
    reject("The ordered conditioning evidence must match the frozen release evidence.");
  }
  const holdout = new Set(holdoutIds);
  const evaluationEvidence = after.structuralEvidence ?? [];
  const outcomes = evaluationEvidence.filter(({ id }) => holdout.has(id));
  if (frozenEvidence.some(({ id }) => holdout.has(id)) ||
      outcomes.length !== holdout.size ||
      !isDeepStrictEqual(evaluationEvidence.filter(({ id }) => !holdout.has(id)), frozenEvidence)) {
    reject("The evaluation release must preserve the frozen conditioning evidence and add only the selected holdout evidence.");
  }
  if (before.trainingEvidence?.some((record) => outcomes.some((outcome) =>
    outcome.id === record.id || sharesSourceCell(outcome, record)))) {
    reject("The frozen model-fitting evidence must be independent of holdout outcome inputs.");
  }
  const registration = before.holdoutRegistration;
  if (registration) {
    if (forecastCutoff !== registration.forecastCutoff) reject("Use the registered forecast cutoff.");
    const byId = new Map(outcomes.map(({ id, observation: { rowKey, coverage } }) => [id, { rowKey, coverage }]));
    if (!isDeepStrictEqual(holdoutIds.map((id) => byId.get(id)), registration.outcomes)) {
      reject("Use the registered holdout cohort in its recorded order and coverage.");
    }
  }
}

function poissonHoldout({ rows, measurement }: PoissonRelease) {
  const records = rows.filter(({ role }) => role === "holdout").map(({ count }) => count);
  const protocol = { kind: "direct-count", version: measurement.measurementModel.specificationVersion,
    target: measurement.target, unit: measurement.unit, assumptions: measurement.assumptions };
  return { records, measurements: records.map(() => protocol) };
}

type GaussianChannel = GaussianMeasurement & { source?: ArtifactLocation; measurementModel?: ReleasedMeasurementModelPin };

function gaussianHoldoutChannel<Channel extends GaussianChannel>(channels: Channel[], record: DatasetEvidence) {
  const matching = channels.filter((channel) => !measurementObservationIssue(channel, record));
  if (matching.length === 1 && matching[0].coverage && !matching[0].coverage.mapping) return matching[0];
}

export function gaussianHoldoutProtocol({ source, measurementModel, loading = 1, intercept = 0, ...channel }: GaussianChannel) {
  return { ...channel, loading, intercept, specificationVersion: (source?.measurementModel ?? measurementModel)?.specificationVersion ?? 1 };
}

type HoldoutEvidenceOption = ReturnType<typeof evidenceOption>;
type HoldoutPartner = ReleasePin & {
  title: string; version: number; frameworkName: string; holdout: HoldoutEvidenceOption[]; training?: HoldoutEvidenceOption[];
};
type HoldoutSnapshot = Pick<ScientificRelease["snapshot"], "poissonModel" | "structuralEvidence" | "gaussianMeasurement" | "gaussianMeasurements">;

function evidenceOption({ id, observation, transformation }: DatasetEvidence) {
  return { id, label: transformation.label, rowKey: observation.rowKey, unit: observation.unit, value: observation.value,
    period: observation.coverage?.referencePeriod };
}

function gaussianOptions(snapshot: HoldoutSnapshot) {
  const channels = snapshot.gaussianMeasurements ?? (snapshot.gaussianMeasurement ? [snapshot.gaussianMeasurement] : []);
  const records = (snapshot.structuralEvidence ?? []).filter(({ observation }) => observation.coverage);
  const holdout = new Map(records.flatMap((record) => {
    const channel = gaussianHoldoutChannel(channels, record);
    return channel ? [[record.id, { pin: datasetEvidencePin(record), measurement: gaussianHoldoutProtocol(channel) }] as const] : [];
  }));
  return { holdout, training: records.filter((record) => channels.some((channel) => !measurementObservationIssue(channel, record))) };
}

export async function getHeldOutComparisonOptions(client: Pick<PoolClient, "query">, id: string) {
  const selected = await getRelease(client, id);
  const { snapshot } = selected;
  const composed = snapshot.composition?.version === 5 ? await compileGaussianPoisson(client, selected) : undefined;
  const domainId = composed?.resolved.targetDomainId ?? selected.domainId;
  const poisson = composed ? { records: [composed.resolved.row.count], measurements: [] }
    : snapshot.poissonModel && poissonHoldout(snapshot.poissonModel);
  const gaussian = !poisson && snapshot.structuralModel && !snapshot.ordinalMeasurement && !snapshot.ordinalMeasurements
    ? gaussianOptions(snapshot) : undefined;
  const sharedIds = poisson?.records.map(({ id }) => id) ?? [...(gaussian?.holdout.keys() ?? [])];
  const releases: HoldoutPartner[] = [];
  const training = gaussian?.training.map(evidenceOption) ?? [];
  const conditioning = composed && composed.model.evidence.filter((record) => {
    const outcome = composed.resolved.row.count;
    if (outcome.id === record.id || sharesSourceCell(outcome, record)) return false;
    const channels = composed.resolved.gaussian.gaussianMeasurements ??
      (composed.resolved.gaussian.gaussianMeasurement ? [composed.resolved.gaussian.gaussianMeasurement] : []);
    const matches = channels.filter((channel) => !measurementObservationIssue(channel, record));
    return matches.length === 1 && !completeMeasurementCoverageIssue(matches[0], record);
  }).map((record) => ({ ...evidenceOption(record), collectionEnd: record.observation.collectionPeriod?.end }));
  if (!sharedIds.length) return { releases, training };
  const { rows } = await client.query<Omit<HoldoutPartner, "holdout" | "training"> & { snapshot: HoldoutSnapshot }>(
    `select id, title, version, snapshot_sha256 as "snapshotSha256", snapshot #>> '{framework,name}' as "frameworkName",
       case when $3::boolean then jsonb_build_object('poissonModel', snapshot -> 'poissonModel')
       else jsonb_build_object('structuralEvidence', snapshot -> 'structuralEvidence',
         'gaussianMeasurement', snapshot -> 'gaussianMeasurement', 'gaussianMeasurements', snapshot -> 'gaussianMeasurements') end as snapshot
     from scientific_knowledge.releases
     where domain_id = $1 and id <> $2 and snapshot_format = 1 and (
       ($3::boolean and snapshot ? 'poissonModel' and exists (
         select 1 from jsonb_array_elements(snapshot #> '{poissonModel,rows}') as item
         where item ->> 'role' = 'holdout' and item #>> '{count,id}' = any($4::text[])
       )) or
       (not $3::boolean and snapshot ? 'structuralModel' and not (snapshot ?| array['ordinalMeasurement', 'ordinalMeasurements'])
         and exists (select 1 from jsonb_array_elements(snapshot -> 'structuralEvidence') as record where record ->> 'id' = any($4::text[])))
     )
     order by "frameworkName", version desc, id`, [domainId, id, Boolean(poisson), sharedIds],
  );
  for (const { snapshot: candidate, ...release } of rows) {
    if (poisson && candidate.poissonModel) {
      if (composed) {
        if (!matchedBaselineIssue(composed.resolved, candidate.poissonModel)) {
          releases.push({ ...release, holdout: poisson.records.map(evidenceOption) });
        }
        continue;
      }
      const other = poissonHoldout(candidate.poissonModel);
      if (isDeepStrictEqual(poisson.records.map(datasetEvidencePin), other.records.map(datasetEvidencePin)) &&
          isDeepStrictEqual(poisson.measurements, other.measurements)) {
        releases.push({ ...release, holdout: poisson.records.map(evidenceOption) });
      }
    } else if (gaussian) {
      const other = gaussianOptions(candidate);
      const holdout = other.training.filter(({ id }) => other.holdout.has(id) && isDeepStrictEqual(gaussian.holdout.get(id), other.holdout.get(id)));
      if (holdout.length) releases.push({ ...release, holdout: holdout.map(evidenceOption), training: other.training.map(evidenceOption) });
    }
  }
  return { releases, training, ...(conditioning && { conditioning }) };
}

function predictPoisson(release: ScientificRelease, candidate: Candidate, replay?: RecordedExecution, selectedHoldout?: string) {
  if (candidate.trainingEvidenceIds) reject("Poisson uses the training assignment frozen in its release.");
  const { compiled, execution } = preparePoissonConditioning(release, new URLSearchParams(), replay, selectedHoldout);
  const rows = compiled.model.specification.rows.filter(({ role, count }) => !selectedHoldout || role === "training" || count.id === selectedHoldout);
  const training = rows.filter(({ role }) => role === "training").map(({ count }) => count);
  const { records: holdout, measurements } = poissonHoldout({ ...compiled.model.specification, rows });
  const predictors = rows.flatMap(({ exposure, covariate }) => [exposure, ...(covariate ? [covariate] : [])]);
  return {
    measure: "mass" as const, training, holdout, predictors, measurements,
    request: execution.request,
    score() {
      const run = execution.run();
      const predictions = new Map<string, ScoredPrediction>(run.output.heldOut.predictions.map((row) => [
        row.countEvidenceId, { status: "scored", logScore: row.logPredictiveMass, mean: row.mean, variance: row.variance,
          uncertainty: { conditionalCountVariance: row.conditionalCountVariance, coefficientVariance: row.coefficientVariance,
            measurementVariance: run.output.uncertainty.measurementVariance } },
      ]));
      return { predictions, diagnostics: run.diagnostics };
    },
  };
}

type GaussianPoisson = Awaited<ReturnType<typeof compileGaussianPoisson>>;

function trainingRows(model: PoissonRelease) {
  return model.rows.filter(({ role }) => role === "training");
}

function matchedBaselineIssue({ poisson, row }: GaussianPoisson["resolved"], baseline: PoissonRelease) {
  if (baseline.covariate) return "Select a standalone intercept-only Poisson baseline.";
  if (!isDeepStrictEqual(poisson.specification.measurement, baseline.measurement)) {
    return "Both predictions must use the same direct-count measurement revision.";
  }
  const matched = baseline.rows.find(({ role, count }) => role === "holdout" && count.id === row.count.id);
  if (!matched || !isDeepStrictEqual(datasetEvidencePin(matched.count), datasetEvidencePin(row.count))) {
    return "The Poisson baseline must pin the composition's held-out count.";
  }
  if (!isDeepStrictEqual(datasetEvidencePin(matched.exposure), datasetEvidencePin(row.exposure))) {
    return "Both predictions must use the same held-out exposure pin.";
  }
  const trainingPins = (model: PoissonRelease) => trainingRows(model).map(({ count, exposure }) =>
    [datasetEvidencePin(count), datasetEvidencePin(exposure)] as const).sort(([a], [b]) => a.id.localeCompare(b.id));
  if (!isDeepStrictEqual(trainingPins(poisson.specification), trainingPins(baseline))) {
    return "Both releases must pin the same training counts and exposures.";
  }
}

function predictComposedCount(compiled: GaussianPoisson, candidate: Candidate, replay?: RecordedExecution) {
  const { resolved } = compiled;
  const training = trainingRows(resolved.poisson.specification);
  const { evidence, bindings, execution } = prepareGaussianPoissonConditioning(compiled, candidate.gaussianConditioningEvidenceIds ?? [], replay);
  return {
    measure: "mass" as const,
    holdout: [resolved.row.count],
    training: [...training.flatMap(({ count, exposure, covariate }) => [count, exposure, covariate!]), ...evidence],
    predictors: [resolved.row.exposure],
    measurements: poissonHoldout({ ...resolved.poisson.specification, rows: [resolved.row] }).measurements,
    gaussianBindings: bindings,
    request: execution.request,
    score() {
      const run = execution.run();
      const { countEvidenceId, logPredictiveMass, mean, variance, conditionalCountVariance, coefficientVariance, predictorVariance } =
        run.output.prediction;
      return { predictions: new Map<string, ScoredPrediction>([[countEvidenceId, {
        status: "scored", logScore: logPredictiveMass, mean, variance,
        uncertainty: { conditionalCountVariance, coefficientVariance, predictorVariance, measurementVariance: 0 },
      }]]), diagnostics: run.diagnostics };
    },
  };
}

function predictGaussian(release: ScientificRelease, candidate: Candidate, holdoutIds: string[], replay?: RecordedExecution) {
  if (!candidate.trainingEvidenceIds) reject("Linear-Gaussian candidates require ordered training evidence IDs.");
  const { compiled, evidence: training, execution } = prepareStructuralConditioning(release, candidate.trainingEvidenceIds, replay);
  const records = new Map(compiled.structuralEvidence?.map((record) => [record.id, record]));
  const holdout = holdoutIds.map((id) => records.get(id) ?? reject(`Holdout evidence ${id} must be pinned in both releases.`));
  const channels = compiled.gaussianMeasurements ?? (compiled.gaussianMeasurement ? [compiled.gaussianMeasurement] : []);
  const measurements = holdout.map((record) => gaussianHoldoutChannel(channels, record) ??
    reject(`Holdout evidence ${record.id} requires one Gaussian measurement channel with exact coverage.`));
  return {
    measure: "density" as const, training, holdout, predictors: [],
    measurements: measurements.map(gaussianHoldoutProtocol),
    request: execution.request,
    score() {
      const run = execution.run();
      const { entityIds, mean, covariance } = run.output.posterior;
      const predictions = new Map<string, ScoredPrediction>();
      for (const [i, record] of holdout.entries()) {
        const { intercept = 0, loading = 1, variance: measurementVariance } = measurements[i];
        const index = entityIds.indexOf(gaussianMeasurementVariableId(measurements[i]));
        if (index < 0) continue;
        const expected = intercept + loading * mean[index];
        const propagatedVariance = (loading * Math.sqrt(covariance[index][index])) ** 2;
        const variance = propagatedVariance + measurementVariance;
        const logScore = gaussianLogDensity((record.observation.value - expected) / Math.sqrt(variance), variance);
        predictions.set(record.id, { status: "scored", logScore, mean: expected, variance,
          uncertainty: { propagatedVariance, measurementVariance, coefficientVariance: null } });
      }
      return { predictions, diagnostics: run.diagnostics };
    },
  };
}

export type HeldOutComparison = Awaited<ReturnType<typeof compareHeldOut>>;

type PreparedCandidate = ReturnType<typeof predictPoisson> | ReturnType<typeof predictGaussian> | ReturnType<typeof predictComposedCount>;

function scoreCandidate(candidate: PreparedCandidate) {
  let numericalFailure: ExecutionDiagnostic | undefined;
  let predictions = new Map<string, ScoredPrediction>();
  let diagnostics: ExecutionDiagnostic[] = [];
  try {
    ({ predictions, diagnostics } = candidate.score());
  } catch (error) {
    if (!(error instanceof ExecutionError) || error.diagnostic.stage !== "numerical") throw error;
    numericalFailure = error.diagnostic;
    diagnostics = [numericalFailure];
  }
  const rows = candidate.holdout.map(({ id }): Prediction => {
    const prediction = predictions.get(id);
    if (prediction && [prediction.logScore, prediction.mean, prediction.variance].every(Number.isFinite)) return prediction;
    return {
      status: numericalFailure || prediction ? "failed" : "missing",
      diagnostic: numericalFailure ?? {
        stage: prediction ? "numerical" : "evidence",
        severity: "error", evidenceId: id,
        code: prediction ? "non-finite-holdout-prediction" : "missing-holdout-prediction",
        message: prediction ? "The holdout prediction has non-finite moments or log score." : "The execution did not supply a prediction for this outcome.",
      },
    };
  });
  const total = rows.reduce((sum, row) => row.status === "scored" ? sum + row.logScore : NaN, 0);
  return { rows, total: Number.isFinite(total) ? total : null, diagnostics };
}

function sharesSourceCell(left: DatasetEvidence, right: DatasetEvidence) {
  return (left.dataset.id === right.dataset.id || left.dataset.sourceSha256 === right.dataset.sourceSha256) &&
    left.sourceCells.some((cell) => right.sourceCells.some((other) =>
      cell.rowKey === other.rowKey && cell.columnKey === other.columnKey));
}

function readGroupedValidation(value: unknown): GroupedValidation {
  const design = object(value);
  checkFields(design, ["kind", "samplingRationale"], "Grouped holdout design");
  if (design.kind !== "grouped-geography") {
    throw new KnowledgeWriteError(400, "The supported grouped holdout design groups outcomes by geography.");
  }
  return { kind: design.kind,
    ...(design.samplingRationale !== undefined && { samplingRationale: string(design, "samplingRationale", 2000) }) };
}

function groupHoldout(holdout: DatasetEvidence[], design: GroupedValidation) {
  const byGeography = new Map<string, { geography: NonNullable<DatasetEvidence["observation"]["coverage"]>["geography"];
    outcomes: DatasetEvidence[] }>();
  for (const outcome of holdout) {
    // Matched holdout validation has already checked the coverage and common geography namespace.
    const { geography } = outcome.observation.coverage!;
    const group = byGeography.get(geography.code);
    if (group) group.outcomes.push(outcome);
    else byGeography.set(geography.code, { geography, outcomes: [outcome] });
  }
  const groups = [...byGeography.values()];
  const protocol = {
    kind: design.kind,
    method: design.samplingRationale ? pairedGroupMethod : "descriptive-only" as const,
    groups: groups.map(({ geography, outcomes }) => ({ geography, evidenceIds: outcomes.map(({ id }) => id) })),
  };
  const schedule = (outcomes: DatasetEvidence[]) => outcomes.map(({ observation }) => {
    const { start, end } = observation.coverage!.referencePeriod;
    return `${start}/${end}`;
  }).sort();
  const firstSchedule = schedule(groups[0].outcomes);
  const overlaps = groups.some(({ outcomes }, index) => groups.slice(0, index).some((previous) =>
    outcomes.some((outcome) => previous.outcomes.some((other) => sharesSourceCell(outcome, other)))));
  const limitation = !design.samplingRationale ? "No rationale for independent, exchangeable geographic groups was recorded." :
    groups.length < 2 ? "At least two geographic groups are required to estimate evaluation-sample variability." :
    groups.some(({ outcomes }) => !isDeepStrictEqual(schedule(outcomes), firstSchedule)) ?
      "Geographic groups must cover the same outcome periods to estimate uncertainty for the paired total." :
    overlaps ? "Some geographic groups share identifiable outcome source cells." : undefined;
  return { protocol, limitation };
}

function evaluateGroups(design: ReturnType<typeof groupHoldout>, rows: { evidenceId: string; difference: number | null }[],
  total: number | null) {
  const byEvidence = new Map(rows.map(({ evidenceId, difference }) => [evidenceId, difference]));
  const groups = design.protocol.groups.map(({ geography, evidenceIds }) => {
    const values = evidenceIds.map((id) => byEvidence.get(id));
    const sum = values.reduce<number>((total, value) => total + (value ?? NaN), 0);
    return { geography, evidenceIds, pairedRowCount: values.filter((value) => Number.isFinite(value)).length,
      difference: Number.isFinite(sum) ? sum : null };
  });
  const unavailable = (reason: string) => ({
    groups, evaluationSampling: { status: "unavailable" as const, reason },
  });
  if (total === null || groups.some(({ difference }) => difference === null)) {
    return unavailable("A finite paired difference is required for every group and for the full holdout.");
  }
  if (design.limitation) return unavailable(design.limitation);

  // Use one paired total per group. Dependence within a group is retained in that total.
  const count = groups.length;
  const origin = groups[0].difference!;
  const centered = groups.map(({ difference }) => difference! - origin);
  const mean = centered.reduce((sum, value) => sum + value / count, 0);
  const standardError = Math.hypot(...centered.map((value) => value - mean)) * Math.sqrt(count / (count - 1));
  const variance = standardError ** 2;
  if (!Number.isFinite(variance) || (variance === 0 && standardError !== 0)) {
    return unavailable("The paired group variance is outside the supported numeric range.");
  }
  return {
    groups, standardError,
    evaluationSampling: {
      status: "quantified" as const, basis: "approximate-under-model" as const,
      rationale: "Sampling variability of the paired total for the same number of independent, exchangeable geographic groups, conditional on the frozen candidate executions and common reporting periods.",
      quantities: [{ kind: "variance" as const, value: variance, unit: "(log-score units)²" },
        { kind: "record-reference" as const, pointer: "/validation/standardError", representation: "paired total standard error" }],
    },
  };
}

function predictionUncertainty(prediction: Prediction, unit: string) {
  if (prediction.status !== "scored") {
    return comparisonUncertainty("held-out-prediction", {}, prediction.diagnostic.message);
  }
  const { uncertainty, variance } = prediction;
  const poisson = "conditionalCountVariance" in uncertainty;
  return comparisonUncertainty("held-out-prediction", {
    measurement: varianceComponent(uncertainty.measurementVariance, unit, "assumed",
      poisson ? "The direct-count channel assumes exact reporting." : "The released Gaussian channel specifies its measurement variance."),
    predictive: varianceComponent(variance, unit, poisson ? "approximate-under-model" : "exact-under-model",
      "Total within-release predictive variance, including the reported numeric components."),
    ...(poisson ? {
      process: varianceComponent(uncertainty.conditionalCountVariance, unit, "approximate-under-model",
        "Expected conditional Poisson count variance under the coefficient posterior."),
      parameter: varianceComponent(uncertainty.coefficientVariance, unit, "approximate-under-model",
        "Variance of the conditional count mean across the coefficient posterior, computed by quadrature."),
      posterior: uncertainty.predictorVariance === undefined
        ? { status: "unavailable", reason: "Posterior uncertainty enters through the reported coefficient variance." }
        : varianceComponent(uncertainty.predictorVariance, unit, "approximate-under-model",
          "Expected variance of the conditional count mean due to the Gaussian predictor at fixed coefficients."),
    } : {
      posterior: varianceComponent(uncertainty.propagatedVariance, unit, "exact-under-model",
        "Posterior variance of the modeled state projected onto the observation scale."),
      process: { status: "unavailable", reason: "Structural disturbance variation is included in the projected posterior variance." },
      parameter: { status: "unavailable", reason: "This Gaussian execution conditions on fixed model coefficients." },
    }),
  });
}

export async function compareHeldOut(client: Pick<PoolClient, "query">, value: unknown, replay = false) {
  const input = object(value);
  if (replay) {
    checkFields(input, ["kind", "version", "plan", "protocol", "executions", "uncertaintyVersion"], "Holdout comparison inputs");
    if (input.kind !== heldOutComparisonKind || (input.version !== 1 && input.version !== 2 && input.version !== 3)) {
      reject("Holdout comparison replay requires version 1, 2 or 3 holdout inputs.");
    }
  }
  const reportUncertainty = !replay || hasRecordedUncertainty(input);
  const plan = replay ? object(input.plan) : input;
  checkFields(plan, ["forecastCutoff", "holdoutEvidenceIds", "numerator", "denominator", "validation"], "Holdout plan");
  const validation = plan.validation === undefined ? undefined : readGroupedValidation(plan.validation);
  const forecastCutoff = readReferencePeriod({ start: plan.forecastCutoff, end: plan.forecastCutoff }, "Forecast cutoff").end;
  const holdoutEvidenceIds = evidenceIds(plan, "holdoutEvidenceIds");
  const numerator = readCandidate(plan.numerator);
  const denominator = readCandidate(plan.denominator);
  if (numerator.release.id === denominator.release.id) {
    throw new KnowledgeWriteError(400, "Specify two distinct release IDs.");
  }
  const executions = replay ? object(input.executions) : undefined;
  const [leftRelease, rightRelease] = await Promise.all([
    getPinnedRelease(client, numerator.release), getPinnedRelease(client, denominator.release),
  ]);
  if (numerator.preOutcomeRelease || denominator.preOutcomeRelease) {
    if (!numerator.preOutcomeRelease || !denominator.preOutcomeRelease) reject("Supply a pre-outcome release pin for both candidates.");
    const [leftFrozen, rightFrozen] = await Promise.all([
      getPinnedRelease(client, numerator.preOutcomeRelease), getPinnedRelease(client, denominator.preOutcomeRelease),
    ]);
    if (!isDeepStrictEqual(leftFrozen.snapshot.holdoutRegistration, rightFrozen.snapshot.holdoutRegistration)) {
      reject("Both frozen releases must share the same holdout registration.");
    }
    verifyPreOutcomeCandidate(leftFrozen, leftRelease, numerator, holdoutEvidenceIds, forecastCutoff);
    verifyPreOutcomeCandidate(rightFrozen, rightRelease, denominator, holdoutEvidenceIds, forecastCutoff);
  }
  const composed = leftRelease.snapshot.composition?.version === 5 ? await compileGaussianPoisson(client, leftRelease) : undefined;
  const version = composed ? 3 : validation ? 2 : 1;
  if (replay && (input.version !== version || (version !== 1 && !reportUncertainty))) {
    reject("The recorded holdout version, validation design, or uncertainty version is incompatible with the candidate releases.");
  }
  if (denominator.gaussianConditioningEvidenceIds || (!composed && numerator.gaussianConditioningEvidenceIds)) {
    reject("Gaussian conditioning evidence is only supported for a version 5 composition in the first release.");
  }
  if ((composed?.resolved.targetDomainId ?? leftRelease.domainId) !== rightRelease.domainId) {
    reject(composed ? "Holdout candidates must share an outcome domain." : "Holdout candidates must share a domain.");
  }
  const selectedHoldout = composed?.resolved.row.count.id;
  if (composed) {
    if (validation || numerator.trainingEvidenceIds || denominator.trainingEvidenceIds ||
        !rightRelease.snapshot.poissonModel || holdoutEvidenceIds.length !== 1 || holdoutEvidenceIds[0] !== selectedHoldout) {
      reject("Compare the composition's single held-out count with a standalone intercept-only Poisson baseline using frozen training assignments.");
    }
    const issue = matchedBaselineIssue(composed.resolved, rightRelease.snapshot.poissonModel);
    if (issue) reject(issue);
  }
  const prepare = (release: ScientificRelease, candidate: Candidate, key: "numerator" | "denominator") => {
    const request = executions && object(executions[key]);
    if (release.snapshot.poissonModel) return predictPoisson(release, candidate, request, selectedHoldout);
    if (release.snapshot.structuralModel) return predictGaussian(release, candidate, holdoutEvidenceIds, request);
    return reject("Holdout comparison supports Poisson and linear-Gaussian releases.");
  };
  const mixed = composed && predictComposedCount(composed, numerator, executions && object(executions.numerator));
  const left = mixed ?? prepare(leftRelease, numerator, "numerator");
  const right = prepare(rightRelease, denominator, "denominator");
  if (left.measure !== right.measure) reject("Holdout candidates must use the same predictive score kind.");
  const holdout = left.holdout.map(datasetEvidencePin);
  if (!isDeepStrictEqual(holdout.map(({ id }) => id), holdoutEvidenceIds) ||
      !isDeepStrictEqual(holdout, right.holdout.map(datasetEvidencePin)) ||
      !isDeepStrictEqual(left.measurements, right.measurements)) {
    reject("Holdout candidates must share ordered outcome pins and measurement semantics.");
  }
  const first = holdout[0];
  const scope = first.observation.coverage;
  if (!scope || holdout.some(({ target, observation: { coverage, unit } }) => !coverage ||
      coverage.referencePeriod.start <= forecastCutoff || !isDeepStrictEqual(target, first.target) ||
      unit !== first.observation.unit || !samePopulation(coverage.population, scope.population) ||
      coverage.geography.namespace !== scope.geography.namespace || coverage.temporalResolution !== scope.temporalResolution)) {
    reject("Holdout outcomes must share a target, units, population, geography namespace, and reporting resolution and follow the cutoff.");
  }
  if (holdout.some(({ observation: { coverage } }, index) => coverage && holdout.slice(0, index).some(({ observation }) =>
    !observationCoverageIssue(coverage, observation.coverage)))) {
    reject("Score each holdout outcome coverage once.");
  }
  for (const candidate of [left, right]) {
    const leakage = [...candidate.training, ...candidate.predictors].some((record) =>
      left.holdout.some((outcome) => outcome.id === record.id || sharesSourceCell(outcome, record)));
    if (composed && leakage) reject("Forecast inputs must not reuse a held-out outcome or its source cells.");
    if (candidate.training.some((record) => !record.observation.coverage ||
        record.observation.coverage.referencePeriod.end > forecastCutoff || (composed && !record.observation.collectionPeriod)) ||
        [...candidate.training, ...candidate.predictors].some((record) => (record.observation.collectionPeriod?.end ?? forecastCutoff) > forecastCutoff) ||
        leakage) {
      reject("Training evidence and predictors must be available at the cutoff and independent of holdout outcome inputs.");
    }
  }
  const exposure = composed?.resolved.row.exposure;
  const exposureAvailability = exposure?.observation.collectionPeriod;
  if (exposure && (!exposureAvailability || exposureAvailability.end > forecastCutoff)) {
    reject("The held-out exposure requires a recorded collection period ending by the forecast cutoff.");
  }
  const grouped = validation && groupHoldout(left.holdout, validation);
  const inputs = {
    kind: heldOutComparisonKind, version,
    plan: { forecastCutoff, holdoutEvidenceIds, numerator, denominator, ...(validation && { validation }) },
    protocol: { scoring: `sum-pointwise-log-predictive-${left.measure}` as const, implementationVersion: 1, weights: "equal",
      holdout, measurements: left.measurements, ...(grouped && { validation: grouped.protocol }),
      ...(composed && mixed && exposure && exposureAvailability && { matchedCount: {
        exposure: datasetEvidencePin(exposure), exposureAvailability,
        measurement: composed.resolved.poisson.specification.measurement.measurementModel,
        sourceAssumptions: composed.resolved.sourceAssumptions,
        assumptions: composed.model.predictionContract.assumptions,
        gaussianBindings: mixed.gaussianBindings,
      } }) },
    executions: { numerator: left.request, denominator: right.request },
    ...(reportUncertainty && comparisonUncertaintyInput),
  };
  if (replay && !isDeepStrictEqual(input, JSON.parse(JSON.stringify(inputs)))) {
    reject("Recorded holdout protocol, score implementation, or execution pins do not match.");
  }
  const leftScores = scoreCandidate(left);
  const rightScores = scoreCandidate(right);
  const rows = holdout.map((outcome, index) => {
    const numerator = leftScores.rows[index];
    const denominator = rightScores.rows[index];
    const report = (prediction: Prediction) => reportUncertainty ? {
      ...prediction, uncertaintyReport: predictionUncertainty(prediction, outcome.observation.unit),
    } : prediction;
    return { evidenceId: outcome.id, numerator: report(numerator), denominator: report(denominator),
      difference: numerator.status === "scored" && denominator.status === "scored" ? numerator.logScore - denominator.logScore : null };
  });
  const evaluatedRowCount = rows.filter(({ difference }) => difference !== null).length;
  const sum = rows.reduce((sum, row) => sum + (row.difference ?? NaN), 0);
  const difference = Number.isFinite(sum) ? sum : null;
  const groupedResults = grouped && evaluateGroups(grouped, rows, difference);
  const report = groupedResults ? comparisonUncertainty("paired-log-score-difference", {
    evaluationSampling: groupedResults.evaluationSampling,
  }) : comparisonUncertainty("paired-log-score-difference", {},
    "The protocol does not estimate uncertainty of the paired score difference across evaluation samples.");
  return { inputs, rows, evaluatedRowCount, comparison: {
    numeratorTotal: leftScores.total, denominatorTotal: rightScores.total,
    difference,
  }, ...(groupedResults && { validation: { groups: groupedResults.groups,
    ...("standardError" in groupedResults && { standardError: groupedResults.standardError }) } }),
  ...(reportUncertainty && { uncertaintyReport: report }),
  diagnostics: { numerator: leftScores.diagnostics, denominator: rightScores.diagnostics } };
}
