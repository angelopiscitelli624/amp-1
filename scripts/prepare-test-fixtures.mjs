import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";

const base = new URL(process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://127.0.0.1:3000");
if (!["127.0.0.1", "localhost", "[::1]"].includes(base.hostname)) {
  throw new Error("Use a loopback app backed by a disposable database to publish test fixtures.");
}
execFileSync(process.execPath, ["tests/check-prerequisites.mjs"], { stdio: "inherit" });
const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ??
  (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const domain = "housing-affordability";

for (const [framework, revision, title] of [
  ["supply-constraints", 2, "Housing supply toy model"],
  ["demand-and-financing", 1, "Housing demand and financing toy model"],
]) {
  const endpoint = new URL("/api/knowledge/releases", base);
  endpoint.search = new URLSearchParams({ domain, framework });
  const listing = await fetch(endpoint, { signal: AbortSignal.timeout(15_000) });
  if (!listing.ok) throw new Error(`Could not list ${framework} releases: HTTP ${listing.status}.`);
  if ((await listing.json()).releases.some(({ frameworkRevision }) => frameworkRevision === revision)) continue;
  endpoint.search = "";
  const publication = await fetch(endpoint, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ domain, framework, revision, title, source: "Housing affordability demo fixture",
      rationale: "Publish the seeded housing framework revision for reproducible inference tests." }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!publication.ok) throw new Error(`Could not publish ${framework}: HTTP ${publication.status} ${await publication.text()}`);
}

const steps = [
  ["compare-acs-housing-models", "--with-indicators"],
  ["evaluate-massachusetts-adu"],
  ["assess-massachusetts-adu-measurement"],
  ["record-massachusetts-adu-calibration-attempt"],
  ["compare-massachusetts-adu-controls"],
  ["compare-massachusetts-adu-controls", "--synthetic"],
  ["evaluate-massachusetts-adu-causal"],
  ["register-massachusetts-adu-research"],
  ["assess-massachusetts-adu-evidence"],
  ["record-massachusetts-adu-findings"],
  ["review-massachusetts-adu-successor"],
  ["register-massachusetts-adu-scenarios"],
  ["register-massachusetts-adu-labor"],
  ["register-massachusetts-adu-protocol"],
  ["record-massachusetts-adu-implementation"],
  ["evaluate-massachusetts-adu-outcomes"],
];
for (const [script, ...args] of steps) {
  console.log(`Preparing test fixture with ${script} ${args.join(" ")}`.trimEnd());
  execFileSync(process.execPath, [`scripts/${script}.mjs`, ...args], {
    stdio: "inherit",
    env: { ...process.env, KNOWLEDGE_DATASET_BASE_URL: base.href, KNOWLEDGE_TEST_BASE_URL: base.href,
      KNOWLEDGE_WRITE_TOKEN: token, KNOWLEDGE_TEST_WRITE_TOKEN: token },
  });
}
