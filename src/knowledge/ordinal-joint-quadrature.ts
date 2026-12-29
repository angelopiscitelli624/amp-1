const normalizer = Math.log(2 * Math.PI) / 2;
const nodes = [-0.9602898564975363, -0.7966664774136267, -0.525532409916329, -0.1834346424956498,
  0.1834346424956498, 0.525532409916329, 0.7966664774136267, 0.9602898564975363];
const weights = [0.1012285362903763, 0.2223810344533745, 0.3137066458778873, 0.362683783378362,
  0.362683783378362, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763];

type Interval = { lower: number | null; upper: number | null };
const limit = 12;

function integratePanel(start: number, end: number, visit: (point: number, weight: number) => void) {
  const half = (end - start) / 2;
  const midpoint = start + half;
  for (let index = 0; index < nodes.length; index++) {
    visit(midpoint + half * nodes[index], half * weights[index]);
  }
}

// Factor out the density at the nearer endpoint so the tail mass can stay in log space.
function positiveNormalInterval(lower: number, upper: number) {
  if (!(lower < upper)) return -Infinity;
  const width = Math.min(upper - lower, 144 / (Math.hypot(lower, 12) + lower));
  const panels = Math.ceil(width);
  let integral = 0;
  for (let panel = 0; panel < panels; panel++) {
    integratePanel(width * panel / panels, width * (panel + 1) / panels, (offset, weight) => {
      integral += weight * Math.exp(-offset * (lower + offset / 2));
    });
  }
  return Math.log(integral) - lower * (lower / 2) - normalizer;
}

export function normalIntervalLogMass(lower: number, upper: number) {
  if (lower >= 0) return positiveNormalInterval(lower, upper);
  if (upper <= 0) return positiveNormalInterval(-upper, -lower);
  const left = positiveNormalInterval(0, -lower);
  const right = positiveNormalInterval(0, upper);
  const larger = Math.max(left, right);
  return larger + Math.log1p(Math.exp(Math.min(left, right) - larger));
}

function countIntervals(intervals: Interval[]) {
  const counts = new Map<number | null, Map<number | null, number>>();
  for (const { lower, upper } of intervals) {
    const uppers = counts.get(lower) ?? new Map<number | null, number>();
    uppers.set(upper, (uppers.get(upper) ?? 0) + 1);
    counts.set(lower, uppers);
  }
  const categories = [...counts].flatMap(([lower, uppers]) =>
    [...uppers].map(([upper, count]) => ({ lower, upper, count })));
  categories.sort((left, right) => (left.lower ?? -Infinity) - (right.lower ?? -Infinity) ||
    (left.upper ?? Infinity) - (right.upper ?? Infinity));
  return categories;
}

function addThresholdCuts(boundaries: Set<number>, mean: number, scale: number, intervals: Interval[]) {
  if (scale === 0) return;
  for (const threshold of new Set(intervals.flatMap(({ lower, upper }) => [lower, upper]))) {
    if (threshold === null) continue;
    const center = (threshold - mean) / scale;
    for (const offset of [-12, -4, -1, 0, 1, 4, 12]) {
      const point = center + offset / scale;
      if (point > -limit && point < limit) boundaries.add(point);
    }
  }
}

function standardCuts() {
  return new Set(Array.from({ length: 2 * limit + 1 }, (_, index) => index - limit));
}

// Integrate the shared standardized latent target before projecting moments to the full joint.
export function jointOrdinalMoments(mean: number, scale: number, intervals: Interval[]) {
  const categories = countIntervals(intervals);
  const boundaries = standardCuts();
  addThresholdCuts(boundaries, mean, scale, categories);
  const cuts = [...boundaries].sort((a, b) => a - b);
  const logDensity = (point: number) => {
    const shift = scale * point;
    let density = -point * point / 2 - normalizer;
    for (const { lower, upper, count } of categories) {
      density += count * normalIntervalLogMass(
        lower === null ? -Infinity : (lower - mean) - shift,
        upper === null ? Infinity : (upper - mean) - shift,
      );
    }
    return density;
  };

  function integrate(subdivisions: number) {
    let peak = -Infinity;
    let total = 0;
    let mean = 0;
    let second = 0;
    for (let index = 1; index < cuts.length; index++) {
      const start = cuts[index - 1];
      const step = (cuts[index] - start) / subdivisions;
      for (let panel = 0; panel < subdivisions; panel++) {
        integratePanel(start + panel * step, start + (panel + 1) * step, (point, weight) => {
          const logWeight = logDensity(point) + Math.log(weight);
          if (!Number.isFinite(logWeight)) return;
          if (logWeight > peak) {
            const rescale = Math.exp(peak - logWeight);
            total *= rescale;
            second *= rescale;
            peak = logWeight;
          }
          const normalizedWeight = Math.exp(logWeight - peak);
          const combined = total + normalizedWeight;
          const delta = point - mean;
          mean += normalizedWeight * delta / combined;
          second += normalizedWeight * delta * (point - mean);
          total = combined;
        });
      }
    }
    if (!total) return;
    return { logMass: peak + Math.log(total), mean, variance: second / total };
  }

  let previous = integrate(1);
  for (const subdivisions of [2, 4, 8]) {
    const current = integrate(subdivisions);
    if (previous && current && Math.abs(previous.logMass - current.logMass) < 1e-8 &&
        Math.abs(previous.mean - current.mean) < 1e-8 && Math.abs(previous.variance - current.variance) < 1e-8 &&
        Math.max(logDensity(-limit), logDensity(limit)) < current.logMass - 20) {
      return { ...current, logMass: Math.min(0, current.logMass) };
    }
    previous = current;
  }
}

export type OrdinalPredictor = { mean: number; coefficients: number[]; intervals: Interval[] };

// The predictors express each channel as an affine function of the same independent standard normals.
export function ordinalChannelMoments(rank: number, predictors: OrdinalPredictor[]) {
  const channels = predictors.map(({ mean, coefficients, intervals }) => ({
    mean, coefficients, categories: countIntervals(intervals),
    lastAxis: coefficients.findLastIndex((coefficient) => coefficient !== 0),
  }));
  const byAxis = Array.from({ length: rank }, (_, axis) => channels.filter(({ lastAxis }) => lastAxis === axis));
  const logLikelihood = ({ categories }: typeof channels[number], mean: number, shift: number) =>
    categories.reduce((sum, { lower, upper, count }) => sum + count * normalIntervalLogMass(
      lower === null ? -Infinity : (lower - mean) - shift,
      upper === null ? Infinity : (upper - mean) - shift,
    ), 0);
  const fixed = channels.filter(({ lastAxis }) => lastAxis === -1)
    .reduce((sum, channel) => sum + logLikelihood(channel, channel.mean, 0), 0);

  let evaluations = 0;
  function integrate(subdivisions: number, face?: { axis: number; point: number }) {
    const point = Array<number>(rank).fill(0);
    const mean = Array<number>(rank).fill(0);
    const second = Array.from({ length: rank }, () => Array<number>(rank).fill(0));
    let peak = -Infinity;
    let total = 0;

    function accumulate(logWeight: number) {
      evaluations++;
      if (!Number.isFinite(logWeight)) return;
      if (logWeight > peak) {
        const rescale = Math.exp(peak - logWeight);
        total *= rescale;
        for (const row of second) for (let column = 0; column < rank; column++) row[column] *= rescale;
        peak = logWeight;
      }
      const weight = Math.exp(logWeight - peak);
      const combined = total + weight;
      const delta = point.map((value, axis) => value - mean[axis]);
      const ratio = weight / combined;
      const crossWeight = total * ratio;
      for (let row = 0; row < rank; row++) {
        mean[row] += ratio * delta[row];
        for (let column = 0; column < rank; column++) second[row][column] += crossWeight * delta[row] * delta[column];
      }
      total = combined;
    }

    function visit(axis: number, logWeight: number) {
      if (evaluations >= 600_000) return;
      if (axis === rank) {
        accumulate(logWeight);
        return;
      }
      const conditionalMean = ({ mean, coefficients }: typeof channels[number]) => {
        for (let previous = 0; previous < axis; previous++) mean += coefficients[previous] * point[previous];
        return mean;
      };
      const active = byAxis[axis].map((channel) => ({ channel, mean: conditionalMean(channel) }));
      function step(value: number, weight: number) {
        point[axis] = value;
        let next = logWeight + Math.log(weight) - value * value / 2 - normalizer;
        for (const { channel, mean } of active) next += logLikelihood(channel, mean, channel.coefficients[axis] * value);
        if (Number.isFinite(next)) visit(axis + 1, next);
        else evaluations++;
      }
      if (face?.axis === axis) {
        step(face.point, 1);
        return;
      }
      const boundaries = standardCuts();
      for (const channel of channels) {
        addThresholdCuts(boundaries, conditionalMean(channel), channel.coefficients[axis], channel.categories);
      }
      const cuts = [...boundaries].sort((left, right) => left - right);
      for (let index = 1; index < cuts.length && evaluations < 600_000; index++) {
        const start = cuts[index - 1];
        const width = (cuts[index] - start) / subdivisions;
        for (let panel = 0; panel < subdivisions; panel++) {
          integratePanel(start + panel * width, start + (panel + 1) * width, step);
        }
      }
    }
    visit(0, fixed);
    if (!total || evaluations >= 600_000) return;
    return { logMass: peak + Math.log(total), mean, covariance: second.map((row) => row.map((value) => value / total)) };
  }

  let previous = integrate(1);
  for (const subdivisions of [2, 4, 8]) {
    const current = integrate(subdivisions);
    if (!current) return;
    if (previous && Math.abs(previous.logMass - current.logMass) < 1e-8 &&
        current.mean.every((value, row) => Math.abs(value - previous!.mean[row]) < 1e-8) &&
        current.covariance.every((row, i) => row.every((value, j) => Math.abs(value - previous!.covariance[i][j]) < 1e-8))) {
      for (let axis = 0; axis < rank; axis++) {
        for (const point of [-limit, limit]) {
          const boundary = integrate(subdivisions, { axis, point });
          if (evaluations >= 600_000 || (boundary && boundary.logMass >= current.logMass - 20)) return;
        }
      }
      return { ...current, logMass: Math.min(0, current.logMass) };
    }
    previous = current;
  }
}
