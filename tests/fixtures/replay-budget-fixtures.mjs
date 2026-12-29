import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { prepareGaussianPoissonFixture } from "./gaussian-poisson.mjs";
import { preparePoissonFixture } from "./poisson-release.mjs";

export const executionReplayPath = "inference/execution/replay";

export async function prepareReplayBudgetFixtures(baseUrl, token) {
  assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(new URL(baseUrl).hostname), "Use a disposable loopback app.");
  const base = new URL("/api/knowledge/", baseUrl);
  async function request(path, status, body) {
    const response = await fetch(new URL(path, base), {
      signal: AbortSignal.timeout(30_000),
      ...(body && { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ source: "Replay budget fixture", rationale: "Measure a released, pinned workload.", ...body }) }),
    });
    const text = await response.text();
    assert.equal(response.status, status, `${path}: ${text}`);
    return JSON.parse(text);
  }
  async function inference(releaseId, evidenceIds = []) {
    const query = new URLSearchParams({ format: "execution-v1" });
    for (const id of evidenceIds) query.append("evidenceId", id);
    return request(`releases/${releaseId}/inference?${query}`, 200);
  }

  const archive = await request("structural-intervention-evaluations?slug=massachusetts-adu-2025-replay", 200);
  const { forecasts, anchorEvidence } = archive.snapshot;
  const adu = await inference(forecasts[0].release.id, anchorEvidence.map(({ id }) => id));

  const permits = JSON.parse(await readFile(new URL("../../examples/synthetic-adu-permits.json", import.meta.url), "utf8"));
  const { candidate, composition, observations } = await prepareGaussianPoissonFixture(request, permits);
  const composedRelease = await request("releases", 201, { ...candidate, composition });
  const composed = await inference(composedRelease.id, [observations[1].record.id]);

  const checkouts = JSON.parse(await readFile(new URL("../../examples/synthetic-library-checkouts.json", import.meta.url), "utf8"));
  // A third training branch keeps the slope identified in each single-row refit.
  checkouts.sourceText += "river-2025|12|122|0.11\nhill-2027|13|135|0.07\nlake-2027|24|110|0.18\n";
  const { scope, specification } = await preparePoissonFixture(request, checkouts, "Synthetic library checkouts");
  const libraryRelease = await request("releases", 201, { ...scope, title: "Library checkout forecast", poissonModel: {
    ...specification, interceptPrior: { lower: -5, upper: 1, rationale: "Bound checkout rates per open hour." },
  } });
  const library = await inference(libraryRelease.id);
  const countEvidenceId = specification.rows.find(({ role }) => role === "holdout").countEvidenceId;

  return [
    { name: "ADU Gaussian", path: executionReplayPath, input: adu.request, expected: adu },
    { name: "Synthetic ADU permits refits", path: `${executionReplayPath}?diagnostic=gaussian-poisson-training-row-omission-v1`, input: composed.request },
    { name: "Library Poisson", path: executionReplayPath, input: library.request, expected: library },
    { name: "Library Poisson refits", path: `${executionReplayPath}?diagnostic=poisson-training-row-omission-v1&countEvidenceId=${countEvidenceId}`,
      input: library.request },
  ];
}
