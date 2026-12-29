export const decimals = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = new Intl.NumberFormat("en-US", { signDisplay: "exceptZero", minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const pointDirection = (value: number) => Math.abs(value) < 0.005 ? 0 : Math.sign(value);
export const displaySign = (value: number) => signed.format(pointDirection(value) === 0 ? 0 : value).replace("-", "−");
export const percent = (value: number) => `${decimals.format(value)}%`;
export const pointChange = (value: number) => `${displaySign(value)} pp`;
import type { ReferencePeriod } from "@/src/knowledge/variable-contract";


export function periodLabel(period?: ReferencePeriod) {
  if (!period) return "Case forecast period";
  const year = period.start.slice(0, 4);
  return period.start === `${year}-01-01` && period.end === `${year}-12-31` ? year : `${period.start} to ${period.end}`;
}
