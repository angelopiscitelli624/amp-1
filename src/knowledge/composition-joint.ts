import type { GaussianJoint } from "./compiler-types";
import type { DatasetEvidence } from "./dataset-evidence-types";
import { conditionGaussianJoint, linearGaussianBackend } from "./inference-engine";
import { linearGaussianMoments } from "./linear-gaussian";
import type { LinearGaussianEquation } from "./structural-model-types";
import { KnowledgeWriteError } from "./write-input";

export type AffineCoefficientUncertainty = {
  trainingSourceMean: number;
  centeredOffsetVariance: number;
  slopeSd: number;
};

type Factor = {
  equation: LinearGaussianEquation;
  coefficientUncertainty?: AffineCoefficientUncertainty;
};
type WeightedJoint = { weight: number; joint: GaussianJoint };
type CompositionJoint = { joint: GaussianJoint; mixture?: (WeightedJoint & { slope: number })[] };
export type ObserveMixtureComponents = (components: readonly WeightedJoint[]) => void;

// Nonnegative nodes and weights of the 25-point rule for a standard normal.
// The nodes are eigenvalues of the Hermite Jacobi matrix with off-diagonal sqrt(i), i = 1, ..., 24.
const normalNodes = [
  [0, 0.24816935117648575],
  [0.6224622791860761, 0.20485102565034058],
  [1.2473119756167883, 0.11488092430395172],
  [1.8770583699478407, 0.0433799701676451],
  [2.5144733039522063, 0.010856755991462295],
  [3.162775679388192, 0.001757850405263792],
  [3.8259005699724886, 0.00017776690692652408],
  [4.508929922967284, 0.000010672194905202528],
  [5.218848093644279, 3.5301525602454507e-7],
  [5.9660146906067, 5.738023868899954e-9],
  [6.7674649638097115, 3.791150000436257e-11],
  [7.656037955393073, 7.102103037606061e-14],
  [8.717597678399589, 1.5300389766451632e-17],
].flatMap(([node, weight]) => node === 0 ? [{ node, weight }] : [{ node, weight }, { node: -node, weight }]);
const normalWeight = normalNodes.reduce((sum, { weight }) => sum + weight, 0);

function mixtureMoments(components: WeightedJoint[]): GaussianJoint {
  const { entityIds } = components[0].joint;
  // Center at a component mean before averaging to retain precision for large absolute values.
  const origin = components[0].joint.mean;
  const mean = origin.map((value, i) => value + components.reduce((sum, { weight, joint }) =>
    sum + weight * (joint.mean[i] - value), 0));
  const covariance = entityIds.map((_, i) => entityIds.map((__, j) => components.reduce((sum, { weight, joint }) =>
    sum + weight * (joint.covariance[i][j] + (joint.mean[i] - mean[i]) * (joint.mean[j] - mean[j])), 0)));
  if (!mean.every(Number.isFinite) || covariance.some((row) => !row.every(Number.isFinite))) {
    throw new KnowledgeWriteError(422, "The coefficient mixture must yield finite joint moments.");
  }
  return { entityIds, mean, covariance };
}

export function compileCompositionJoint(
  factors: Factor[], { plugInJoint, fixedInputs, timeIndexed }: { timeIndexed?: true; plugInJoint?: GaussianJoint; fixedInputs?: ReadonlyMap<string, number> } = {},
): CompositionJoint {
  const index = factors.findIndex(({ coefficientUncertainty }) => coefficientUncertainty);
  const equations = factors.map(({ equation }) => equation);
  if (index < 0) return { joint: !fixedInputs && plugInJoint ? plugInJoint : linearGaussianMoments(equations, fixedInputs, { timeIndexed }) };

  const { equation, coefficientUncertainty } = factors[index];
  const { trainingSourceMean, centeredOffsetVariance, slopeSd } = coefficientUncertainty!;
  const [parent] = equation.parents;
  const mixture = normalNodes.map(({ node, weight }) => {
    const slopeShift = node * slopeSd;
    const sampledEquations = equations.slice();
    sampledEquations[index] = {
      ...equation,
      intercept: equation.intercept - trainingSourceMean * slopeShift,
      // The centered offset is Gaussian and independent of the slope, so integrate it exactly.
      noiseVariance: equation.noiseVariance + centeredOffsetVariance,
      parents: [{ ...parent, coefficient: parent.coefficient + slopeShift }],
    };
    return { slope: parent.coefficient + slopeShift, weight: weight / normalWeight,
      joint: linearGaussianMoments(sampledEquations, fixedInputs, { timeIndexed }) };
  });
  return { joint: mixtureMoments(mixture), mixture };
}

export function compositionInferenceMethod({ mixture }: CompositionJoint) {
  return mixture ? { kind: "gauss-hermite-coefficient-mixture", version: 1 } : linearGaussianBackend.method;
}

export function conditionCompositionJoint(
  { joint, mixture }: CompositionJoint, evidence: DatasetEvidence[], measurements: Parameters<typeof conditionGaussianJoint>[2],
  observeMixture?: ObserveMixtureComponents,
) {
  if (!mixture) return conditionGaussianJoint(joint, evidence, measurements);
  const kind = "gaussian-mixture-moments" as const;
  if (!evidence.length) {
    observeMixture?.(mixture);
    return { posterior: { kind, ...joint }, evidenceScore: { kind: "log-density" as const, value: 0 }, measurements };
  }
  const conditioned = mixture.map(({ weight, joint }) => {
    const { posterior, evidenceScore } = conditionGaussianJoint(joint, evidence, measurements);
    return { joint: posterior, logWeight: Math.log(weight) + evidenceScore.value };
  });
  // Normalize likelihood-weighted quadrature weights in log space.
  const { posterior, logMass, components } = weightCompositionPosteriors(conditioned);
  observeMixture?.(components);
  return {
    posterior: { kind, ...posterior },
    evidenceScore: { kind: "log-density" as const, value: logMass },
    measurements,
  };
}

function normalizedLogWeights(logWeights: number[]) {
  const peak = Math.max(...logWeights);
  const weights = logWeights.map((value) => Math.exp(value - peak));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  return { weights: weights.map((weight) => weight / total), logMass: peak + Math.log(total) };
}

export function compositionLogMass(logWeights: number[]) {
  return normalizedLogWeights(logWeights).logMass;
}

export function weightCompositionPosteriors(conditioned: { joint: GaussianJoint; logWeight: number }[]) {
  const { weights, logMass } = normalizedLogWeights(conditioned.map(({ logWeight }) => logWeight));
  const components = conditioned.map(({ joint }, index) => ({ joint, weight: weights[index] }));
  const posterior = mixtureMoments(components);
  return { posterior, logMass, components };
}
