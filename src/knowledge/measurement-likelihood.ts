import "server-only";

import type { PoolClient } from "pg";
import { compileStandaloneMeasurement } from "./compiler";
import { getDatasetEvidence } from "./dataset-evidence";
import { countValue, directCountObservationIssue } from "./direct-count";
import { completeMeasurementCoverageIssue } from "./gaussian-observations";
import { gaussianLogDensity } from "./inference-engine";
import { getMeasurementModel } from "./measurement-models";
import { normalIntervalLogMass } from "./ordinal-joint-quadrature";
import { ordinalObservationIssue } from "./ordinal-measurement";
import { checkFields, finiteNumber, KnowledgeWriteError, object, revision, uuid } from "./write-input";

export async function evaluateMeasurementLikelihood(client: Pick<PoolClient, "query">, id: string, value: unknown) {
  const input = object(value);
  checkFields(input, ["revision", "evidenceId", "targetValue", "targetVariance"], "Measurement likelihood");
  const modelRevision = revision(input, "revision");
  const evidenceId = uuid(input, "evidenceId");
  const targetValue = finiteNumber(input, "targetValue");
  const targetVariance = input.targetVariance === undefined ? 0 : finiteNumber(input, "targetVariance");
  if (targetVariance < 0) throw new KnowledgeWriteError(400, "targetVariance must be nonnegative.");

  const [measurementModel, evidence] = await Promise.all([
    getMeasurementModel(client, id, modelRevision), getDatasetEvidence(client, evidenceId),
  ]);
  const compiled = compileStandaloneMeasurement(measurementModel);
  if (compiled.model.domainId !== evidence.domainId) {
    throw new KnowledgeWriteError(422, "Evidence must belong to the measurement model's domain.");
  }
  if (compiled.kind === "direct-count") {
    const { channel } = compiled.model;
    const issue = directCountObservationIssue(channel, evidence);
    if (issue) throw new KnowledgeWriteError(422, `The observation ${issue}`);
    if (!countValue(targetValue) || targetVariance !== 0) {
      throw new KnowledgeWriteError(400, "Direct-count likelihood requires a fixed nonnegative integer targetValue.");
    }
    const score = { kind: "log-probability" as const, value: targetValue === evidence.observation.value ? 0 : null };
    return { version: 1 as const, inputs: { revision: modelRevision, evidenceId, targetValue, targetVariance },
      measurementModel, evidence, coverageStatus: "matched" as const, likelihood: score, predictiveScore: score,
      uncertainty: { scale: { kind: "observed-response" as const, unit: channel.unit }, targetDistribution: "fixed",
        targetVariance: 0, measurementVariance: 0, propagatedTargetVariance: 0, predictiveVariance: 0 } };
  }
  const { channel, error } = compiled.model;
  const issue = completeMeasurementCoverageIssue(channel, evidence) ?? (compiled.kind === "ordinal-probit" ?
    ordinalObservationIssue({ ...channel, categories: compiled.model.categories }, evidence) : undefined);
  if (issue) throw new KnowledgeWriteError(422, `The observation ${issue}`);

  const { intercept, loading, unit } = channel;
  const observedValue = evidence.observation.value;
  const mean = intercept + loading * targetValue;
  const measurementVariance = error.variance;
  const propagatedTargetVariance = (loading * Math.sqrt(targetVariance)) ** 2;
  const predictiveVariance = measurementVariance + propagatedTargetVariance;
  if (![mean, predictiveVariance].every(Number.isFinite)) {
    throw new KnowledgeWriteError(422, "The measurement must yield finite response moments.");
  }
  const interval = compiled.kind === "ordinal-probit" ? compiled.model.categories.find(({ code }) => code === observedValue) : undefined;
  const response = interval && { category: { code: interval.code, label: interval.label }, lower: interval.lower, upper: interval.upper };
  function score(variance: number) {
    const deviation = Math.sqrt(variance);
    const value = response ? Math.min(0, normalIntervalLogMass(
      response.lower === null ? -Infinity : (response.lower - mean) / deviation,
      response.upper === null ? Infinity : (response.upper - mean) / deviation,
    )) : gaussianLogDensity((observedValue - mean) / deviation, variance);
    if (!Number.isFinite(value)) throw new KnowledgeWriteError(422, "The measurement must yield a finite log score.");
    return { kind: response ? "log-probability" as const : "log-density" as const, value };
  }

  return {
    version: 1 as const,
    inputs: { revision: modelRevision, evidenceId, targetValue, targetVariance },
    measurementModel,
    evidence,
    coverageStatus: "matched" as const,
    ...(response && { response }),
    likelihood: score(measurementVariance),
    predictiveScore: score(predictiveVariance),
    uncertainty: {
      scale: response ? { kind: "latent-ordinal-response" as const } : { kind: "observed-response" as const, unit },
      targetDistribution: targetVariance === 0 ? "fixed" : "gaussian",
      targetVariance,
      measurementVariance,
      propagatedTargetVariance,
      predictiveVariance,
    },
  };
}
