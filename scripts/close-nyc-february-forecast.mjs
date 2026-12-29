import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const liveSlug = "nyc-crz-february-2027-phase-one";
const implementationPath = "intervention-forecasts/implementation";
const evaluationPath = "intervention-forecasts/evaluations";
const feedPath = "https://data.ny.gov/resource/t6yz-b64h.json";
const timeZone = "America/New_York";
const dayMs = 86400000;
const localDate = new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short" });
const phaseChecks = ["rates-and-payment", "hours", "credits-discounts-exemptions", "zone-boundaries", "tolling-continuity"];
const feedChecks = ["crossings-and-detectors", "vehicle-classes", "zone-and-excluded-roads"];
const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const slug = (value) => typeof value === "string" && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(value);
const https = (value) => typeof value === "string" && URL.canParse(value) && new URL(value).protocol === "https:";
const text = (value) => typeof value === "string" && value.trim().length > 0;

function readChecks(review, names, checks) {
  return names.map((name) => {
    const check = checks?.[name];
    if (!["none-detected", "confirmed", "undetermined"].includes(check?.status) || !text(check.detail) ||
        !Array.isArray(check.references) || !check.references.length || !check.references.every(https)) {
      throw new Error(`The ${review} review needs a status, detail, and evidence URLs for ${name}.`);
    }
    return { assumption: name, status: check.status, explanation: `${check.detail} Evidence: ${check.references.join(" · ")}` };
  });
}

function checkExtract(sourceText, { start, end }) {
  const rows = JSON.parse(sourceText);
  const days = (Date.parse(end) - Date.parse(start)) / dayMs + 1;
  if (!Array.isArray(rows) || rows.length !== days) throw new Error(`The extract must contain all ${days} dates.`);
  let total = 0;
  for (const [index, row] of rows.entries()) {
    const date = new Date(Date.parse(start) + index * dayMs).toISOString().slice(0, 10);
    const counts = [row?.entries, row?.observed_blocks, row?.source_rows, row?.valid_rows]
      .map((value) => typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN);
    const [entries, blocks, sourceRows, validRows] = counts;
    if (row?.day !== `${date}T00:00:00.000` || !counts.every(Number.isSafeInteger) ||
        blocks !== 144 || sourceRows < blocks || validRows !== sourceRows) {
      throw new Error(`Missing, misordered, or incomplete MTA counts for ${date}.`);
    }
    total += entries;
  }
  if (!Number.isSafeInteger(total)) throw new Error("The daily count sum exceeds safe integer precision.");
  return total / days;
}

function createRequest() {
  const base = new URL("/api/knowledge/", process.env.KNOWLEDGE_DATASET_BASE_URL ?? "http://127.0.0.1:3000");
  if (!["127.0.0.1", "localhost", "[::1]"].includes(base.hostname)) throw new Error("Use the local knowledge app.");
  return async (path, { query, body, missing = false } = {}) => {
    const url = new URL(path, base);
    if (query) url.search = new URLSearchParams(query);
    const token = body && path !== "inference/comparison/replay"
      ? process.env.KNOWLEDGE_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim() : undefined;
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000), ...(body && {
      method: "POST", headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
      body: JSON.stringify(body),
    }) });
    if (missing && response.status === 404) return null;
    const data = await response.json();
    if (!response.ok) throw new Error(`${path}: ${response.status} ${JSON.stringify(data)}`);
    return data;
  };
}

async function readMta(queryUrl) {
  const response = await fetch(queryUrl, { redirect: "error", signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`MTA returned HTTP ${response.status}.`);
  const sourceText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await response.arrayBuffer());
  return { queryUrl, sourceText, retrievedAt: new Date().toISOString() };
}

export async function closeNycFebruaryForecast({ request = createRequest(), forecastSlug = liveSlug,
  review, publish = false, fixtureExtract } = {}) {
  const registration = await request("intervention-forecasts", { query: { slug: forecastSlug } });
  const { protocol } = registration;
  const period = protocol.timeHorizon;
  const [outcome] = protocol.outcomes;
  const fixture = outcome?.feed?.kind === "fixture" && forecastSlug !== liveSlug;
  if (protocol.procedure !== "linear-gaussian-continuation-v1" || protocol.outcomes.length !== 1 ||
      outcome.slug !== "crz-daily-mean" || outcome.feed?.series !== "t6yz-b64h" ||
      outcome.feed.timeZone !== timeZone || !period.start.endsWith("-02-01") ||
      (!fixture && (forecastSlug !== liveSlug || outcome.feed.kind !== "observed" ||
        period.start !== "2027-02-01" || period.end !== "2027-02-28" || fixtureExtract ||
        localDate.format(new Date(registration.provenance.createdAt)) >= period.start))) {
    throw new Error("Use the pinned pre-window NYC February registration or a separate NYC continuation fixture.");
  }
  const today = localDate.format(new Date());
  const blocked = (status, reason, detail) => ({ status, reason, detail, forecastSlug,
    outcome: { outcome: outcome.slug, status: "missing", reason, detail, coverageGaps: [] } });
  if (!fixture && today <= period.end) {
    return blocked("pending", "not-yet-available", `The New York observation window ends on ${period.end}.`);
  }
  if (!review || review.periodStart !== period.start || review.periodEnd !== period.end ||
      !Number.isFinite(Date.parse(review.reviewedAt)) || (!fixture && (
        localDate.format(new Date(review.reviewedAt)) <= period.end || Date.parse(review.reviewedAt) > Date.now()))) {
    return blocked("pending", "not-yet-available", "A dated Phase 1 and feed coverage review must cover the entire observation window.");
  }
  let deviations;
  let coverage;
  try {
    deviations = readChecks("Phase 1", phaseChecks, review.phase);
    coverage = readChecks("feed scope", feedChecks, review.feed);
  } catch (error) {
    return blocked("pending", "not-yet-available", error.message);
  }
  for (const [name, checks] of [["Phase 1", deviations], ["MTA feed", coverage]]) {
    const failures = checks.filter(({ status }) => status !== "none-detected");
    if (failures.length) {
      return blocked("ineligible", "ineligible", `${name} has confirmed or unresolved material changes. ${failures
        .map(({ assumption, status, explanation }) => `${assumption} (${status}): ${explanation}`).join(" ")}`);
    }
  }
  const { reports } = await request(implementationPath, { query: { forecastSlug } });
  const superseded = new Set(reports.map(({ supersedesId }) => supersedesId));
  const conflicting = reports.find(({ id, slug, snapshot }) => !superseded.has(id) && slug !== review.supersedesReportSlug &&
    snapshot.version === 1 && snapshot.kind === "implementation" && snapshot.periodStart <= period.end &&
    snapshot.periodEnd >= period.start &&
    (!snapshot.deviations.length || snapshot.deviations.some(({ status }) => status !== "none-detected")));
  if (conflicting) {
    return blocked("ineligible", "ineligible", `Implementation report ${conflicting.slug} has unresolved or confirmed deviations.`);
  }

  const [{ forecasts: [forecast] }] = registration.predictions;
  const [anchor, release] = await Promise.all([
    request(`dataset-evidence/${outcome.anchorEvidenceId}`), request(`releases/${forecast.release.id}`),
  ]);
  const { domain } = anchor.dataset;
  assert.ok(fixture ? domain.startsWith("nyc-congestion-pricing") && domain.endsWith("-fixture") : domain === "nyc-congestion-pricing");
  assert.equal(release.snapshotSha256, forecast.release.snapshotSha256);
  assert.equal(anchor.id, outcome.anchorEvidenceId);
  assert.equal(anchor.observation.value, forecast.referenceMean);
  const { metadata, transformations, sourceSha256 } = await request("datasets", { query: {
    domain, slug: anchor.dataset.slug, version: anchor.dataset.version,
  } });
  assert.equal(sourceSha256, anchor.dataset.sourceSha256);
  const { sourceFormat, rollingWindow, ...sourceMetadata } = metadata;
  assert.equal(sourceFormat, "daily-count-window-v1");
  assert.equal(rollingWindow.timeZone, timeZone);
  assert.equal(metadata.sourceUrl, outcome.sourceUrl);
  const transform = transformations.find(({ slug, version }) => slug === outcome.transformation.slug &&
    version === outcome.transformation.version);
  assert.equal(transform?.kind, "identity");
  const url = new URL(rollingWindow.queryUrl);
  assert.equal(`${url.origin}${url.pathname}`, feedPath);
  const after = new Date(Date.parse(period.end) + dayMs).toISOString().slice(0, 10);
  url.searchParams.set("$where", `toll_date >= '${period.start}T00:00:00' AND toll_date < '${after}T00:00:00'`);
  url.searchParams.set("$limit", "31");
  const queryUrl = url.href;
  if (fixture && !fixtureExtract) throw new Error("Fixture closeout requires a synthetic extract.");

  let extract;
  let mean;
  try {
    extract = await (fixture ? fixtureExtract(queryUrl) : readMta(queryUrl));
    if (extract.queryUrl !== queryUrl) return blocked("ineligible", "ineligible", "The extract query differs from the registered benchmark selection.");
    if (!text(extract.sourceText) || !Number.isFinite(Date.parse(extract.retrievedAt))) throw new Error("The extract or its vintage is unavailable.");
    mean = checkExtract(extract.sourceText, period);
  } catch (error) {
    return blocked("pending", "not-yet-available", `MTA intake: ${error.message}`);
  }
  const digest = sha256(extract.sourceText);
  const prepared = { status: "ready", forecastSlug, queryUrl, sourceSha256: digest, retrievedAt: extract.retrievedAt,
    observedMean: mean, release: forecast.release, benchmarkId: anchor.id };
  if (!publish) return prepared;

  const { reportSlug, evaluationSlug, supersedesReportSlug, supersedesEvaluationSlug } = review;
  if (![reportSlug, evaluationSlug].every(slug) || [supersedesReportSlug, supersedesEvaluationSlug]
    .some((value) => value !== undefined && !slug(value))) throw new Error("Provide valid report and evaluation slugs.");
  const datasetSlug = `mta-crz-${period.start.slice(0, 7)}-outcome`;
  const previous = supersedesEvaluationSlug && await request(evaluationPath, { query: { forecastSlug, slug: supersedesEvaluationSlug } });
  const previousDataset = previous?.snapshot.outcomes[0].evidence?.dataset;
  if (previous && (previousDataset?.slug !== datasetSlug || previousDataset.sourceSha256 === digest)) {
    throw new Error("A reissued outcome must change the extract for the same dataset.");
  }
  const provenance = { source: "MTA CRZ vehicle entries and documented Phase 1 review",
    rationale: "Close out the archived conditional February forecast against the registered outcome." };
  const reportBody = { ...provenance, forecastSlug, slug: reportSlug, kind: "implementation",
    periodStart: period.start, periodEnd: period.end, sourceUrl: review.phase["rates-and-payment"].references[0],
    implementation: `Phase 1 review completed ${review.reviewedAt}. ${coverage.map(({ explanation }) => explanation).join(" ")}`,
    deviations, measurements: [], unknowns: [], coverageGaps: [],
    ...(supersedesReportSlug && { supersedesSlug: supersedesReportSlug }) };
  const lookup = (path, query) => request(path, { query, missing: true });
  const report = (await lookup(implementationPath, { forecastSlug, reportSlug }))?.report;
  if (report) {
    for (const field of ["kind", "periodStart", "periodEnd", "sourceUrl", "implementation", "deviations"]) {
      assert.deepEqual(report.snapshot[field], reportBody[field], "Existing implementation report differs. Use a linked correction.");
    }
  }
  const versionQuery = { domain, slug: datasetSlug, version: (previousDataset?.version ?? 0) + 1 };
  const version = await lookup("datasets", versionQuery) ?? await request("datasets", { body: {
    ...provenance, domain, slug: datasetSlug, label: `February NYC CRZ entries · ${period.start.slice(0, 4)}`,
    ...(previousDataset && { expectedVersion: previousDataset.version }),
    sourceAdapter: sourceFormat, sourceText: extract.sourceText, transformations: [transform],
    metadata: { ...sourceMetadata, sourceRelease: extract.retrievedAt, collectionPeriod: outcome.collectionPeriod,
      sourceSelection: `${fixture ? "Synthetic fixture" : "Bounded MTA daily response"} SHA-256 ${digest}. ${coverage
        .map(({ explanation }) => explanation).join(" ")}`,
      rollingWindow: { ...rollingWindow, kind: outcome.feed.kind, period, queryUrl } },
  } });
  assert.equal(version.sourceSha256, digest, "Existing extract differs. Use a linked evaluation correction.");
  const { records: [evidence] } = await request("dataset-evidence", { body: {
    ...provenance, datasetId: version.datasetId, datasetVersion: version.version, target: outcome.target,
    rowKeys: [outcome.rowKey], transformationSlug: transform.slug,
  } });
  assert.equal(evidence.observation.value, mean);
  const savedReport = report ?? await request(implementationPath, { body: reportBody });
  const evaluation = await lookup(evaluationPath, { forecastSlug, slug: evaluationSlug }) ?? await request(evaluationPath, { body: {
    ...provenance, forecastSlug, slug: evaluationSlug, ...(previous && { supersedesSlug: previous.slug }),
    limitations: "One monthly predictive comparison under continued Phase 1. The count is limited to recorded entries and the model interval is nominal.",
    outcomes: [{ outcome: outcome.slug, status: "observed", evidenceId: evidence.id, coverageGaps: [] }],
  } });
  const [score] = evaluation.snapshot.outcomes;
  assert.equal(score.status, "scored");
  assert.equal(score.evidence.id, evidence.id);
  assert.equal(evaluation.supersedesId, previous?.id ?? null);
  assert.ok(evaluation.snapshot.implementationReports.some(({ id }) => id === savedReport.id));
  const replayInputs = score.comparisonInputs;
  const replayed = await request("inference/comparison/replay", { body: replayInputs });
  assert.deepEqual(replayed, { inputs: replayInputs, scores: score.scores, baselineScore: score.baselineScore });
  return { ...prepared, status: "scored", evaluationId: evaluation.id, evaluationSlug, replayInputs };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const reviewPath = args.find((arg) => arg !== "--publish");
  const review = reviewPath && JSON.parse(await readFile(reviewPath, "utf8"));
  console.log(JSON.stringify(await closeNycFebruaryForecast({ review, publish: args.includes("--publish") }), null, 2));
}
