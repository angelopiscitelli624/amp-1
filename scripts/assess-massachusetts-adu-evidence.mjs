import { readFile } from "node:fs/promises";

const base = process.env.KNOWLEDGE_DATASET_BASE_URL ?? "http://127.0.0.1:3000";
const token = process.env.KNOWLEDGE_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const route = "/api/knowledge/research/evidence-quality";

async function request(path, { body, allowMissing = false } = {}) {
  const response = await fetch(new URL(path, base), {
    signal: AbortSignal.timeout(30_000),
    ...(body && {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  if (allowMissing && response.status === 404) return null;
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response.json();
}

const research = await request("/api/knowledge/research?question=massachusetts-adu-rent-burden", { allowMissing: true });
const study = research?.studies.find(({ slug }) => slug === "2025-retrospective-replay");
const outcome = study?.evidence.find(({ role }) => role === "outcome");
if (!study || outcome?.kind !== "dataset-derived-observation") {
  throw new Error("Register the Massachusetts ADU replay with scripts/register-massachusetts-adu-research.mjs first.");
}

const evidence = { kind: outcome.kind, id: outcome.id };
const record = await request(`/api/knowledge/dataset-evidence/${outcome.id}`);
const { dataset, observation, sourceCells, transformation } = record;
const notComputed = sourceCells.find(({ columnKey }) => columnKey === "B25070_E011")?.value;
const total = sourceCells.find(({ columnKey }) => columnKey === "B25070_E001")?.value;
if (dataset.slug !== "acs-2025-massachusetts-rent-burden" || observation.rowKey !== "0400000US25" ||
    transformation.slug !== "rent-burden-30-plus" || typeof notComputed !== "number" || typeof total !== "number" ||
    notComputed < 0 || notComputed >= total) {
  throw new Error("The study outcome does not match the statewide B25070 evidence used by this review.");
}

const query = new URLSearchParams({ studyId: study.id, kind: evidence.kind, evidenceId: evidence.id });
const prior = await request(`${route}?${query}`, { allowMissing: true });
const source = `${dataset.sourceRelease}, ${dataset.slug} v${dataset.version}, row ${observation.rowKey}, and the registered ADU retrospective replay.`;
const dimensions = {
  "sampling-quality": {
    status: "limited",
    finding: "The ACS estimate is weighted from a housing-unit address sample. The source excerpt retains published component margins of error, and the derived percentage has no published or calculated margin of error in this record.",
  },
  "measurement-validity": {
    status: "supported",
    finding: "B25070 measures gross rent relative to household income. The transformation measures the share at or above 30 percent among renter-occupied units with a computed ratio, which matches the study's statewide outcome.",
  },
  coverage: {
    status: "limited",
    finding: "The statewide annual estimate includes Boston and January 2025. The study's policy coverage and effective period are narrower.",
  },
  bias: {
    status: "insufficient-evidence",
    finding: "The statewide aggregates cannot quantify how the rent burden of units with an uncomputed ratio differs from that of included units, or the direction and size of any resulting selection bias.",
  },
  missingness: {
    status: "limited",
    finding: "The inputs needed to compute the ratio are present. The published not-computed count is excluded from the denominator, so the estimate applies to units with a computed ratio.",
  },
  replicability: {
    status: "supported",
    finding: "The pinned source row, input cells, and versioned transformation reproduce the published derived observation. Independent empirical replication would require a separate dataset or collection.",
  },
  "source-reliability": {
    status: "supported",
    finding: "The versioned source excerpt attributes its estimates and component margins of error to the U.S. Census Bureau's ACS Table B25070 and records the source file URL and fingerprint.",
  },
  "methodological-limitations": {
    status: "limited",
    finding: "The point estimate can be compared with the retrospective model forecasts. The statewide comparison provides no counterfactual for the ADU policy and does not identify a causal effect.",
  },
};

let latest = prior?.assessment;
if (!latest) {
  latest = await request(route, { body: {
    studyId: study.id, evidence, dimensions, source,
    rationale: "Assess the statewide observation for the retrospective comparison against the two model forecasts.",
  } });
}

if (latest.version === 1 && latest.provenance.source === source &&
    Object.entries(dimensions).every(([key, entry]) =>
      latest.dimensions[key]?.status === entry.status && latest.dimensions[key]?.finding === entry.finding)) {
  const count = new Intl.NumberFormat("en-US");
  latest = await request(route, { body: {
    studyId: study.id, evidence, expectedVersion: 1, source,
    rationale: "Document the exact denominator exclusions from the pinned source cells.",
    dimensions: {
      ...dimensions,
      missingness: {
        status: "limited",
        finding: `The transformation excludes ${count.format(notComputed)} of ${count.format(total)} renter-occupied units with a ratio coded as not computed in Table B25070. The denominator is ${count.format(total - notComputed)} units with a computed ratio.`,
      },
    },
  } });
}

query.set("version", String(latest.version));
console.log(new URL(`/research/evidence-quality?${query}`, base).href);
