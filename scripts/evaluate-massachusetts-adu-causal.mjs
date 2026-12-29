import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const base = process.env.KNOWLEDGE_DATASET_BASE_URL ?? "http://127.0.0.1:3000";
const token = process.env.KNOWLEDGE_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const endpoint = "/api/knowledge/causal-evaluations";
const slug = "massachusetts-adu-2025-causal-evaluation";
const replaySlug = "massachusetts-adu-2025-replay";

async function request(path, { body, allowMissing = false } = {}) {
  const response = await fetch(new URL(path, base), {
    signal: AbortSignal.timeout(30_000),
    ...(body && {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ source: "Archived Massachusetts ADU replay and quasi-experimental comparisons", ...body }),
    }),
  });
  if (allowMissing && response.status === 404) return null;
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response.json();
}

const exposure = { status: "limited",
  rationale: "The statewide rent-burden observation includes Boston and January 2025 before the policy took effect. Approvals and certificates cover different stages and do not identify net additional occupied ADUs." };
const interference = { status: "unverified",
  rationale: "The law was signed in 2024. Anticipatory behavior and spillovers across housing markets are possible and the annual data cannot resolve them." };
const confounding = { status: "unverified",
  rationale: "State-specific changes in income, rents, financing, and local housing policies can affect annual rent burden and remain unaccounted for." };

const review = await request(`${endpoint}?slug=${slug}`, { allowMissing: true }) ?? await request(endpoint, { body: {
  slug, replaySlug,
  estimand: {
    population: "Massachusetts renter-occupied units with a computed gross rent-to-income ratio in the statewide ACS, including Boston.",
    intervention: "First-year exposure of the statewide housing market to the Affordable Homes Act’s by-right accessory dwelling unit provision.",
    comparison: "The statewide outcome that would have occurred without the by-right provision, estimated separately by each archived comparison design.",
    outcome: "Share of renter-occupied units paying at least 30% of income in gross rent, in percentage points of change relative to the estimated no-policy outcome.",
  },
  comparisons: [
    {
      slug: "massachusetts-adu-2025-comparison",
      identificationAssumptions: {
        comparability: { status: "limited",
          rationale: "Absent the reform, Massachusetts rent burden would have changed in parallel with the equally weighted New Jersey and Pennsylvania comparison. Pre-policy trends and state-specific shocks limit that assumption." },
        exposure, interference, confounding,
      },
    },
    {
      slug: "massachusetts-adu-2025-synthetic-control",
      identificationAssumptions: {
        comparability: { status: "limited",
          rationale: "The fitted donor series must represent Massachusetts in the absence of reform. The fit puts all weight on New Jersey, and the archived donor omission reverses the estimated direction." },
        exposure, interference, confounding,
      },
    },
  ],
  interpretation: "The two comparison designs estimate effects in opposite directions, and both conditional sampling intervals include zero. The 2025 observation falls inside both model-based intervention intervals. The policy effect remains uncertain because of comparison sensitivity, exposure gaps, and unresolved confounding.",
  rationale: "Preserve the observed outcome, model predictions, and separate design-based contrasts with their identification assumptions.",
} });
assert.equal(review.snapshot.replaySlug, replaySlug);
assert.equal(review.snapshot.identification, "uncertain");
assert.deepEqual(review.snapshot.treatmentEffects.map(({ estimate }) => Math.sign(estimate)), [1, -1]);
console.log(new URL(`/policy-lab/causal-evaluations?slug=${slug}`, base).href);
