import { normalIntervalLogMass } from "./ordinal-joint-quadrature";

type Bounds = { lower: number | null; upper: number | null };
export type OrdinalResponsePredictor = Bounds & { mean: number; coefficients: number[] };

const halfLogTwoPi = Math.log(2 * Math.PI) / 2;
const logHalf = -Math.log(2);
const erfcCoefficients = [0.17087277, -0.82215223, 1.48851587, -1.13520398, 0.27886807,
  -0.18628806, 0.09678418, 0.37409196, 1.00002368, -1.26551223];
const primes = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59, 61, 67, 71, 73, 79, 83, 89, 97, 101,
  103, 107, 109, 113, 127, 131, 137, 139, 149, 151, 157, 163, 167, 173, 179, 181, 191, 193, 197, 199, 211, 223, 227,
  229, 233, 239, 241, 251, 257, 263, 269, 271, 277, 281, 283, 293, 307, 311];

function polynomial(value: number, coefficients: readonly number[]) {
  return coefficients.reduce((sum, coefficient) => sum * value + coefficient, 0);
}

// For nonnegative arguments, approximate erfc in log space so the tail can underflow without losing its log mass.
function logPositiveSurvival(value: number) {
  if (value === 0) return logHalf;
  if (value === Infinity) return -Infinity;
  const x = value / Math.SQRT2;
  const t = 1 / (1 + x / 2);
  return logHalf + Math.log(t) - x * x + polynomial(t, erfcCoefficients);
}

function logAdd(left: number, right: number) {
  const peak = Math.max(left, right);
  return peak === -Infinity ? peak : peak + Math.log1p(Math.exp(Math.min(left, right) - peak));
}

function logSurvival(value: number) {
  return value >= 0 ? logPositiveSurvival(value) : Math.log1p(-Math.exp(logPositiveSurvival(-value)));
}

const centralNumerator = [-39.69683028665376, 220.9460984245205, -275.9285104469687,
  138.357751867269, -30.66479806614716, 2.506628277459239];
const centralDenominator = [-54.47609879822406, 161.5858368580409, -155.6989798598866,
  66.80131188771972, -13.28068155288572, 1];
const tailNumerator = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838,
  -2.549732539343734, 4.374664141464968, 2.938163982698783];
const tailDenominator = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416, 1];

function positiveQuantile(logTail: number) {
  if (logTail === -Infinity) return Infinity;
  if (logTail >= logHalf) return 0;
  // Acklam's inverse-normal approximation, followed by a log-tail Newton step.
  let value: number;
  if (logTail < Math.log(0.02425)) {
    const q = Math.sqrt(-logTail) * Math.SQRT2;
    value = q > 1e30 ? q : -polynomial(q, tailNumerator) / polynomial(q, tailDenominator);
  } else {
    const q = 0.5 - Math.exp(logTail);
    value = q * polynomial(q * q, centralNumerator) / polynomial(q * q, centralDenominator);
  }
  const survival = logPositiveSurvival(value);
  const correction = (survival - logTail) * Math.exp(survival + (value / Math.SQRT2) ** 2 + halfLogTwoPi);
  return Math.max(0, Number.isFinite(correction) ? value + correction : value);
}

function sampleInterval(lower: number, upper: number, u: number) {
  if (!(lower < upper)) return;
  const [near, far] = upper <= 0 ? [-upper, -lower] : [lower, upper];
  const atNear = logSurvival(near);
  const atFar = logSurvival(far);
  const distance = atFar - atNear;
  // Use quadrature when subtracting tails would amplify the CDF approximation error.
  const logMass = distance < -1e-4 ? atNear + Math.log(-Math.expm1(distance)) : normalIntervalLogMass(lower, upper);
  if (!Number.isFinite(logMass)) return;
  const left = logAdd(logSurvival(-lower), Math.log(u) + logMass);
  const right = logAdd(logSurvival(upper), Math.log1p(-u) + logMass);
  const draw = left < right ? -positiveQuantile(left) : positiveQuantile(right);
  if (!Number.isFinite(draw)) return;
  return { value: Math.max(lower, Math.min(upper, draw)), logMass };
}

type DigitScramble = { multiplier: number; offset: number };

function radicalInverse(index: number, base: number, scramble: DigitScramble[]) {
  let value = 0;
  let scale = 1 / base;
  for (const { multiplier, offset } of scramble) {
    value += ((index % base * multiplier + offset) % base) * scale;
    index = Math.floor(index / base);
    scale /= base;
  }
  return value;
}

// Cholesky factor of the latent response covariance. Each item has its own unit-variance error.
function responseFactor(responses: OrdinalResponsePredictor[]) {
  const factor: number[][] = [];
  for (const [row, response] of responses.entries()) {
    const entries: number[] = [];
    for (let column = 0; column <= row; column++) {
      const prior = response.coefficients.reduce((sum, value, axis) => sum + value * responses[column].coefficients[axis], 0);
      const other = column === row ? entries : factor[column];
      const residual = prior + Number(column === row) - entries.reduce((sum, value, axis) => sum + value * other[axis], 0);
      const entry = row === column ? Math.sqrt(residual) : residual / other[column];
      if (!Number.isFinite(entry) || (row === column && !(entry > 0))) return;
      entries.push(entry);
    }
    factor.push(entries);
  }
  return factor;
}

export function integrateOrdinalResponses(responses: OrdinalResponsePredictor[]) {
  const size = responses.length;
  const factor = responseFactor(responses);
  if (!factor || size > primes.length) return;
  // A fixed generator supplies reproducible shifts and bijective digit scrambles for the Halton points.
  let state = 67867967;
  function nextUniform() {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return (state + 0.5) / 4294967296;
  }
  const replicates = Array.from({ length: 4 }, () => ({
    shifts: Array.from({ length: size }, nextUniform),
    scrambles: primes.slice(0, size).map((base) =>
      Array.from({ length: Math.ceil(32 * Math.LN2 / Math.log(base)) }, () => ({
        multiplier: 1 + Math.floor(nextUniform() * (base - 1)),
        offset: Math.floor(nextUniform() * base),
      }))),
    peak: -Infinity, total: 0, squaredWeights: 0, mean: Array<number>(size).fill(0),
    second: Array.from({ length: size }, () => Array<number>(size).fill(0)),
  }));
  const draws = Array<number>(size).fill(0);
  let completed = 0;
  for (const samples of [2048, 4096, 8192, 16384]) {
    for (const replicate of replicates) {
      const { shifts, scrambles, mean, second } = replicate;
      for (let index = completed + 1; index <= samples; index++) {
        let logWeight = 0;
        for (let axis = 0; axis < size; axis++) {
          const row = factor[axis];
          const response = responses[axis];
          let location = response.mean;
          for (let previous = 0; previous < axis; previous++) location += row[previous] * draws[previous];
          const lower = response.lower === null ? -Infinity : (response.lower - location) / row[axis];
          const upper = response.upper === null ? Infinity : (response.upper - location) / row[axis];
          const u = (radicalInverse(index, primes[axis], scrambles[axis]) + shifts[axis]) % 1;
          const sampled = sampleInterval(lower, upper, u);
          if (!sampled) {
            logWeight = -Infinity;
            break;
          }
          draws[axis] = sampled.value;
          logWeight += sampled.logMass;
        }
        if (!Number.isFinite(logWeight)) continue;
        if (logWeight > replicate.peak) {
          const rescale = Math.exp(replicate.peak - logWeight);
          replicate.total *= rescale;
          replicate.squaredWeights *= rescale * rescale;
          for (let row = 0; row < size; row++) for (let column = 0; column <= row; column++) second[row][column] *= rescale;
          replicate.peak = logWeight;
        }
        const weight = Math.exp(logWeight - replicate.peak);
        const total = replicate.total + weight;
        const ratio = weight / total;
        const crossWeight = replicate.total * ratio;
        const delta = draws.map((value, axis) => value - mean[axis]);
        for (let row = 0; row < size; row++) {
          mean[row] += ratio * delta[row];
          for (let column = 0; column <= row; column++) second[row][column] += crossWeight * delta[row] * delta[column];
        }
        replicate.total = total;
        replicate.squaredWeights += weight * weight;
      }
    }
    completed = samples;
    if (replicates.some(({ total, squaredWeights }) => total * total < 256 * squaredWeights || !total)) continue;
    const peak = Math.max(...replicates.map(({ peak }) => peak));
    const weights = replicates.map((run) => Math.exp(run.peak - peak) * run.total);
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    const logMass = peak + Math.log(total / (samples * replicates.length));
    const mean = draws.map((_, axis) => replicates.reduce((sum, run, i) => sum + weights[i] / total * run.mean[axis], 0));
    const covariance = mean.map((value, row) => mean.map((other, column) => replicates.reduce((sum, run, i) =>
      sum + weights[i] / total * (run.second[Math.max(row, column)][Math.min(row, column)] / run.total +
        (run.mean[row] - value) * (run.mean[column] - other)), 0)));
    const agreed = replicates.every((run, i) =>
      Math.abs(peak + Math.log(weights[i] / samples) - logMass) < 0.01 &&
      run.mean.every((value, axis) => Math.abs(value - mean[axis]) < 0.025) &&
      covariance.every((row, j) => row.every((value, k) =>
        Math.abs(run.second[Math.max(j, k)][Math.min(j, k)] / run.total - value) < 0.045)));
    if (agreed) return { factor, mean, covariance, logMass: Math.min(0, logMass) };
  }
}
