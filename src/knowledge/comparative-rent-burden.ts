import { KnowledgeWriteError } from "./write-input";

const z90 = 1.645;
const z95 = 1.959963984540054;
// The four pre-policy annual gaps leave two residual degrees of freedom.
const t95TwoDf = 4.3026527297;
const burdenBrackets = ["007", "008", "009", "010"];
const lowerBrackets = ["002", "003", "004", "005", "006"];
export const rentBurdenNumerator = burdenBrackets.map((code) => `B25070_E${code}`);

export function rentBurdenSamplingError(value: number, sourceText: string, rowKey: string) {
  const [header, ...rows] = sourceText.trimEnd().split(/\r?\n/).map((line) => line.split("|"));
  const keyIndex = header.indexOf("GEO_ID");
  const rowIndex = rows.findIndex((row) => row[keyIndex] === rowKey);
  const row = rows[rowIndex];
  if (!row) throw new KnowledgeWriteError(422, "The dataset excerpt is missing the ACS geographic row.");
  const cells = [...burdenBrackets, ...lowerBrackets].map((code) => {
    const columnKey = `B25070_M${code}`;
    const index = header.indexOf(columnKey);
    const rawValue = row[index];
    if (index < 0 || !/^[0-9]+$/.test(rawValue ?? "") || !Number.isSafeInteger(Number(rawValue))) {
      throw new KnowledgeWriteError(422, "The panel requires published margins of error for all nine computed ACS brackets.");
    }
    return { columnKey, rawValue, sourceLine: rowIndex + 2, sourceColumn: index + 1 };
  });
  const total = Number(row[header.indexOf("B25070_E001")]) - Number(row[header.indexOf("B25070_E011")]);
  const fraction = value / 100;
  if (!(total > 0) || !Number.isFinite(total) || !(fraction >= 0 && fraction <= 1)) {
    throw new KnowledgeWriteError(422, "The ACS rent-burden measure requires a valid computed-ratio denominator.");
  }
  // Delta-method derivatives for B/(B+L), using marginal bracket errors in quadrature.
  const variance = cells.reduce((sum, { rawValue }, i) => {
    const derivative = i < burdenBrackets.length ? 1 - fraction : -fraction;
    return sum + (derivative * Number(rawValue) / z90) ** 2;
  }, 0);
  return { standardError: 100 * Math.sqrt(variance) / total, marginSources: cells };
}

type Estimate = { value: number; standardError: number };
type AnnualEstimates = { year: number; treated: Estimate; controls: Estimate[] };

const interval = (center: number, radius: number) => ({ lower: center - radius, upper: center + radius });

export function compareRentBurden(annual: AnnualEstimates[]) {
  const series = annual.map(({ year, treated, controls }) => {
    const controlMean = controls.reduce((sum, { value }) => sum + value, 0) / controls.length;
    const gapVariance = treated.standardError ** 2 + controls.reduce((sum, { standardError }) =>
      sum + standardError ** 2, 0) / controls.length ** 2;
    return { year, treated: treated.value, controls: controls.map(({ value }) => value),
      controlMean, gap: treated.value - controlMean, gapVariance };
  });
  const post = series[series.length - 1];
  const pre = series.slice(0, -1);
  const lastPre = pre[pre.length - 1];
  const estimate = post.gap - lastPre.gap;
  const samplingInterval95 = interval(estimate, z95 * Math.sqrt(post.gapVariance + lastPre.gapVariance));
  const averageYear = pre.reduce((sum, { year }) => sum + year, 0) / pre.length;
  const averageGap = pre.reduce((sum, { gap }) => sum + gap, 0) / pre.length;
  const sxx = pre.reduce((sum, { year }) => sum + (year - averageYear) ** 2, 0);
  const slope = pre.reduce((sum, { year, gap }) => sum + (year - averageYear) * (gap - averageGap), 0) / sxx;
  const gapAt = (year: number) => averageGap + slope * (year - averageYear);
  const residualSD = Math.sqrt(pre.reduce((sum, { year, gap }) => sum + (gap - gapAt(year)) ** 2, 0) / (pre.length - 2));
  const trendAdjustedEstimate = post.gap - gapAt(post.year);
  const trendPredictionRadius = t95TwoDf * residualSD *
    Math.sqrt(1 + 1 / pre.length + (post.year - averageYear) ** 2 / sxx);
  return {
    series,
    estimate,
    samplingInterval95,
    preTrend: { slope, interval95: interval(slope, t95TwoDf * residualSD / Math.sqrt(sxx)) },
    trendAdjusted: { estimate: trendAdjustedEstimate, predictionBasedInterval95: interval(trendAdjustedEstimate, trendPredictionRadius) },
    singleControlEstimates: post.controls.map((value, index) =>
      (post.treated - lastPre.treated) - (value - lastPre.controls[index])),
  };
}
