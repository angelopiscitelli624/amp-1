const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const dot = (a: number[], b: number[]) => a.reduce((sum, value, index) => sum + value * b[index], 0);
const center = (values: number[]) => {
  const average = mean(values);
  return values.map((value) => value - average);
};

function projectSimplex(values: number[]) {
  const sorted = [...values].sort((left, right) => right - left);
  let total = 0;
  let cutoff = 0;
  for (const [index, value] of sorted.entries()) {
    total += value;
    const candidate = (total - 1) / (index + 1);
    if (value > candidate) cutoff = candidate;
  }
  return values.map((value) => Math.max(0, value - cutoff));
}

function fitWeights(series: number[][], target: number[], ridge: number) {
  const features = series.map(center);
  const outcome = center(target);
  const size = outcome.length;
  const gram = features.map((column) => features.map((other) => dot(column, other) / size));
  const product = features.map((column) => dot(column, outcome) / size);
  // The trace bounds the largest eigenvalue of the centered Gram matrix.
  const step = 1 / (ridge + gram.reduce((sum, row, index) => sum + row[index], 0));
  let weights = series.map(() => 1 / series.length);
  let accelerated = weights;
  let momentum = 1;
  for (let iteration = 0; iteration < 8000; iteration++) {
    const next = projectSimplex(accelerated.map((value, index) =>
      value - step * (dot(gram[index], accelerated) + ridge * value - product[index])));
    // Check the projected gradient at the feasible point, including active nonnegativity constraints.
    const fixedPoint = projectSimplex(next.map((value, index) =>
      value - step * (dot(gram[index], next) + ridge * value - product[index])));
    if (next.every((value, index) => Math.abs(value - fixedPoint[index]) < 1e-10)) return next;
    const advanced = (1 + Math.sqrt(1 + 4 * momentum * momentum)) / 2;
    accelerated = next.map((value, index) => value + (momentum - 1) / advanced * (value - weights[index]));
    weights = next;
    momentum = advanced;
  }
  return null;
}

export function fitSyntheticDid(treated: number[], donors: number[][], pre: number[], post: number[],
  penalty: { unitRidge: number; timeRidge: number },
) {
  const unitWeights = fitWeights(donors.map((series) => pre.map((index) => series[index])),
    pre.map((index) => treated[index]), penalty.unitRidge);
  const timeWeights = fitWeights(pre.map((index) => donors.map((series) => series[index])),
    donors.map((series) => mean(post.map((index) => series[index]))), penalty.timeRidge);
  if (!unitWeights || !timeWeights) return null;
  const synthetic = treated.map((_, index) => dot(unitWeights, donors.map((series) => series[index])));
  const gaps = treated.map((value, index) => value - synthetic[index]);
  const offset = dot(timeWeights, pre.map((index) => gaps[index]));
  const counterfactual = synthetic.map((value) => value + offset);
  const adjustedGaps = gaps.map((value) => value - offset);
  return { unitWeights, timeWeights, offset, counterfactual, gaps: adjustedGaps,
    estimate: mean(post.map((index) => adjustedGaps[index])) };
}
