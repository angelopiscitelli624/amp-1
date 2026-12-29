import { bindBinaryEvidence, evaluateBoundBinaryFactorGraph } from "./binary-factor-inference";
import type { CompiledBinaryConditioning } from "./compiler-types";
import { ExecutionError } from "./execution-diagnostics";
import type { exactBinaryBackend } from "./inference-engine";
import type { BinaryMeasurementObservation, BinaryProbabilities } from "./measurement-types";
import { KnowledgeWriteError } from "./write-input";

function probabilityChange(before: BinaryProbabilities, after: BinaryProbabilities) {
  const percentagePointChange = 100 * (after.active - before.active);
  if ([before.active, before.inactive, after.active, after.inactive].some((probability) => probability === 0)) {
    return { percentagePointChange, logOddsChange: null,
      logOddsUnavailableReason: "A state has zero probability before or after this update." };
  }
  const logOdds = ({ active, inactive }: BinaryProbabilities) => Math.log(active) - Math.log(inactive);
  return { percentagePointChange, logOddsChange: logOdds(after) - logOdds(before) };
}

export function traceBinaryEvidence(
  { model }: CompiledBinaryConditioning, evidence: BinaryMeasurementObservation[], variableId: string,
  posteriorMarginals: ReturnType<typeof exactBinaryBackend.condition>["output"]["posterior"]["marginals"],
) {
  const graph = model.binaryFactorGraph;
  const target = model.variables.find(({ id }) => id === variableId);
  if (!target || !graph.variableIds.includes(variableId)) {
    throw new KnowledgeWriteError(422, "The selected target is outside the released binary factor graph.");
  }
  const bindings = bindBinaryEvidence(graph, evidence);
  const marginal = (count: number) => {
    const { posteriors } = evaluateBoundBinaryFactorGraph(graph, bindings.slice(0, count));
    if (!posteriors) {
      throw new ExecutionError({ stage: "evidence", code: "zero-conditional-support",
        message: "The factor graph assigns zero weight to every state for this evidence." });
    }
    return posteriors[variableId];
  };
  const prior = marginal(0);
  const posterior = posteriorMarginals[variableId];
  let before = prior;
  const steps = bindings.map(({ pin, factorIndex }, index) => {
    const after = index + 1 === bindings.length ? posterior : marginal(index + 1);
    const factor = graph.factors[factorIndex];
    const step = { observation: pin, factor, before, after, ...probabilityChange(before, after) };
    before = after;
    return step;
  });
  return { kind: "binary-evidence-update" as const, version: 1 as const, target, prior, posterior,
    totalChange: probabilityChange(prior, posterior), steps };
}
