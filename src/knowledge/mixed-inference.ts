import { compileMixedExecution } from "./compiler";
import type { CompiledMixedExecution, GaussianJoint } from "./compiler-types";
import type { DatasetEvidence } from "./dataset-evidence-types";
import { ExecutionError } from "./execution-diagnostics";
import { selectGaussianMeasurements } from "./gaussian-observations";
import { conditionGaussianJoint, datasetEvidencePin, inferenceResult, recordGaussianBindings, runConditioning,
  type RecordedExecution } from "./inference-engine";
import { mixedMeasurementSignature, mixedObservationSourceKeys, resolveMixedMeasurement } from "./mixed-measurements";
import { conditionOrdinalChannelEvidence } from "./ordinal-inference";
import type { ScientificRelease } from "./release-types";
import { KnowledgeWriteError } from "./write-input";

type MixedModel = CompiledMixedExecution["model"];
type MixedChannels = Pick<MixedModel, "gaussianMeasurements" | "ordinalMeasurements">;

export function splitMixedEvidence(model: MixedChannels, records: DatasetEvidence[]) {
  const gaussian: { record: DatasetEvidence; index: number }[] = [];
  const ordinal: DatasetEvidence[] = [];
  const signatures: string[] = [];
  const sourceCells = new Map<string, "gaussian" | "ordinal">();
  for (const record of records) {
    const match = resolveMixedMeasurement(model.gaussianMeasurements, model.ordinalMeasurements, record);
    if (!match.kind) {
      throw new ExecutionError({ stage: "evidence", code: "incompatible-mixed-observation", evidenceId: record.id,
        message: `The observation ${match.issue}` });
    }
    signatures.push(mixedMeasurementSignature(match)!);
    for (const key of mixedObservationSourceKeys(record)) {
      const family = sourceCells.get(key);
      if (family && family !== match.kind) {
        throw new KnowledgeWriteError(400, "Select each original observation in only one measurement family.");
      }
      sourceCells.set(key, match.kind);
    }
    if (match.kind === "ordinal") ordinal.push(record);
    else gaussian.push({ record, index: model.gaussianMeasurements.indexOf(match.channel) });
  }
  gaussian.sort((left, right) => left.index - right.index);
  return { gaussian: gaussian.map(({ record }) => record), ordinal, signatures };
}

export function conditionMixedJoint(
  model: MixedChannels & Pick<MixedModel, "joint">, records: DatasetEvidence[], split: ReturnType<typeof splitMixedEvidence>,
  selectedGaussian?: Parameters<typeof conditionGaussianJoint>[2],
  observeGaussianStage?: (joint: GaussianJoint) => void,
) {
  // The Gaussian update is exact. The ordinal solver integrates against that conditional joint.
  const measurements = split.gaussian.length ? selectedGaussian ?? selectGaussianMeasurements(model, split.gaussian) : undefined;
  const gaussian = measurements ? {
    ...recordGaussianBindings(split.gaussian, measurements), output: conditionGaussianJoint(model.joint, split.gaussian, measurements),
  } : undefined;
  if (gaussian) observeGaussianStage?.(gaussian.output.posterior);
  const ordinal = split.ordinal.length ? conditionOrdinalChannelEvidence({
    ...model, joint: gaussian?.output.posterior ?? model.joint,
  }, split.ordinal) : undefined;
  const posterior = ordinal?.output.posterior ?? gaussian?.output.posterior;
  const subsetScore = ordinal?.output.evidenceScore ?? gaussian?.output.evidenceScore;
  if (!posterior || !subsetScore) throw new KnowledgeWriteError(400, "Select at least one pinned measurement observation.");

  const bindings = new Map([...(gaussian?.bindings ?? []), ...(ordinal?.bindings ?? [])].map((binding) => [binding.pin.id, binding]));
  const diagnostics = [...(gaussian?.diagnostics ?? []), ...(ordinal?.diagnostics ?? [])];
  const position = new Map(records.map(({ id }, index) => [id, index]));
  diagnostics.sort((left, right) => (position.get(left.evidenceId ?? "") ?? Infinity) - (position.get(right.evidenceId ?? "") ?? Infinity));
  const gaussianLogDensity = gaussian?.output.evidenceScore.value ?? 0;
  const ordinalLogProbabilityGivenGaussian = ordinal?.output.evidenceScore.value ?? 0;
  const value = gaussianLogDensity + ordinalLogProbabilityGivenGaussian;
  if (!Number.isFinite(value)) {
    throw new ExecutionError({ stage: "numerical", code: "non-finite-mixed-score", message: "Mixed evidence requires a finite joint score." });
  }
  const evidenceScore = gaussian && ordinal ?
    { kind: "log-mixed-density" as const, value, gaussianLogDensity, ordinalLogProbabilityGivenGaussian } :
    subsetScore;
  return {
    bindings: records.map(({ id }) => bindings.get(id)!),
    diagnostics,
    output: {
      posterior,
      evidenceScore,
      responses: ordinal?.output.responses ?? [],
      measurements: { gaussian: gaussian?.output.measurements ?? [], ordinal: ordinal?.output.measurements ?? [] },
    },
  };
}

export function prepareMixedConditioning(release: ScientificRelease, evidenceIds: string[]) {
  const ir = compileMixedExecution(release);
  const pinned = new Map(ir.model.structuralEvidence?.map((record) => [record.id, record]));
  const records = evidenceIds.map((id) => {
    const record = pinned.get(id);
    if (!record) {
      throw new ExecutionError({ stage: "evidence", code: "unpinned-mixed-evidence", evidenceId: id,
        message: "Each evidence record must be pinned in the release." });
    }
    return record;
  });
  return { ir, records, split: splitMixedEvidence(ir.model, records) };
}

export function executeMixedConditioning({ ir, records, split }: ReturnType<typeof prepareMixedConditioning>, replay?: RecordedExecution) {
  const method = { kind: "gaussian-then-ordinal", version: 1 };
  const execution = runConditioning({
    method, accuracy: split.ordinal.length ? "approximate" : "exact", evidencePin: datasetEvidencePin,
    condition: (model: MixedModel, evidence: DatasetEvidence[]) => conditionMixedJoint(model, evidence, split),
  }, ir, records, replay);
  return { execution, result: inferenceResult(method, ir.model, records, execution.output) };
}

export function conditionMixedRelease(
  release: ScientificRelease, evidenceIds: string[], recordExecution: boolean, replay?: RecordedExecution,
) {
  const { execution, result } = executeMixedConditioning(prepareMixedConditioning(release, evidenceIds), replay);
  return recordExecution ? execution : result;
}
