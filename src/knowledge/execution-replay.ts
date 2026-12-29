import "server-only";

import type { PoolClient } from "pg";
import { readReleasePin } from "./comparison-inputs";
import { replayCalibratedAffineTrace, replayFixedAffineTrace, replayMixedCompositionOmission, replayMixedCompositionTrace } from "./composition-inference";
import { replayGaussianPoissonOmission, replayGaussianPoissonPrediction, replayGaussianPoissonPriorSensitivity,
  replayGaussianPoissonTrainingOmission } from "./gaussian-poisson-composition";
import { executeGaussianCounterfactual } from "./gaussian-counterfactual";
import { executeIntervention } from "./intervention-forecast";
import { conditionReleasedBinary } from "./measurement-inference";
import { replayOrdinalResponseTrace } from "./ordinal-inference";
import { readPoissonPriorSensitivityRequest, replayPoissonPrediction, replayPoissonPriorSensitivity, replayPoissonTrainingOmission } from "./poisson-inference";
import { conditionRelease } from "./released-conditioning";
import { checkReplayPoissonFits } from "./replay-budget";
import { getPinnedRelease } from "./releases";
import { replayGaussianOmission, selectedStructuralEvidenceIds } from "./structural-inference";
import { checkFields, choice, KnowledgeWriteError, object, uuid } from "./write-input";

export async function replayExecution(client: Pick<PoolClient, "query">, value: unknown, {
  omissionTarget, binaryTraceTarget, ordinalTraceTarget, poissonTraceTarget, poissonOmissionTarget, fixedAffineTrace, calibratedAffineTraceTarget, mixedCompositionTraceTarget,
  mixedCompositionOmissionTarget, poissonPriorSensitivity, gaussianPoissonTrace = false, gaussianPoissonOmission = false,
  gaussianPoissonTrainingOmission = false, prepareCounterfactual = false,
}: { omissionTarget?: string; binaryTraceTarget?: string; ordinalTraceTarget?: string; poissonTraceTarget?: string; poissonOmissionTarget?: string;
  fixedAffineTrace?: { variableId: string; kind: Parameters<typeof replayFixedAffineTrace>[5] };
  calibratedAffineTraceTarget?: string; mixedCompositionTraceTarget?: string; mixedCompositionOmissionTarget?: string;
  poissonPriorSensitivity?: "standalone" | "composed"; gaussianPoissonTrace?: boolean; gaussianPoissonOmission?: boolean;
  gaussianPoissonTrainingOmission?: boolean; prepareCounterfactual?: boolean } = {}) {
  const priorSensitivity = poissonPriorSensitivity ? readPoissonPriorSensitivityRequest(value) : undefined;
  const request = object(priorSensitivity ? priorSensitivity.execution : value);
  const requestFields = ["requestVersion", "operation", "configuration", "release", "evidence"];
  checkFields(request, prepareCounterfactual ? requestFields :
    [...requestFields, "snapshotFormat", "ir", "composition", "identity"], "Execution request");
  if (request.requestVersion !== 1) {
    throw new KnowledgeWriteError(422, "Replay supports execution request version 1.");
  }
  const operation = choice(request, "operation", ["condition", "intervene", "counterfactual"]);
  if (prepareCounterfactual && operation !== "counterfactual") {
    throw new KnowledgeWriteError(400, "The counterfactual format requires a counterfactual request.");
  }
  if (!prepareCounterfactual) {
    const identity = object(request.identity);
    checkFields(identity, ["runtime", "compiler", "method"], "Execution identity");
  }
  const pin = readReleasePin(object(request.release));
  if (!Array.isArray(request.evidence) || request.evidence.length > 64) {
    throw new KnowledgeWriteError(400, "Supply an ordered list of up to 64 execution evidence pins.");
  }
  if (omissionTarget !== undefined && (operation !== "condition" || object(request.ir).kind !== "linear-gaussian")) {
    throw new KnowledgeWriteError(422, "Observation omission is available for linear-Gaussian conditioning executions.");
  }
  const release = await getPinnedRelease(client, pin);
  if (binaryTraceTarget !== undefined && (operation !== "condition" || !release.snapshot.binaryFactorGraph ||
      object(request.ir).kind !== "binary-factor-graph")) {
    throw new KnowledgeWriteError(422, "Evidence update traces require a released binary factor graph conditioning execution.");
  }
  if (ordinalTraceTarget !== undefined && (operation !== "condition" || !release.snapshot.structuralModel ||
      (!release.snapshot.ordinalMeasurement && !release.snapshot.ordinalMeasurements?.length) ||
      release.snapshot.gaussianMeasurement || release.snapshot.gaussianMeasurements?.length ||
      object(request.ir).kind !== "ordinal-probit")) {
    throw new KnowledgeWriteError(422, "The ordinal response trace requires a standalone released ordinal conditioning execution.");
  }
  if ((poissonTraceTarget !== undefined || poissonOmissionTarget !== undefined || poissonPriorSensitivity === "standalone") &&
      (operation !== "condition" || !release.snapshot.poissonModel ||
      object(request.ir).kind !== "poisson-log-linear")) {
    throw new KnowledgeWriteError(422, "Poisson replay diagnostics require a standalone released Poisson conditioning execution.");
  }
  if ((gaussianPoissonTrace || gaussianPoissonOmission || gaussianPoissonTrainingOmission || poissonPriorSensitivity === "composed") &&
      (operation !== "condition" || release.snapshot.composition?.version !== 5 ||
      object(request.ir).kind !== "gaussian-poisson-prediction")) {
    throw new KnowledgeWriteError(422, "The composed prediction trace requires a version 5 Gaussian-to-Poisson execution.");
  }
  if (fixedAffineTrace && (operation !== "condition" || !release.snapshot.composition || release.snapshot.composition.version === 5 ||
      object(request.ir).kind !== "composed-linear-gaussian")) {
    throw new KnowledgeWriteError(422, "The affine trace requires a composed linear-Gaussian execution.");
  }
  if (calibratedAffineTraceTarget !== undefined && (operation !== "condition" ||
      !release.snapshot.composition || release.snapshot.composition.version === 5 || object(request.ir).kind !== "composed-linear-gaussian")) {
    throw new KnowledgeWriteError(422, "The calibrated affine trace requires a composed linear-Gaussian execution.");
  }
  if ((mixedCompositionTraceTarget !== undefined || mixedCompositionOmissionTarget !== undefined) && (operation !== "condition" ||
      !release.snapshot.composition || release.snapshot.composition.version === 5 || object(request.ir).kind !== "composed-gaussian-ordinal")) {
    throw new KnowledgeWriteError(422, "The mixed composition trace requires a composed Gaussian and ordinal execution.");
  }
  if (operation === "counterfactual") {
    return executeGaussianCounterfactual(release, request.configuration, request.evidence, prepareCounterfactual ? undefined : request);
  }
  if (operation === "intervene") {
    return executeIntervention(release, request.configuration, request).execution;
  }
  const { poissonModel, composition } = release.snapshot;
  if (poissonModel) {
    const refits = poissonOmissionTarget ? poissonModel.rows.filter(({ role }) => role === "training").length : priorSensitivity ? 1 : 0;
    checkReplayPoissonFits(1 + refits, false);
  }
  if (composition?.version === 5) {
    // The published validation records one count, exposure and covariate pin per training row.
    const trainingRows = Math.ceil(composition.validation.trainingEvidenceIds.length / 3);
    const refits = gaussianPoissonTrainingOmission ? trainingRows : gaussianPoissonOmission ? request.evidence.length : priorSensitivity ? 1 : 0;
    checkReplayPoissonFits(1 + refits, true);
  }
  const query = new URLSearchParams({ format: "execution-v1" });
  for (const evidence of request.evidence) query.append("evidenceId", uuid(object(evidence), "id"));
  if (omissionTarget !== undefined) {
    return replayGaussianOmission(release, selectedStructuralEvidenceIds(query, 0), omissionTarget, request);
  }
  if (binaryTraceTarget !== undefined) {
    return conditionReleasedBinary(client, release, query, request, binaryTraceTarget);
  }
  if (ordinalTraceTarget !== undefined) {
    return replayOrdinalResponseTrace(release, selectedStructuralEvidenceIds(query), request, ordinalTraceTarget);
  }
  if (poissonTraceTarget !== undefined) {
    return replayPoissonPrediction(release, query, request, poissonTraceTarget);
  }
  if (poissonOmissionTarget !== undefined) {
    return replayPoissonTrainingOmission(release, query, request, poissonOmissionTarget);
  }
  if (priorSensitivity) {
    if (poissonPriorSensitivity === "composed") {
      return replayGaussianPoissonPriorSensitivity(client, release, selectedStructuralEvidenceIds(query, 0),
        request, priorSensitivity.countEvidenceId, priorSensitivity);
    }
    return replayPoissonPriorSensitivity(release, query, request, priorSensitivity.countEvidenceId, priorSensitivity);
  }
  if (gaussianPoissonTrace) {
    return replayGaussianPoissonPrediction(client, release, selectedStructuralEvidenceIds(query, 0), request);
  }
  if (gaussianPoissonOmission) {
    return replayGaussianPoissonOmission(client, release, selectedStructuralEvidenceIds(query, 0), request);
  }
  if (gaussianPoissonTrainingOmission) {
    return replayGaussianPoissonTrainingOmission(client, release, selectedStructuralEvidenceIds(query, 0), request);
  }
  if (fixedAffineTrace) {
    return replayFixedAffineTrace(client, release, selectedStructuralEvidenceIds(query, 0), request, fixedAffineTrace.variableId, fixedAffineTrace.kind);
  }
  if (calibratedAffineTraceTarget !== undefined) {
    return replayCalibratedAffineTrace(client, release, selectedStructuralEvidenceIds(query, 0), request, calibratedAffineTraceTarget);
  }
  if (mixedCompositionTraceTarget !== undefined) {
    return replayMixedCompositionTrace(client, release, selectedStructuralEvidenceIds(query, 0), request, mixedCompositionTraceTarget);
  }
  if (mixedCompositionOmissionTarget !== undefined) {
    return replayMixedCompositionOmission(client, release, selectedStructuralEvidenceIds(query, 0), request, mixedCompositionOmissionTarget);
  }
  return conditionRelease(client, release, query, request);
}
