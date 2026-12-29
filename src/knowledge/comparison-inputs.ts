import { isDeepStrictEqual } from "node:util";
import { comparisonMetric, comparisonMetricContext, datasetMetricScope, recordMetricContext } from "./comparison-metrics";
import { comparisonUncertaintyInput } from "./comparison-uncertainty";
import type { DatasetEvidence } from "./dataset-evidence-types";
import type { BinaryMeasurementObservation } from "./measurement-types";
import { recordModelPrior, type ModelPrior } from "./model-prior";
import { releasePin, type ReleasePin } from "./release-types";
import { KnowledgeWriteError, list, sha256Fingerprint, uuid } from "./write-input";

export function replayMetricContext<Inputs extends { metricContext?: unknown }>(recorded: Record<string, unknown>, current: Inputs) {
  if (recorded.metricContext === undefined) {
    const legacy = { ...current };
    delete legacy.metricContext;
    return legacy;
  }
  const context = current.metricContext === undefined ? undefined : JSON.parse(JSON.stringify(current.metricContext));
  if (!isDeepStrictEqual(recorded.metricContext, context)) {
    throw new KnowledgeWriteError(422, "The recorded metric context does not match the supported method or pinned evidence.");
  }
  return current;
}

export const comparisonScoring = {
  binary: "binary-joint-normalized-log-probability-v1",
  gaussian: "gaussian-joint-log-density-shared-calibration-v1",
  mixed: "mixed-joint-log-density-shared-calibration-v1",
} as const;

export function readReleasePin(input: Record<string, unknown>): ReleasePin {
  return { id: uuid(input, "id"), snapshotSha256: sha256Fingerprint(input, "snapshotSha256") };
}

export const archivedComparisonKind = {
  binaryIntervention: "binary-intervention-comparison",
  structuralIntervention: "structural-intervention-comparison",
} as const;

export function recordArchivedComparisonInputs<Kind extends typeof archivedComparisonKind[keyof typeof archivedComparisonKind]>(
  kind: Kind, artifactId: string, scoring: string, releases: ReleasePin[],
) {
  return { kind, version: 1 as const, artifactId, scoring, releases: releases.map(releasePin) };
}

export function orderedArchivedModels<Model extends { release: ReleasePin }>(
  input: Record<string, unknown>, scoring: string, models: Model[],
) {
  if (input.scoring !== scoring) {
    throw new KnowledgeWriteError(422, "The scoring rule does not match the archived comparison.");
  }
  const pins = list(input, "releases", readReleasePin);
  if (pins.length !== 2 || pins[0].id === pins[1].id) {
    throw new KnowledgeWriteError(400, "Supply the two distinct release pins in the desired order.");
  }
  return pins.map((pin) => {
    const model = models.find(({ release }) => release.id === pin.id && release.snapshotSha256 === pin.snapshotSha256);
    if (!model) throw new KnowledgeWriteError(422, "The release pin does not match the archived comparison.");
    return model;
  });
}

export function recordComparisonInputs(
  scoring: typeof comparisonScoring[keyof typeof comparisonScoring],
  numerator: ReleasePin, denominator: ReleasePin, evidence: (DatasetEvidence | BinaryMeasurementObservation)[],
  modelPrior?: ModelPrior, ordinalEvidenceIds?: ReadonlySet<string>,
) {
  const binary = scoring === comparisonScoring.binary;
  const mixed = scoring === comparisonScoring.mixed;
  const scope = { evidence: evidence.map((record) => "operationalizationId" in record ? {
    kind: "binary-measurement-observation" as const, id: record.id, operationalizationId: record.operationalizationId,
    outcome: record.observedValue, coverage: null,
  } : { ...datasetMetricScope(record), channel: ordinalEvidenceIds?.has(record.id) ? "ordinal" : "gaussian" }) };
  const metricContext = comparisonMetricContext(scope, {
    procedure: "shared-evidence-model-support-v1",
    evidenceRole: "conditioning-evidence",
    predictiveValidation: "not-performed",
    eligibility: binary ? "shared-operationalizations-bound-in-both-releases" : "shared-pinned-evidence-and-matching-measurement-calibrations",
  }, {
    logEvidence: comparisonMetric(binary ? "Joint probability mass of the selected outcomes under each release, on the log scale." :
      mixed ? "Joint mixed density and mass of the selected outcomes under each release, on the log scale." :
        "Joint density of the selected outcomes under each release, on the log scale.", scoring),
    ...(binary && { evidenceProbability: comparisonMetric("Joint probability mass of the selected outcomes under each release.",
      "exponentiate-log-evidence") }),
    ...(mixed && {
      gaussianLogDensity: comparisonMetric("Marginal log density of the selected Gaussian observations under each release.",
        "gaussian-marginal-log-density"),
      ordinalLogProbabilityGivenGaussian: comparisonMetric("Joint log probability of the ordinal responses conditional on the Gaussian observations under each release.",
        "conditional-ordinal-log-probability"),
    }),
    logBayesFactor: comparisonMetric("Log relative evidence for the numerator release versus the denominator release on the shared observations.",
      "subtract-log-marginal-evidence"),
    bayesFactor: comparisonMetric("Relative evidence for the numerator release versus the denominator release on the shared observations.",
      "exponentiate-log-bayes-factor"),
    modelPosteriors: comparisonMetric("Posterior probability of each release within the recorded pair and model priors.",
      "normalize-model-prior-weighted-marginal-evidence"),
  });
  return recordMetricContext({
    version: 1 as const,
    scoring,
    releases: {
      numerator: releasePin(numerator),
      denominator: releasePin(denominator),
    },
    evidenceIds: evidence.map(({ id }) => id),
    modelPrior: recordModelPrior(numerator.id, denominator.id, modelPrior),
    ...comparisonUncertaintyInput,
  }, metricContext);
}
