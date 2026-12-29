import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import pg from "pg";

const title = "NYC congestion pricing · Phase 1 continuation";
const framework = "phase-one-traffic-forecast";
const measure = "Mean daily Congestion Relief Zone entries";
const unit = "entries/day";
const rowKey = "manhattan-crz";
const outcomeSlug = "crz-daily-mean";
const transformationSlug = "mean-daily-count";
const phaseSource = "https://www.mta.info/document/158191#page=15";
const realSlug = "nyc-crz-february-2027-phase-one";
const fixtureSource = "NYC continuation forecast verification fixture";
const problemLabel = "Forecast February traffic under continued Phase 1";
const proposition = "Same-month year-over-year changes under Phase 1 can inform a forecast of the mean daily CRZ count.";

function fitMonthChange(history) {
  function moments(values) {
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
    return { mean, variance };
  }
  const errors = history.map(({ change }) => change);
  const { mean, variance } = moments(errors);
  const lagCovariance = errors.slice(1).reduce((sum, error, index) => sum + (error - mean) * (errors[index] - mean), 0) / errors.length;
  // One-lag Bartlett adjustment for uncertainty in the fitted mean. Negative estimates cannot narrow the interval.
  const meanVariance = (variance + Math.max(0, lagCovariance)) / errors.length;
  const backtest = history.slice(3).map(({ month, change }, index) => {
    const prior = moments(errors.slice(0, index + 3)).mean;
    return { month, baselineError: change, fittedError: change - prior };
  });
  return { mean, variance, lagCovariance, meanVariance, backtest };
}

export async function prepareNycForecast({ fixture = false, fixtureKey, baseUrl } = {}) {
  const base = new URL("/api/knowledge/", baseUrl ?? process.env.KNOWLEDGE_DATASET_BASE_URL ??
    process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://127.0.0.1:3000");
  const token = process.env.KNOWLEDGE_WRITE_TOKEN ?? process.env.KNOWLEDGE_TEST_WRITE_TOKEN ??
    (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
  const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL ?? (await readFile(".amp-dev/knowledge-database-url", "utf8")).trim();
  if (!["127.0.0.1", "localhost", "[::1]"].includes(base.hostname) ||
      !["127.0.0.1", "localhost", "[::1]"].includes(new URL(databaseUrl).hostname)) {
    throw new Error("Use a local app and local knowledge database for this workspace publication workflow.");
  }
  if (fixtureKey !== undefined && (!fixture || !/^[a-z0-9]{1,20}$/.test(fixtureKey))) throw new Error("Invalid fixture scope.");
  const suffix = fixtureKey ? `-${fixtureKey}-fixture` : "-fixture";
  const scope = { domain: fixture ? `nyc-congestion-pricing${suffix}` : "nyc-congestion-pricing", framework };
  const slug = fixture ? `nyc-crz-phase-one${suffix}` : realSlug;
  const source = fixture ? fixtureSource : "MTA rolling CRZ count feed · NYC Phase 1 continuation";
  const provenance = JSON.parse(await readFile(new URL("../research/nyc-congestion-pricing-training-provenance.json", import.meta.url), "utf8"));
  const bytes = await readFile(new URL("../research/nyc-congestion-pricing-training.json", import.meta.url));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), provenance.sha256);
  const rows = JSON.parse(bytes);
  const months = new Map();
  for (const row of rows) {
    const month = row.day.slice(0, 7);
    if (!months.has(month)) months.set(month, []);
    months.get(month).push(row);
  }

  async function request(path, { query, body, missing = false } = {}) {
    const url = new URL(path, base);
    if (query) url.search = new URLSearchParams(query);
    const result = await fetch(url, { signal: AbortSignal.timeout(45_000), ...(body && {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ source, rationale: "Publish immutable daily counts, monthly fit, and a prospective continuation forecast.", ...body }),
    }) });
    if (missing && result.status === 404) return null;
    const response = await result.json();
    if (!result.ok) throw new Error(`${path}: ${result.status} ${JSON.stringify(response)}`);
    return response;
  }

  const existing = await request("intervention-forecasts", { query: { slug }, missing: true });
  const forecastYear = fixture ? Math.max(2027, Number(new Intl.DateTimeFormat("en-US", {
    year: "numeric", timeZone: provenance.timeZone,
  }).format(new Date())) + 1) : 2027;
  const horizon = existing?.protocol.timeHorizon ?? { start: `${forecastYear}-02-01`, end: `${forecastYear}-02-${
    new Date(Date.UTC(forecastYear, 2, 0)).getUTCDate()}` };

  async function importWindow(datasetSlug, period, observations, target, expectedVersion) {
    const versionNumber = expectedVersion ? expectedVersion + 1 : 1;
    const query = { domain: scope.domain, slug: datasetSlug, version: versionNumber };
    const liveQuery = new URL(provenance.queryUrl);
    const after = new Date(Date.parse(period.end) + 86_400_000).toISOString().slice(0, 10);
    liveQuery.searchParams.set("$where", `toll_date >= '${period.start}T00:00:00' AND toll_date < '${after}T00:00:00'`);
    liveQuery.searchParams.set("$limit", "31");
    const synthetic = fixture && datasetSlug.startsWith("fixture-outcome");
    const sourceText = JSON.stringify(observations);
    const version = await request("datasets", { query, missing: true }) ?? await request("datasets", { body: {
      domain: scope.domain, slug: datasetSlug, label: `${synthetic ? "Synthetic fixture" : "MTA CRZ entries"} · ${period.start.slice(0, 7)}`,
      ...(expectedVersion && { expectedVersion }), sourceAdapter: "daily-count-window-v1", sourceText,
      metadata: {
        sourceUrl: provenance.sourceUrl, sourceRelease: synthetic ? `Synthetic test extract v${versionNumber}` : provenance.retrievedAt,
        sourceSelection: synthetic ? "Generated fixture daily groups. This data is exclusively for software tests." :
          `Monthly subset of the pinned MTA training extract SHA-256 ${provenance.sha256}.`,
        collectionPeriod: `${period.start} to ${period.end}`, population: "All recorded vehicle classes and all hours.",
        geographicScope: "Recorded entries into the Manhattan CRZ. Excluded-roadway entries are outside the aggregation.",
        samplingMethod: "Sum crz_entries over each local date. Divide the sum of daily totals by the number of dates.",
        limitations: "Interval and null checks cover returned source groups. Per-crossing detection completeness is unavailable.",
        missingness: "All expected local dates and distinct ten-minute labels are present, with no null source values.",
        keyColumn: rowKey, columns: [{ key: transformationSlug, label: measure, unit, coding: "Mean of complete daily counts." }],
        missingTokens: [], rollingWindow: {
          series: provenance.series, period, timeZone: provenance.timeZone, kind: fixture ? "fixture" : "observed",
          queryUrl: synthetic ? "https://example.org/amp-fixtures/nyc-crz/daily-counts" : liveQuery.href,
        },
      },
      transformations: [{ slug: transformationSlug, version: 1, label: measure, kind: "identity", column: transformationSlug,
        rationale: "Expose the mean computed by the versioned daily-count adapter for the registered geography." }],
    } });
    assert.equal(version.sourceText, sourceText);
    const { records: [evidence] } = await request("dataset-evidence", { body: {
      datasetId: version.datasetId, datasetVersion: version.version, target, rowKeys: [rowKey], transformationSlug,
    } });
    return evidence;
  }

  async function publishRelease() {
    const graph = await request("graph", { query: scope, missing: true });
    const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 3000 });
    let domain;
    let target;
    let problem;
    let claim;
    try {
      const { rows: [record] } = await pool.query("select id from scientific_knowledge.domains where slug = $1", [scope.domain]);
      domain = record ?? await request("domains", { body: { slug: scope.domain,
        name: fixture ? "NYC congestion pricing (verification fixture)" : "NYC congestion pricing" } });
      async function define(entityKind, label, description) {
        const { rows: [definition] } = await pool.query(`
          select entity_id as "entityId", definition_id as "definitionId", revision
          from scientific_knowledge.definition_revisions where domain_id = $1 and label = $2 order by revision desc limit 1
        `, [domain.id, label]);
        const { entityId, definitionId, revision } = definition ?? await request("definitions", { body: {
          domainId: domain.id, entityKind, label, description,
        } });
        return { entityId, definitionId, revision };
      }
      target = await define("observed_variable", measure,
        "Mean local-calendar-day total of MTA CRZ crossing records in a complete monthly window.");
      problem = await define("problem", problemLabel, "Predict the February mean conditional on continued operation under Phase 1.");
      const { rows: [storedClaim] } = await pool.query(`
        select claim_id as "claimId", revision from scientific_knowledge.claim_revisions
        where domain_id = $1 and proposition = $2 and sealed_at is not null order by revision desc limit 1
      `, [domain.id, proposition]);
      claim = storedClaim ?? await request("claims", { body: {
        domainId: domain.id, proposition, status: "hypothesized", scope: "Recorded Manhattan CRZ entries under Phase 1.",
        participants: [{ entityId: problem.entityId, role: "problem" }],
      } });
    } finally {
      await pool.end();
    }
    const frameworkRecord = graph?.framework ?? await request("frameworks", { body: {
      domainId: domain.id, slug: framework, name: title,
    } });
    const revision = graph?.claims.some(({ id }) => id === claim.claimId) ? frameworkRecord.revision :
      (await request("membership", { body: { frameworkId: frameworkRecord.id, expectedRevision: frameworkRecord.revision,
        definitions: [target, problem].map((definition) => ({ ...definition, role: "adopts" })),
        claims: [{ claimId: claim.claimId, revision: claim.revision, role: "proposes" }], claimLinks: [] } })).revision;
    const evidence = new Map();
    for (const [month, daily] of months) {
      const period = { start: daily[0].day.slice(0, 10), end: daily.at(-1).day.slice(0, 10) };
      evidence.set(month, await importWindow(`mta-crz-${month}`, period, daily, target));
    }
    const baseline = evidence.get("2026-02");
    const historicalChanges = [...months.keys()].filter((month) => month.startsWith("2026-") && month > "2026-02")
      .map((month) => ({ month, change: evidence.get(month).observation.value - evidence.get(`2025-${month.slice(5)}`).observation.value }));
    const fit = fitMonthChange(historicalChanges);
    const assumptions = `One-month-mean Gaussian forecast with prior-year February as a fixed offset. Apply the mean year-over-year change in March–November 2026, assuming the changes are exchangeable across seasons under Phase 1 after annual seasonality is removed. Whole-month errors carry within-month dependence. Add a nonnegative one-lag Bartlett adjustment for uncertainty of the fitted mean. Policy, calendar and sensing shifts remain unmodeled. Fit and rolling-origin diagnostics (entries/day, variances in squared units): ${JSON.stringify(fit)}`;
    const model = await request("structural-models", { body: { ...scope, revision, label: title,
      specification: { kind: "linear-gaussian", assumptions, equations: [{ variable: target, parents: [],
        intercept: baseline.observation.value + fit.mean, noiseVariance: fit.variance + fit.meanVariance }] },
    } });
    const release = await request("releases", { body: {
      ...scope, revision, title: fixture ? `${title} (verification fixture)` : title, structuralModel: { id: model.id, revision: model.revision },
      trainingEvidenceIds: [...evidence.values()].map(({ id }) => id),
      gaussianMeasurement: { target, contextRowKey: rowKey, variance: 1, unit,
        assumptions: "Identity mapping onto entries/day with a one-square-unit numerical allowance. Feed uncertainty is unquantified." },
    } });
    return { release, baseline };
  }

  let registration = existing;
  if (!registration) {
    const { releases } = await request("releases", { query: scope });
    const saved = releases.find(({ title: label }) => label === (fixture ? `${title} (verification fixture)` : title));
    const { release, baseline } = saved ? {
      release: saved,
      baseline: (await request(`releases/${saved.id}`)).snapshot.trainingEvidence.find(
        ({ dataset }) => dataset.collectionPeriod === "2026-02-01 to 2026-02-28"),
    } : await publishRelease();
    registration = await request("intervention-forecasts", { body: {
      slug, population: "All recorded vehicle classes and hours.",
      geography: "Manhattan Congestion Relief Zone, excluding roadway-only entries.",
      intervention: "Continuation of the Phase 1 schedule for tolls, credits and exemptions.",
      comparisonCondition: "Prior-year February mean from the same toll regime and acquisition contract.",
      timeHorizon: horizon, scenario: { kind: "continuation", assumptions: "Phase 1 and the CRZ measurement scope continue throughout the month.", sourceUrl: phaseSource },
      scoring: "absolute-error-and-95-percent-coverage-v1",
      anchorEvidenceIds: [baseline.id], releases: [{ id: release.id, snapshotSha256: release.snapshotSha256 }],
      outcomes: [{ slug: outcomeSlug, anchorEvidenceId: baseline.id, measure, collectionPeriod: `${horizon.start} to ${horizon.end}`,
        sourceUrl: provenance.sourceUrl }],
    } });
  }
  return { registration, request, importWindow, scope };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] !== "--live") throw new Error("Specify --live to publish and register the February 2027 forecast.");
  const { registration } = await prepareNycForecast();
  const { forecastMean, predictiveInterval95, referenceMean, release } = registration.predictions[0].forecasts[0];
  console.log(JSON.stringify({ registration: registration.slug, release, referenceMean, forecastMean, predictiveInterval95 }, null, 2));
}
