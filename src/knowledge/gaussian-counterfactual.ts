import { isDeepStrictEqual } from "node:util";
import { compileGaussianExecution } from "./compiler";
import { selectGaussianMeasurements } from "./gaussian-observations";
import {
  conditionGaussianJoint, datasetEvidencePin, gaussianMeasurementVariableId, recordGaussianBindings, runExecution,
  type CounterfactualOperation, type RecordedExecution,
} from "./inference-engine";
import { hardInterventionBackend, requireDeclaredInterventionTargets } from "./intervention-forecast";
import type { ScientificRelease } from "./release-types";
import { readReferencePeriod } from "./variable-contract";
import { checkFields, finiteNumber, KnowledgeWriteError, object, string, uuid } from "./write-input";

function readAssumptions(value: unknown) {
  if (!value) throw new KnowledgeWriteError(422, "Declare the factual assignment, non-target invariance, and shared disturbances for this case.");
  const assumptions = object(value);
  checkFields(assumptions, ["factualAssignment", "nonTargetInvariance", "sharedDisturbances"], "Counterfactual assumptions");
  if (!assumptions.factualAssignment) throw new KnowledgeWriteError(422, "Supply a source and rationale for the known factual assignment.");
  const factualAssignment = object(assumptions.factualAssignment);
  checkFields(factualAssignment, ["source", "rationale"], "Factual assignment justification");
  function affirmation(key: "nonTargetInvariance" | "sharedDisturbances", label: string) {
    const input = object(assumptions[key] ?? {});
    if (input.affirmed !== true) {
      throw new KnowledgeWriteError(422, `Affirm ${label} for this case and explain the justification.`);
    }
    checkFields(input, ["affirmed", "rationale"], "Counterfactual affirmation");
    return { affirmed: true as const, rationale: string(input, "rationale") };
  }
  return {
    factualAssignment: { source: string(factualAssignment, "source", 2000), rationale: string(factualAssignment, "rationale") },
    nonTargetInvariance: affirmation("nonTargetInvariance", "that the non-target equations stay invariant"),
    sharedDisturbances: affirmation("sharedDisturbances", "that the same realized disturbances are shared"),
  };
}

export function executeGaussianCounterfactual(
  release: ScientificRelease, value: unknown, evidencePins: unknown[], replay?: RecordedExecution,
) {
  const { structuralModel, composition, poissonModel, ordinalMeasurement, ordinalMeasurements } = release.snapshot;
  const specification = structuralModel?.specification;
  if (!specification || composition || poissonModel || ordinalMeasurement || ordinalMeasurements ||
      specification.timeIndexed || specification.populationIndexed) {
    throw new KnowledgeWriteError(422, "Single-case counterfactuals require an entity-only linear-Gaussian release with Gaussian measurements.");
  }
  const causalAssumptions = specification.causalAssumptions;
  if (!causalAssumptions) throw new KnowledgeWriteError(422, "The release must declare causal assumptions and permitted intervention targets.");
  const input = object(value);
  checkFields(input, ["case", "outcomeVariableId", "measurement", "assignment", "assumptions"], "Counterfactual configuration");
  const caseInput = object(input.case);
  checkFields(caseInput, ["rowKey", "episode"], "Modeled case and episode");
  const modeledCase = { rowKey: string(caseInput, "rowKey", 200), episode: readReferencePeriod(caseInput.episode, "Factual episode") };
  const assignmentInput = object(input.assignment);
  checkFields(assignmentInput, ["entityId", "factual", "alternative"], "Paired assignment");
  const assignment = { entityId: uuid(assignmentInput, "entityId"), factual: finiteNumber(assignmentInput, "factual"),
    alternative: finiteNumber(assignmentInput, "alternative") };
  const outcomeVariableId = uuid(input, "outcomeVariableId");
  const assumptions = readAssumptions(input.assumptions);
  requireDeclaredInterventionTargets(causalAssumptions, new Set([assignment.entityId]));

  if (evidencePins.length !== 1) throw new KnowledgeWriteError(422, "Supply exactly one factual observation pin.");
  const pin = object(evidencePins[0]);
  const evidenceId = uuid(pin, "id");
  const ir = compileGaussianExecution(release);
  const evidence = ir.model.structuralEvidence?.find(({ id }) => id === evidenceId);
  if (!evidence || !isDeepStrictEqual(pin, JSON.parse(JSON.stringify(datasetEvidencePin(evidence))))) {
    throw new KnowledgeWriteError(422, "The factual observation pin does not match evidence in the release.");
  }
  const { rowKey, coverage } = evidence.observation;
  if (rowKey !== modeledCase.rowKey || !isDeepStrictEqual(coverage?.referencePeriod, modeledCase.episode)) {
    throw new KnowledgeWriteError(422, "The factual observation must cover the declared case row and episode.");
  }
  const [measurement] = selectGaussianMeasurements(ir.model, [evidence]);
  if (!isDeepStrictEqual(input.measurement, measurement.source) || gaussianMeasurementVariableId(measurement) !== outcomeVariableId ||
      !isDeepStrictEqual(measurement.coverage?.target, coverage)) {
    throw new KnowledgeWriteError(422, "The pinned Gaussian measurement must bind the selected outcome to the factual case and episode.");
  }
  const operation: CounterfactualOperation = { operation: "counterfactual", configuration: {
    case: modeledCase, outcomeVariableId, measurement: measurement.source, assignment, assumptions,
  } };
  const index = ir.model.joint.entityIds.indexOf(outcomeVariableId);
  if (index < 0) throw new KnowledgeWriteError(422, "The outcome variable is absent from the released equations.");
  const equation = specification.equations.find(({ variable }) => variable.entityId === outcomeVariableId);
  const unit = equation?.contract?.unit ?? null;

  return runExecution({
    method: { kind: "single-case-linear-gaussian-counterfactual", version: 1 },
    accuracy: "exact",
    execute(compiled, { configuration }) {
      const { entityId, factual, alternative } = configuration.assignment;
      const world = (value: number) => hardInterventionBackend.execute(compiled, {
        operation: "intervene", configuration: { assignments: [{ entityId, value }] },
      }).output;
      const factualWorld = world(factual);
      const alternativeWorld = world(alternative);
      const factualLoadings = factualWorld.disturbanceLoadings[index];
      const alternativeLoadings = alternativeWorld.disturbanceLoadings[index];
      if (!isDeepStrictEqual(factualLoadings, alternativeLoadings)) {
        throw new KnowledgeWriteError(422, "Single-target counterfactuals require identical structural disturbance loadings across assignments.");
      }
      // Condition the independent unit disturbances jointly with the factual latent outcome.
      const factualJoint = factualWorld.intervened;
      const alternativeJoint = alternativeWorld.intervened;
      const disturbanceIds = factualJoint.entityIds.map((id) => `disturbance:${id}`);
      const { posterior } = conditionGaussianJoint({
        entityIds: [...disturbanceIds, outcomeVariableId],
        mean: [...disturbanceIds.map(() => 0), factualJoint.mean[index]],
        covariance: [
          ...disturbanceIds.map((_, i) => [...disturbanceIds.map((_, j) => Number(i === j)), factualLoadings[i]]),
          [...factualLoadings, factualJoint.covariance[index][index]],
        ],
      }, [evidence], [measurement]);
      const outcomeIndex = disturbanceIds.length;
      const shift = factualLoadings.reduce((sum, loading, index) => sum + loading * posterior.mean[index], 0);
      const factualMean = factualJoint.mean[index] + shift;
      const pairedMean = alternativeJoint.mean[index] - factualJoint.mean[index];
      // Shared posterior disturbances cancel in the contrast because both worlds have the same loadings.
      const alternativeMean = alternativeJoint.mean[index] + shift;
      const standardDeviation = Math.sqrt(posterior.covariance[outcomeIndex][outcomeIndex]);
      if (![factualMean, alternativeMean, pairedMean, standardDeviation].every(Number.isFinite)) {
        throw new KnowledgeWriteError(422, "The counterfactual must yield finite conditional moments.");
      }
      return { ...recordGaussianBindings([evidence], [measurement]), output: {
        interpretation: "Conditional on the released equations and declared factual and cross-world assumptions. Effect identification is outside this calculation.",
        target: { variableId: outcomeVariableId, label: compiled.variables[index].label, unit },
        factual: { mean: factualMean, standardDeviation },
        alternative: { mean: alternativeMean, standardDeviation },
        pairedDifference: { mean: pairedMean, standardDeviation: 0 },
      } };
    },
  }, ir, operation, replay);
}
