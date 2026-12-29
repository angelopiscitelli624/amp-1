import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { causalFingerprint } from "../src/knowledge/causal-fingerprint.mjs";

const method = "nyc-passenger-five-minute-panel-v1";
const dayMs = 86_400_000;
const sourceRoles = ["speed", "crosswalk", "implementation", "concurrent-events"];
const periods = ["training", "holdout", "anticipation", "post"];
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const hasDigest = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const hasText = (value) => typeof value === "string" && value.trim().length > 0;
const mappingKey = ({ networkVintage, tmc, direction }) => JSON.stringify([networkVintage, tmc, direction]);
const endsOn = (value) => new Date(value).toISOString().slice(0, 10);

function calendarWeeks(calendar) {
  const excluded = new Set(calendar.excludedWeekdays.map(({ date }) => date));
  const starts = [calendar.trainingStart, calendar.holdoutStart, calendar.anticipationStart, calendar.postStart];
  const weeks = new Map();
  for (let start = Date.parse(starts[0]); start < Date.parse(calendar.endExclusive); start += 7 * dayMs) {
    const week = endsOn(start);
    const days = new Map();
    for (let offset = 0; offset < 5; offset++) {
      const day = endsOn(start + offset * dayMs);
      if (!excluded.has(day)) days.set(day, days.size);
    }
    if (!days.size) throw new Error("Every week must have an eligible weekday.");
    weeks.set(week, { week, period: periods[starts.findLastIndex((date) => date <= week)], days, expectedSlots: days.size * 24 });
  }
  if (!weeks.size) throw new Error("A registered weekly calendar is required.");
  return weeks;
}

function readCrosswalk(crosswalk, segments) {
  if (!Array.isArray(crosswalk) || crosswalk.length !== segments.length) {
    throw new Error("The crosswalk must cover exactly the frozen directed inventory.");
  }
  const segmentIds = new Set(segments.map(({ id }) => id));
  const sources = new Map();
  const formatters = new Map();
  for (const { segmentId, timeZone, direction, aliases } of crosswalk) {
    if (!segmentIds.delete(segmentId) || !hasText(timeZone) || !["N", "E", "S", "W"].includes(direction) ||
        !Array.isArray(aliases) || !aliases.length) throw new Error("Invalid directed crosswalk entry.");
    if (!formatters.has(timeZone)) formatters.set(timeZone, new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }));
    for (const { networkVintage, tmc } of aliases) {
      const key = mappingKey({ networkVintage, tmc, direction });
      if (!hasText(networkVintage) || !hasText(tmc) || sources.has(key)) throw new Error("Invalid or ambiguous TMC crosswalk alias.");
      sources.set(key, { segmentId, format: formatters.get(timeZone) });
    }
  }
  return sources;
}

function readSources(config, crosswalkSha256) {
  return sourceRoles.map((role) => {
    const source = config.sources?.[role];
    if (!hasText(source?.reference) || !hasText(source.vintage) || !hasText(source.scope)) {
      throw new Error(`Record the reference, vintage, and scope for source ${role}.`);
    }
    const digest = role === "crosswalk" ? crosswalkSha256 : source.sha256;
    if ((role === "implementation" || role === "concurrent-events") && !hasDigest(digest)) {
      throw new Error(`A source SHA-256 is required for ${role}.`);
    }
    const upstreamSha256 = source.upstreamSha256;
    if (role === "speed" && config.design.evidenceKind === "observed" && !hasDigest(upstreamSha256)) {
      throw new Error("Record the original licensed speed export SHA-256.");
    }
    return { role, reference: source.reference, vintage: source.vintage, scope: source.scope, sha256: digest,
      ...(upstreamSha256 && { upstreamSha256 }) };
  });
}

async function collectSlots(extractPath, crosswalk, weeks) {
  const hash = createHash("sha256");
  const input = createReadStream(extractPath);
  input.on("data", (chunk) => hash.update(chunk));
  const lines = createInterface({ input, crlfDelay: Infinity });
  const bySegment = new Map();
  const counts = { rows: 0, outsideWindow: 0, duplicateRows: 0, conflictingSlots: 0, invalidRows: 0, missingRows: 0 };
  let lineNumber = 0;
  for await (const line of lines) {
    lineNumber++;
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    const source = crosswalk.get(mappingKey(row));
    if (!source || row.vehicleClass !== "passenger") {
      throw new Error(`Unmapped directed TMC or non-passenger row at line ${lineNumber}.`);
    }
    const timestamp = Date.parse(row.timestamp);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/.test(row.timestamp) || !Number.isFinite(timestamp) ||
        new Date(timestamp).toISOString() !== row.timestamp.replace("Z", ".000Z") || timestamp % 300_000 !== 0) {
      throw new Error(`Invalid five-minute UTC timestamp at line ${lineNumber}.`);
    }
    const { year, month, day, hour, minute } = Object.fromEntries(source.format.formatToParts(timestamp).map(({ type, value }) => [type, value]));
    const localDate = `${year}-${month}-${day}`;
    const midnight = Date.parse(localDate);
    const monday = endsOn(midnight - ((new Date(midnight).getUTCDay() + 6) % 7) * dayMs);
    const week = weeks.get(monday);
    counts.rows++;
    const dayIndex = week?.days.get(localDate);
    if (dayIndex === undefined || Number(hour) < 7 || Number(hour) >= 9) {
      counts.outsideWindow++;
      continue;
    }
    if (row.speedMph === null) {
      counts.missingRows++;
      continue;
    }
    if (!Number.isFinite(row.speedMph) || row.speedMph < 0 || row.speedMph > 100) {
      counts.invalidRows++;
      continue;
    }
    if (!bySegment.has(source.segmentId)) bySegment.set(source.segmentId, new Map());
    const byWeek = bySegment.get(source.segmentId);
    if (!byWeek.has(monday)) byWeek.set(monday, Array(week.expectedSlots));
    const cells = byWeek.get(monday);
    const slot = dayIndex * 24 + (Number(hour) - 7) * 12 + Number(minute) / 5;
    if (cells[slot] === undefined) {
      cells[slot] = row.speedMph;
    } else {
      counts.duplicateRows++;
      if (cells[slot] !== null && cells[slot] !== row.speedMph) {
        cells[slot] = null;
        counts.conflictingSlots++;
      }
    }
  }
  if (!counts.rows) throw new Error("The normalized speed extract has no rows.");
  return { bySegment, counts, extractSha256: hash.digest("hex") };
}

function summarizeCoverage(protocol, weeks, bySegment) {
  const summaries = new Map();
  const belowThreshold = [];
  const rows = protocol.segments.map(({ id: segmentId, metro }) => ({
    segmentId,
    weekly: [...weeks.values()].map(({ week, period, expectedSlots }) => {
      const speeds = (bySegment.get(segmentId)?.get(week) ?? []).filter((value) => typeof value === "number");
      const observedSlots = speeds.length;
      const coverage = observedSlots / expectedSlots;
      if (coverage < protocol.gates.minSlotCoverage) {
        belowThreshold.push({ segmentId, metro, week, period, expectedSlots, observedSlots, coverage });
      }
      const key = `${metro}/${period}`;
      if (!summaries.has(key)) summaries.set(key, { metro, period, expectedSlots: 0, observedSlots: 0, minimumCoverage: 1 });
      const summary = summaries.get(key);
      summary.expectedSlots += expectedSlots;
      summary.observedSlots += observedSlots;
      summary.minimumCoverage = Math.min(summary.minimumCoverage, coverage);
      return { observedSlots, meanMph: observedSlots ? speeds.reduce((sum, value) => sum + value, 0) / observedSlots : null };
    }),
  }));
  return { rows, belowThreshold, summaries: [...summaries.values()].map((summary) => ({
    ...summary, missingSlots: summary.expectedSlots - summary.observedSlots,
  })) };
}

export async function prepareNycCausalPanel(config, extractPath, crosswalkPath) {
  const { design, retentionApproval, assessment } = config;
  const { protocol, protocolSha256, method: estimator } = design?.snapshot ?? {};
  const { caseSlug, evidenceKind } = design ?? {};
  if (caseSlug !== "nyc-congestion-pricing" || !["observed", "fixture"].includes(evidenceKind) ||
      !hasText(design.slug) || !hasDigest(protocolSha256) || !protocol) {
    throw new Error("Provide the archived NYC speed protocol response.");
  }
  if (evidenceKind === "observed" && (!hasText(retentionApproval?.reference) || !hasText(retentionApproval?.coverageReference))) {
    throw new Error("Observed intake requires documented aggregate publication approval and a coverage report reference.");
  }
  if (evidenceKind === "fixture" && retentionApproval != null) throw new Error("Fixture intake cannot carry observed approval.");
  if (causalFingerprint({ method: estimator, caseSlug, evidenceKind, protocol }) !== protocolSha256) {
    throw new Error("The causal protocol fingerprint does not match its archived contents.");
  }
  const { slug, source, rationale, interpretation, identificationAssumptions, supersedesSlug } = assessment ?? {};
  if (![slug, source, rationale, interpretation].every(hasText) || !identificationAssumptions) {
    throw new Error("Record the assessment slug, attribution, interpretation, and identification review.");
  }
  const crosswalkBytes = await readFile(crosswalkPath);
  const crosswalk = readCrosswalk(JSON.parse(crosswalkBytes), protocol.segments);
  const sources = readSources(config, sha256(crosswalkBytes));
  const weeks = calendarWeeks(protocol.calendar);
  const { bySegment, counts, extractSha256 } = await collectSlots(extractPath, crosswalk, weeks);
  sources.find(({ role }) => role === "speed").sha256 = extractSha256;
  const { rows, belowThreshold, summaries } = summarizeCoverage(protocol, weeks, bySegment);
  const coverage = { method, estimator, evidenceKind, protocolSha256, sources, counts, minSlotCoverage: protocol.gates.minSlotCoverage,
    summaries, belowThreshold };
  const coverageText = `${JSON.stringify(coverage, null, 2)}\n`;
  const approval = retentionApproval && {
    reference: retentionApproval.reference,
    coverageReference: `${retentionApproval.coverageReference} (SHA-256: ${sha256(coverageText)})`,
  };
  const submission = { slug, source, rationale, interpretation, identificationAssumptions,
    ...(supersedesSlug !== undefined && { supersedesSlug }),
    action: "evaluate-speed-panel", protocolSlug: design.slug, protocolSha256,
    evidence: { evidenceKind, sources: sources.map(({ role, reference, vintage, sha256 }) => ({ role, reference, vintage, sha256 })),
      ...(approval && { retentionApproval: approval }), rows } };
  return { coverage, coverageText, submission };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [configPath, extractPath, crosswalkPath, outputDirectory] = process.argv.slice(2);
  try {
    if (!outputDirectory) {
      throw new Error("Usage: node scripts/prepare-nyc-causal-panel.mjs config.json speed.ndjson crosswalk.json output-directory");
    }
    const config = JSON.parse(await readFile(configPath));
    const { coverageText, submission } = await prepareNycCausalPanel(config, extractPath, crosswalkPath);
    await mkdir(outputDirectory, { recursive: true });
    await writeFile(join(outputDirectory, "coverage.json"), coverageText, { flag: "wx" });
    await writeFile(join(outputDirectory, "submission.json"), `${JSON.stringify(submission, null, 2)}\n`, { flag: "wx" });
  } catch (error) {
    console.error(error instanceof SyntaxError ? "Invalid JSON in the intake inputs." : error.message);
    process.exitCode = 1;
  }
}
