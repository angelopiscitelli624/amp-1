import type { ExecutionDiagnostic } from "./execution-diagnostics";
import { ExecutionError } from "./execution-diagnostics";
import type { UniformCoefficientPrior } from "./poisson-types";

type CountRow = { count: number; offset: number; x: number };
const nodes = [-0.9602898564975363, -0.7966664774136267, -0.525532409916329, -0.1834346424956498,
  0.1834346424956498, 0.525532409916329, 0.7966664774136267, 0.9602898564975363];
const weights = [0.1012285362903763, 0.2223810344533745, 0.3137066458778873, 0.362683783378362,
  0.362683783378362, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763];
export const poissonQuadratureLimits = { tolerance: 1e-7, evaluationBudget: 350_000 } as const;
export const gaussianPredictorLimits = { ...poissonQuadratureLimits, normalEvaluationBudget: 48_000_000 } as const;

function logAdd(left: number, right: number) {
  const high = Math.max(left, right);
  return high === -Infinity ? high : high + Math.log1p(Math.exp(Math.min(left, right) - high));
}

function logFactorial(count: number) {
  let result = 0;
  for (let value = 2; value <= count; value++) result += Math.log(value);
  return result;
}

function grid(prior: Pick<UniformCoefficientPrior, "lower" | "upper">, divisions: number) {
  const { lower, upper } = prior;
  return Array.from({ length: divisions }, (_, cell) => nodes.map((node, index) => {
    const relative = (cell + (node + 1) / 2) / divisions;
    return { relative, coefficient: lower + relative * (upper - lower), logWeight: Math.log(weights[index] / (2 * divisions)) };
  })).flat();
}

// Accumulate each integral separately in log space, including rare held-out outcomes.
export function integratePoisson(
  interceptPrior: UniformCoefficientPrior, slopePrior: UniformCoefficientPrior | undefined, training: CountRow[],
  holdout: (CountRow & { xVariance?: number })[],
) {
  const { tolerance, evaluationBudget } = poissonQuadratureLimits;
  const fit = training.map((row) => ({ ...row, constant: row.count * row.offset - logFactorial(row.count) }));
  const scores = holdout.map((row) => ({ ...row, logFactorial: logFactorial(row.count) }));
  const total = fit.reduce((sum, row) => sum + row.count, 0);
  const weighted = fit.reduce((sum, row) => sum + row.x * row.count, 0);
  const constant = fit.reduce((sum, row) => sum + row.constant, 0);
  const uncertain = scores.some(({ xVariance }) => xVariance !== undefined);
  let normalEvaluations = 0;

  function integrate(divisions: number, normalDivisions: number) {
    const intercepts = grid(interceptPrior, divisions);
    const slopes = slopePrior ? grid(slopePrior, divisions) : [{ coefficient: 0, relative: 0.5, logWeight: 0 }];
    const coefficientCount = slopePrior ? 2 : 1;
    const moments = Array<number>(coefficientCount * 3).fill(-Infinity);
    const predictions = scores.map(({ xVariance }) => Array<number>(xVariance === undefined ? 4 : 5).fill(-Infinity));
    // tan maps (0,1) onto the whole real line. Refine this integral along with the coefficient grid.
    const normal = uncertain ? grid({ lower: 0, upper: 1 }, normalDivisions).map(({ coefficient, logWeight }) => {
      const tangent = Math.tan(Math.PI * (coefficient - 0.5));
      const z = 3 * tangent;
      return { z, logWeight: logWeight + Math.log(3 * Math.PI * (1 + tangent * tangent)) - (Math.log(2 * Math.PI) + z * z) / 2 };
    }) : [];
    let normalizer = -Infinity;
    for (const intercept of intercepts) {
      for (const slope of slopes) {
        const a = intercept.coefficient;
        const b = slope.coefficient;
        let contribution = a * total + b * weighted + constant + intercept.logWeight + slope.logWeight;
        for (const row of fit) contribution -= Math.exp(row.offset + a + b * row.x);
        normalizer = logAdd(normalizer, contribution);
        for (let dimension = 0; dimension < coefficientCount; dimension++) {
          const relative = dimension === 0 ? intercept.relative : slope.relative;
          const logRelative = Math.log(relative);
          const start = 3 * dimension;
          moments[start] = logAdd(moments[start], contribution + logRelative);
          moments[start + 1] = logAdd(moments[start + 1], contribution + 2 * logRelative);
          if (relative < 0.125 || relative > 0.875) moments[start + 2] = logAdd(moments[start + 2], contribution);
        }
        for (const [index, row] of scores.entries()) {
          const eta = row.offset + a + b * row.x;
          const rate = Math.exp(eta);
          const parts = predictions[index];
          if (row.xVariance !== undefined) {
            const v = b * b * row.xVariance;
            // Conditional on coefficients the rate is lognormal; its first two moments are analytic.
            parts[0] = logAdd(parts[0], contribution + eta + v / 2);
            parts[1] = logAdd(parts[1], contribution + 2 * eta + 2 * v);
            parts[4] = logAdd(parts[4], contribution + 2 * eta + v);
            const sd = Math.sqrt(v);
            for (const node of normal) {
              const logRate = eta + sd * node.z;
              const lambda = Math.exp(logRate);
              const w = contribution + node.logWeight;
              parts[2] = logAdd(parts[2], w - lambda);
              parts[3] = logAdd(parts[3], w + row.count * logRate - lambda - row.logFactorial);
            }
            continue;
          }
          parts[0] = logAdd(parts[0], contribution + eta);
          parts[1] = logAdd(parts[1], contribution + 2 * eta);
          parts[2] = logAdd(parts[2], contribution - rate);
          parts[3] = logAdd(parts[3], contribution + row.count * eta - rate - row.logFactorial);
        }
      }
    }
    return { normalizer, moments: moments.map((value) => value - normalizer),
      predictions: predictions.map((row) => row.map((value) => value - normalizer)) };
  }

  let evaluations = 0;
  let agreement = 0;
  let previous: ReturnType<typeof integrate> | undefined;
  for (let divisions = 4; ; divisions *= 2) {
    const size = (8 * divisions) ** (slopePrior ? 2 : 1);
    const normalDivisions = 2 * Math.log2(divisions);
    const normalSize = size * 8 * normalDivisions * scores.filter((row) => row.xVariance !== undefined).length;
    if (normalEvaluations + normalSize > gaussianPredictorLimits.normalEvaluationBudget) break;
    normalEvaluations += normalSize;
    if (evaluations + size > evaluationBudget) break;
    evaluations += size;
    const current = integrate(divisions, normalDivisions);
    if (previous) {
      const values = [current.normalizer, ...current.moments, ...current.predictions.flat()];
      const priorValues = [previous.normalizer, ...previous.moments, ...previous.predictions.flat()];
      const errorEstimate = Math.max(...values.map((value, index) => Math.abs(value - priorValues[index])));
      agreement = errorEstimate <= tolerance ? agreement + 1 : 0;
      if (agreement >= 2) {
        const diagnostics: ExecutionDiagnostic[] = [];
        const priors = slopePrior ? [interceptPrior, slopePrior] : [interceptPrior];
        const coefficients = priors.map(({ lower, upper }, index) => {
          const [logMean, logSquare, logBoundary] = current.moments.slice(3 * index, 3 * index + 3);
          const normalizedMean = Math.exp(logMean);
          const width = upper - lower;
          const relativeVariance = Math.max(0, Math.exp(logSquare) - normalizedMean ** 2);
          const boundaryMass = Math.exp(logBoundary);
          const coefficient = index === 0 ? "intercept" : "slope";
          if (boundaryMass > 0.5 || relativeVariance > 0.06) {
            diagnostics.push({ stage: "numerical", severity: "warning", code: "poisson-prior-sensitivity",
              message: `The ${coefficient} posterior is broad or concentrated near its prior bounds.` });
          }
          return { coefficient, mean: lower + width * normalizedMean, variance: width ** 2 * relativeVariance, boundaryMass };
        });
        const predictions = current.predictions.map(([logMean, logSquare, logZero, logMass, logSquaredConditionalMean]) => {
          const mean = Math.exp(logMean);
          const conditionalSquare = Math.exp(logSquaredConditionalMean ?? logSquare);
          const coefficientVariance = Math.max(0, conditionalSquare - mean ** 2);
          const predictorVariance = logSquaredConditionalMean === undefined ? 0 : Math.max(0, Math.exp(logSquare) - conditionalSquare);
          const variance = mean + coefficientVariance + predictorVariance;
          if (uncertain && !Number.isFinite(variance)) throw new ExecutionError({ stage: "numerical",
            code: "nonfinite-predictive-moments", message: "The extrapolated rate moments exceed the finite numerical range." });
          return { mean, variance, conditionalCountVariance: mean, coefficientVariance,
            ...(logSquaredConditionalMean !== undefined && { predictorVariance }),
            zeroProbability: Math.min(1, Math.exp(logZero)), logPredictiveMass: Math.min(0, logMass) };
        });
        return { coefficients, predictions, diagnostics, integration: { tolerance, errorEstimate, evaluations, evaluationBudget,
          ...(uncertain && { normalEvaluations, normalEvaluationBudget: gaussianPredictorLimits.normalEvaluationBudget }) },
          logTrainingEvidence: Math.min(0, current.normalizer) };
      }
    }
    previous = current;
  }
  throw new ExecutionError({ stage: "numerical", code: "poisson-quadrature-budget",
    message: uncertain ? "Gaussian-to-Poisson predictive quadrature exhausted its numerical budget before convergence." :
      `Poisson quadrature did not converge within its ${evaluationBudget} evaluation budget.` });
}
