export { causalFingerprint } from "./causal-fingerprint.mjs";
import { identificationDimensions, type Identification } from "./causal-intervention-evaluation";
import { fitSyntheticDid } from "./synthetic-did";
import { checkFields, choice, finiteNumber, KnowledgeWriteError, list, object, revision, slug, string } from "./write-input";

const dayMs = 86_400_000;
export const legacyCausalSpeedMethod = "weekly-speed-synthetic-did-v1";
export const causalSpeedMethod = "weekly-speed-synthetic-did-v2";
export type CausalSpeedMethod = typeof legacyCausalSpeedMethod | typeof causalSpeedMethod;

function date(input: Record<string, unknown>, key: string) {
  const value = string(input, key, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString().slice(0, 10) !== value) throw new KnowledgeWriteError(400, "Use ISO calendar dates.");
  return value;
}

function bounded(input: Record<string, unknown>, key: string, min: number, max: number) {
  const value = finiteNumber(input, key);
  if (value < min || value > max) throw new KnowledgeWriteError(400, `${key} must be between ${min} and ${max}.`);
  return value;
}

export function readSpeedProtocol(value: unknown) {
  const input = object(value);
  checkFields(input, ["treated", "donors", "calendar", "segments", "gates", "estimand", "inventoryReference"], "Speed protocol");
  const treated = slug(input, "treated");
  const donors = list(input, "donors", (row) => {
    checkFields(row, ["metro", "eligibility", "rationale", "source"], "Donor screen");
    return { metro: slug(row, "metro"), eligibility: choice(row, "eligibility", ["included", "excluded"]),
      rationale: string(row, "rationale"), source: string(row, "source", 500) };
  });
  const included = donors.filter((row) => row.eligibility === "included").map(({ metro }) => metro);
  if (included.length < 4 || included.length > 24 || donors.some(({ metro }) => metro === treated) ||
      new Set(donors.map(({ metro }) => metro)).size !== donors.length) {
    throw new KnowledgeWriteError(422, "Screen distinct out-of-metro donors and include 4 to 24 metros.");
  }
  const calendar = object(input.calendar);
  checkFields(calendar, ["trainingStart", "holdoutStart", "anticipationStart", "postStart", "endExclusive", "excludedWeekdays"], "Weekly calendar");
  const [trainingStart, holdoutStart, anticipationStart, postStart, endExclusive] =
    ["trainingStart", "holdoutStart", "anticipationStart", "postStart", "endExclusive"].map((key) => date(calendar, key));
  const starts = [trainingStart, holdoutStart, anticipationStart, postStart, endExclusive].map((value) => Date.parse(value));
  const [train, holdout, anticipation, post, last] = starts;
  if (starts.some((value) => new Date(value).getUTCDay() !== 1) ||
      (holdout - train) < 12 * 7 * dayMs || (anticipation - holdout) < 4 * 7 * dayMs ||
      post < anticipation || (last - post) < 4 * 7 * dayMs || (last - train) > 150 * 7 * dayMs) {
    throw new KnowledgeWriteError(422, "Use Monday boundaries, at least 12 training weeks, four holdout weeks, four post weeks, and at most 150 weeks.");
  }
  const excludedWeekdays = list(calendar, "excludedWeekdays", (entry) => {
    checkFields(entry, ["date", "reason"], "Calendar exclusion");
    const label = date(entry, "date");
    const day = new Date(label).getUTCDay();
    if (day < 1 || day > 5 || label < trainingStart || label >= endExclusive) {
      throw new KnowledgeWriteError(422, "A calendar exclusion must be a weekday inside the panel.");
    }
    return { date: label, reason: string(entry, "reason", 500) };
  });
  if (new Set(excludedWeekdays.map(({ date }) => date)).size !== excludedWeekdays.length) {
    throw new KnowledgeWriteError(422, "Each excluded weekday can appear once.");
  }
  const metros = new Set([treated, ...included]);
  const segments = list(input, "segments", (row) => {
    checkFields(row, ["id", "metro", "lengthMiles", "roadClass", "crosswalkRef"], "Fixed road inventory");
    const metro = slug(row, "metro");
    if (!metros.has(metro)) throw new KnowledgeWriteError(422, "Every segment must belong to a selected metro.");
    return { id: slug(row, "id"), metro, lengthMiles: bounded(row, "lengthMiles", 0.001, 25),
      roadClass: string(row, "roadClass", 100), crosswalkRef: string(row, "crosswalkRef", 500) };
  });
  if ([...metros].some((metro) => !segments.some((segment) => segment.metro === metro)) ||
      new Set(segments.map(({ id }) => id)).size !== segments.length) {
    throw new KnowledgeWriteError(422, "Select unique fixed road segments for every treated and donor metro.");
  }
  const estimand = object(input.estimand);
  checkFields(estimand, ["population", "intervention", "comparison"], "Speed estimand");
  const gates = object(input.gates);
  checkFields(gates, ["minSlotCoverage", "maxHoldoutRmspe", "maxTimePlacebo", "maxDonorSensitivity", "unitRidge", "timeRidge"], "Identification gates");
  return { treated, donors, segments, inventoryReference: string(input, "inventoryReference", 1000),
    calendar: { trainingStart, holdoutStart, anticipationStart, postStart, endExclusive, excludedWeekdays },
    estimand: { population: string(estimand, "population"), intervention: string(estimand, "intervention"),
      comparison: string(estimand, "comparison"), outcome: "Length-weighted speed on fixed roads, weekdays 7–9 a.m. local time", unit: "mph" as const },
    gates: { minSlotCoverage: bounded(gates, "minSlotCoverage", 0.8, 1), maxHoldoutRmspe: bounded(gates, "maxHoldoutRmspe", 0.01, 10),
      maxTimePlacebo: bounded(gates, "maxTimePlacebo", 0.01, 10), maxDonorSensitivity: bounded(gates, "maxDonorSensitivity", 0.01, 10),
      unitRidge: bounded(gates, "unitRidge", 0.001, 100), timeRidge: bounded(gates, "timeRidge", 0.001, 100) } };
}

export type SpeedProtocol = ReturnType<typeof readSpeedProtocol>;

export function speedWeeks(protocol: SpeedProtocol) {
  const { trainingStart, endExclusive, excludedWeekdays } = protocol.calendar;
  const excluded = new Set(excludedWeekdays.map(({ date }) => date));
  return Array.from({ length: (Date.parse(endExclusive) - Date.parse(trainingStart)) / (7 * dayMs) }, (_, index) => {
    const start = Date.parse(trainingStart) + index * 7 * dayMs;
    const dates = Array.from({ length: 5 }, (_, day) => new Date(start + day * dayMs).toISOString().slice(0, 10));
    const expectedSlots = dates.filter((label) => !excluded.has(label)).length * 24;
    if (!expectedSlots) throw new KnowledgeWriteError(422, "A selected week must have at least one eligible weekday.");
    return { week: dates[0], expectedSlots };
  });
}

export function readSegmentWeeks(value: unknown, protocol: SpeedProtocol) {
  const weeks = speedWeeks(protocol);
  const rows = list({ rows: value }, "rows", (row) => {
    checkFields(row, ["segmentId", "weekly"], "Segment speed row");
    if (!Array.isArray(row.weekly) || row.weekly.length !== weeks.length) {
      throw new KnowledgeWriteError(422, "Supply one speed cell per calendar week, including explicit missing cells.");
    }
    return { segmentId: slug(row, "segmentId"), weekly: row.weekly.map((value, index) => {
      const cell = object(value);
      checkFields(cell, ["meanMph", "observedSlots"], "Weekly speed cell");
      const observedSlots = cell.observedSlots === 0 ? 0 : revision(cell, "observedSlots");
      if (observedSlots > weeks[index].expectedSlots || (observedSlots === 0) !== (cell.meanMph === null)) {
        throw new KnowledgeWriteError(422, "Speed and observed slot counts must agree with the fixed weekly calendar.");
      }
      return { observedSlots, meanMph: observedSlots ? bounded(cell, "meanMph", 0, 100) : null };
    }) };
  });
  const byId = new Map(rows.map((row) => [row.segmentId, row]));
  if (byId.size !== rows.length || protocol.segments.length !== rows.length ||
      protocol.segments.some(({ id }) => !byId.has(id))) throw new KnowledgeWriteError(422, "Supply exactly the frozen segment inventory.");
  return protocol.segments.map(({ id }) => byId.get(id)!);
}

export function evaluateSpeedPanel(protocol: SpeedProtocol, rows: ReturnType<typeof readSegmentWeeks>, review: Identification,
  method: CausalSpeedMethod,
) {
  const { treated, segments, calendar, gates } = protocol;
  const metros = [treated, ...protocol.donors.filter(({ eligibility }) => eligibility === "included").map(({ metro }) => metro)];
  const weeks = speedWeeks(protocol);
  const panel = metros.map((metro) => {
    const inventory = segments.flatMap((segment, index) => segment.metro === metro ? [{ segment, weekly: rows[index].weekly }] : []);
    return { metro, weekly: weeks.map(({ week, expectedSlots }, index) => {
      let coverage = 1;
      let weightedSpeed = 0;
      let length = 0;
      for (const { segment, weekly } of inventory) {
        const { meanMph, observedSlots } = weekly[index];
        coverage = Math.min(coverage, observedSlots / expectedSlots);
        length += segment.lengthMiles;
        weightedSpeed += (meanMph ?? 0) * segment.lengthMiles;
      }
      return { week, coverage, speed: coverage >= gates.minSlotCoverage ? weightedSpeed / length : null };
    }) };
  });
  const range = (start: string, end: string) => weeks.flatMap(({ week }, i) => week >= start && week < end ? [i] : []);
  const train = range(calendar.trainingStart, calendar.holdoutStart);
  const holdout = range(calendar.holdoutStart, calendar.anticipationStart);
  const post = range(calendar.postStart, calendar.endExclusive);
  const required = [...train, ...holdout, ...post];
  const missing = panel.flatMap(({ metro, weekly }) => required.flatMap((index) =>
    weekly[index].speed === null ? [{ metro, week: weekly[index].week, coverage: weekly[index].coverage }] : []));
  const failures: string[] = [];
  if (missing.length) failures.push("Fixed-inventory coverage below threshold.");
  for (const key of Object.keys(review) as (keyof Identification)[]) {
    if (review[key].status !== "supported") failures.push(`Unresolved review: ${identificationDimensions[key]}.`);
  }
  const primary = missing.length ? null : fitAndDiagnose(panel.map(({ weekly }) => weekly.map(({ speed }) => speed ?? 0)),
    metros, train, holdout, post, weeks, gates, failures, method);
  const anticipation = primary ? range(calendar.anticipationStart, calendar.postStart).map((index) => {
    const [observed, ...donors] = panel.map(({ weekly }) => weekly[index].speed);
    const comparison = donors.every((value) => value !== null) ? primary.preOffset +
      primary.donors.reduce((sum, { weight }, i) => sum + weight * donors[i]!, 0) : null;
    return { week: weeks[index].week, gap: observed === null || comparison === null ? null : observed - comparison };
  }) : [];
  const identification = failures.length ? "uncertain" as const : "conditional" as const;
  return { identification, failures, panel, missing, anticipation, diagnostics: primary,
    effect: primary && !failures.length ? { estimate: primary.estimate, unit: protocol.estimand.unit } : null,
    uncertainty: {
      method: "Donor-metro placebo reassignments with the full weekly series retained",
      interval95: null,
      reason: "Placebo ranks are descriptive. A 95% interval requires a separately justified exchangeability and calibration procedure.",
      sensitivityRange: primary?.sensitivityRange ?? null,
    } };
}

function fitAndDiagnose(series: number[][], metros: string[], train: number[], holdout: number[], post: number[],
  weeks: ReturnType<typeof speedWeeks>, gates: SpeedProtocol["gates"], failures: string[], method: CausalSpeedMethod,
) {
  const [treated, ...donors] = series;
  const pre = [...train, ...holdout];
  const placeboTime = fitSyntheticDid(treated, donors, train, holdout, gates);
  const earlierWeeks = train.slice(-4);
  const earlierPlacebo = method === causalSpeedMethod ? fitSyntheticDid(treated, donors, train.slice(0, -4), earlierWeeks, gates) : null;
  const main = fitSyntheticDid(treated, donors, pre, post, gates);
  if (!main || !placeboTime || (method === causalSpeedMethod && !earlierPlacebo)) {
    failures.push("Synthetic difference-in-differences solver did not converge.");
    return null;
  }
  const holdoutRmspe = Math.sqrt(holdout.reduce((sum, index) => sum + placeboTime.gaps[index] ** 2, 0) / holdout.length);
  if (holdoutRmspe > gates.maxHoldoutRmspe) failures.push("Held-out pre-period fit exceeds the frozen threshold.");
  const timePlacebos = [
    ...(earlierPlacebo ? [{ week: weeks[earlierWeeks[0]].week, estimate: earlierPlacebo.estimate }] : []),
    { week: weeks[holdout[0]].week, estimate: placeboTime.estimate },
  ];
  if (timePlacebos.some(({ estimate }) => Math.abs(estimate) > gates.maxTimePlacebo)) {
    failures.push(method === causalSpeedMethod ? "A pre-policy placebo exceeds the frozen threshold." :
      "Pre-policy placebo exceeds the frozen threshold.");
  }
  const leaveOneOut = donors.map((_, index) => ({ metro: metros[index + 1],
    estimate: fitSyntheticDid(treated, donors.filter((__, k) => k !== index), pre, post, gates)?.estimate ?? null }));
  const estimates = leaveOneOut.flatMap(({ estimate }) => estimate === null ? [] : [estimate]);
  if (estimates.length !== donors.length || estimates.some((estimate) => Math.abs(estimate - main.estimate) > gates.maxDonorSensitivity)) {
    failures.push("Leave-one-donor-out sensitivity exceeds the frozen threshold or a refit failed.");
  }
  const placebos = donors.map((series, index) => {
    const other = donors.filter((_, k) => k !== index);
    const pseudo = fitSyntheticDid(series, other, pre, post, gates);
    const pseudoHoldout = fitSyntheticDid(series, other, train, holdout, gates);
    const rmspe = pseudoHoldout ? Math.sqrt(holdout.reduce((sum, i) => sum + pseudoHoldout.gaps[i] ** 2, 0) / holdout.length) : null;
    return { metro: metros[index + 1], estimate: pseudo?.estimate ?? null,
      holdoutRmspe: rmspe, comparableFit: rmspe !== null && rmspe <= gates.maxHoldoutRmspe };
  });
  const eligible = placebos.flatMap(({ estimate, comparableFit }) => estimate !== null && comparableFit ? [estimate] : []);
  const comparable = eligible.length;
  return { estimate: main.estimate, holdoutRmspe,
    ...(method === causalSpeedMethod ? { timePlacebos } : { timePlacebo: placeboTime.estimate }), preOffset: main.offset,
    donors: main.unitWeights.map((weight, index) => ({ metro: metros[index + 1], weight })),
    preWeeks: pre.map((index, i) => ({ week: weeks[index].week, weight: main.timeWeights[i] })),
    counterfactual: [...pre, ...post].map((index) => ({ week: weeks[index].week, observed: treated[index], predicted: main.counterfactual[index] })),
    leaveOneOut, placebos, comparablePlacebos: comparable,
    placeboRank: comparable ? (1 + eligible.filter((estimate) => Math.abs(estimate) >= Math.abs(main.estimate)).length) / (1 + comparable) : null,
    placeboResolution: comparable ? 1 / (1 + comparable) : null,
    sensitivityRange: estimates.length ? { lower: Math.min(...estimates), upper: Math.max(...estimates) } : null };
}
