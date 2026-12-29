type Estimate = { value: number; standardError: number };
type AnnualEstimates = { year: number; treated: Estimate; controls: Estimate[] };

const tolerance = 1e-9;
const placeboFitMultiple = 2;
const z95 = 1.959963984540054;
const ridgeMultipliers = [1_000, 100, 10, 1, 0.1, 0.01, 0.001];

function dot(left: number[], right: number[]) {
  return left.reduce((sum, value, index) => sum + value * right[index], 0);
}

function solve(matrix: number[][], outcomes: number[]) {
  const rows = matrix.map((row, index) => [...row, outcomes[index]]);
  for (let column = 0; column < rows.length; column++) {
    let pivot = column;
    for (let index = column + 1; index < rows.length; index++) {
      if (Math.abs(rows[index][column]) > Math.abs(rows[pivot][column])) pivot = index;
    }
    if (Math.abs(rows[pivot][column]) < tolerance) return undefined;
    [rows[column], rows[pivot]] = [rows[pivot], rows[column]];
    const scale = rows[column][column];
    rows[column] = rows[column].map((value) => value / scale);
    for (let index = 0; index < rows.length; index++) {
      if (index === column) continue;
      const factor = rows[index][column];
      rows[index] = rows[index].map((value, k) => value - factor * rows[column][k]);
    }
  }
  return rows.map((row) => row[rows.length]);
}

function fitWeights(target: number[], donors: number[][]) {
  let bestWeights = Array<number>(donors.length).fill(0);
  let bestLoss = Infinity;
  const support: number[] = [];

  function search(start: number) {
    if (support.length) {
      // A point in the convex hull of T annual outcomes needs at most T+1 donors.
      const [reference, ...others] = support.map((index) => donors[index]);
      const differences = others.map((donor) => donor.map((value, year) => value - reference[year]));
      const residual = target.map((value, year) => value - reference[year]);
      const solution = solve(differences.map((a) => differences.map((b) => dot(a, b))),
        differences.map((difference) => dot(difference, residual)));
      if (solution) {
        const weights = [1 - solution.reduce((sum, value) => sum + value, 0), ...solution];
        if (weights.every((value) => value >= -tolerance)) {
          const positive = weights.map((value) => Math.max(value, 0));
          const total = positive.reduce((sum, value) => sum + value, 0);
          const normalized = positive.map((value) => value / total);
          const loss = target.reduce((sum, value, year) =>
            sum + (value - dot(support.map((index) => donors[index][year]), normalized)) ** 2, 0);
          if (loss < bestLoss - tolerance ** 2) {
            bestLoss = loss;
            bestWeights = Array<number>(donors.length).fill(0);
            support.forEach((index, k) => { bestWeights[index] = normalized[k]; });
          }
        }
      }
    }
    if (support.length === target.length + 1) return;
    for (let index = start; index < donors.length; index++) {
      support.push(index);
      search(index + 1);
      support.pop();
    }
  }

  search(0);
  return bestWeights;
}

function prepareWeights(training: AnnualEstimates[]) {
  const target = training.map(({ treated }) => treated.value);
  const columns = training.map(({ controls }) => controls.map(({ value }) => value));
  const donorCount = columns[0].length;
  const baseline = fitWeights(target, columns[0].map((_, index) => columns.map((column) => column[index])));
  return { target, columns, donorCount, baseline };
}

function ridgeWeights({ target, columns, donorCount, baseline }: ReturnType<typeof prepareWeights>) {
  // Center across donor states to keep the adjustment sum at zero.
  const centered = columns.map((column) => {
    const mean = column.reduce((sum, value) => sum + value, 0) / donorCount;
    return column.map((value) => value - mean);
  });
  const gram = centered.map((a) => centered.map((b) => dot(a, b)));
  const scale = Math.max(1e-5, gram.reduce((sum, row, i) => sum + row[i], 0) / centered.length);
  const imbalance = target.map((value, year) => value - dot(columns[year], baseline));
  return (multiplier: number) => {
    const penalty = multiplier * scale;
    // Solve the ridge correction in pre-period space before mapping it to signed donor weights.
    const coefficients = solve(gram.map((row, i) => row.map((value, j) => i === j ? value + penalty : value)), imbalance);
    if (!coefficients) throw new Error("The regularized synthetic-control system could not be solved.");
    const adjustment = baseline.map((_, i) => dot(coefficients, centered.map((column) => column[i])));
    const meanAdjustment = adjustment.reduce((sum, value) => sum + value, 0) / donorCount;
    return { penalty, weights: baseline.map((weight, i) => weight + adjustment[i] - meanAdjustment) };
  };
}

function augment(training: AnnualEstimates[], prepared: ReturnType<typeof prepareWeights>) {
  const folds = training.map(({ year, treated, controls }, index) => {
    const fold = prepareWeights(training.filter((_, i) => i !== index));
    return { year, value: treated.value, controls: controls.map(({ value }) => value),
      baseline: fold.baseline, fit: ridgeWeights(fold) };
  });
  function evaluate(multiplier: number | null) {
    const gaps = folds.map(({ year, value, controls, baseline, fit }) => ({
      year, gap: value - dot(controls, multiplier === null ? baseline : fit(multiplier).weights),
    }));
    return { rmspe: Math.sqrt(gaps.reduce((sum, { gap }) => sum + gap ** 2, 0) / gaps.length), gaps };
  }
  const candidates = ridgeMultipliers.map((multiplier) => ({ multiplier, ...evaluate(multiplier) }));
  const selected = candidates.reduce((best, candidate) =>
    candidate.rmspe < best.rmspe - tolerance ? candidate : best);
  const { multiplier } = selected;
  const { penalty, weights } = ridgeWeights(prepared)(multiplier);
  return { weights, ridge: {
    multiplier, penalty, crossValidation: [{ multiplier: null, ...evaluate(null) }, ...candidates],
    negativeWeightMass: weights.reduce((sum, weight) => sum + Math.max(0, -weight), 0),
    baselineWeights: prepared.baseline,
  } };
}

function fit(annual: AnnualEstimates[], augmented: boolean) {
  const pre = annual.slice(0, -1);
  const prepared = prepareWeights(pre);
  const { weights, ridge } = augmented ? augment(pre, prepared) : { weights: prepared.baseline, ridge: undefined };
  const series = annual.map(({ year, treated, controls }) => {
    const synthetic = dot(weights, controls.map(({ value }) => value));
    const gapVariance = treated.standardError ** 2 + controls.reduce((sum, { standardError }, index) =>
      sum + (weights[index] * standardError) ** 2, 0);
    return { year, treated: treated.value, synthetic, gap: treated.value - synthetic, gapVariance };
  });
  const post = series[series.length - 1];
  const preRmspe = Math.sqrt(series.slice(0, -1).reduce((sum, { gap }) => sum + gap ** 2, 0) / pre.length);
  const estimate = post.gap;
  const radius = z95 * Math.sqrt(post.gapVariance);
  return {
    weights, series, preRmspe, estimate, ...(ridge && { ridge }),
    postPreRmspeRatio: preRmspe > tolerance ? Math.abs(estimate) / preRmspe : null,
    samplingInterval95: { lower: estimate - radius, upper: estimate + radius },
  };
}

function rank(treated: number | null, placebos: (number | null)[]) {
  const scores = placebos.filter((score): score is number => score !== null);
  const asExtreme = treated === null ? null : scores.filter((score) => score >= treated - tolerance).length;
  return {
    placeboCount: scores.length, asExtreme,
    rankFraction: asExtreme === null ? null : (1 + asExtreme) / (1 + scores.length),
  };
}

export function syntheticRentBurden(annual: AnnualEstimates[], donorKeys: string[], augmented = false) {
  const primary = fit(annual, augmented);
  const spacePlacebos = donorKeys.map((rowKey, index) => {
    // Keep the actual treated state out of placebo donor pools after intervention.
    const placebo = fit(annual.map(({ year, controls }) => ({
      year, treated: controls[index], controls: controls.filter((_, k) => k !== index),
    })), augmented);
    return {
      rowKey, estimate: placebo.estimate, preRmspe: placebo.preRmspe, postPreRmspeRatio: placebo.postPreRmspeRatio,
      comparableFit: placebo.preRmspe <= placeboFitMultiple * primary.preRmspe + tolerance,
      ...(placebo.ridge && { ridgeMultiplier: placebo.ridge.multiplier }),
    };
  });
  const timePlacebo = fit(annual.slice(0, -1), augmented);
  return {
    ...primary,
    spacePlacebos,
    placeboRanks: {
      absoluteGap: rank(Math.abs(primary.estimate), spacePlacebos.map(({ estimate }) => Math.abs(estimate))),
      rmspeRatio: rank(primary.postPreRmspeRatio, spacePlacebos.map(({ postPreRmspeRatio }) => postPreRmspeRatio)),
      comparableFitRmspeRatio: rank(primary.postPreRmspeRatio, spacePlacebos.filter(({ comparableFit }) => comparableFit)
        .map(({ postPreRmspeRatio }) => postPreRmspeRatio)),
      placeboFitMultiple,
    },
    timePlacebo,
    omittedDonors: donorKeys.flatMap((rowKey, index) => {
      if (Math.abs(primary.weights[index]) <= tolerance) return [];
      const fitWithoutDonor = fit(annual.map(({ controls, ...period }) => ({
        ...period, controls: controls.filter((_, k) => k !== index),
      })), augmented);
      return [{ rowKey, estimate: fitWithoutDonor.estimate, preRmspe: fitWithoutDonor.preRmspe }];
    }),
  };
}
