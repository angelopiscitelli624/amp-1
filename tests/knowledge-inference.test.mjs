import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const base = process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://localhost:3000";
const api = `${base}/api/knowledge/releases`;

async function read(url, expectedStatus = 200) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  const text = await response.text();
  assert.equal(response.status, expectedStatus, text);
  return { text, data: JSON.parse(text) };
}

function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-12, `Expected ${expected}, received ${actual}`);
}

test("housing toy posterior matches hand-calculated weights and exact published sources", async () => {
  const { data } = await read(`${api}?domain=housing-affordability&framework=supply-constraints`);
  const published = data.releases.find(({ frameworkRevision }) => frameworkRevision === 2);
  assert.ok(published, "Publish housing supply framework revision 2 in the Knowledge workspace before running this test.");
  const releaseUrl = `${api}/${published.id}`;
  const before = await read(releaseUrl);
  const inferenceUrl = `${releaseUrl}/inference`;
  const { text, data: result } = await read(inferenceUrl);
  assert.deepEqual(result.model, { id: "housing-supply-toy", version: 2, method: "exact-enumeration", assignments: 16 });
  assert.equal(result.release.id, published.id);
  assert.equal(result.release.snapshotSha256, before.data.snapshotSha256);
  assert.equal(result.release.frameworkRevision, 2);
  assert.deepEqual(result.observation.likelihood, { active: 0.8, inactive: 0.2 });
  // Before-signal assignment masses with common denominator 400:
  // 126, 42, 84, 28, 54, 18, 108, 18 in (supply, housing, reform) bit order.
  // The positive signal makes the last four masses four times as large relative to the first four.
  close(result.observation.probability, 1072 / (5 * 478));
  const expected = {
    "Constrained supply response": [0.30, 198 / 478, 792 / 1072],
    "Housing affordability": [0.40, 238 / 478, 616 / 1072],
    "Permit reform proposal": [0.25, 106 / 478, 214 / 1072],
    "Changing financing conditions": [0.30, .30, .30],
  };
  function artifact(source) {
    assert.equal(source.releaseId, published.id);
    return source.snapshotPointer.slice(1).split("/").reduce((value, key) => value[key], before.data.snapshot);
  }
  assert.equal(result.marginals.length, 4);
  for (const row of result.marginals) {
    const [prior, baseline, posterior] = expected[row.label];
    assert.equal(row.priorActive, prior);
    close(row.baselineActive, baseline);
    close(row.posteriorActive, posterior);
    assert.equal(artifact(row.source).id, row.source.definitionId);
    assert.equal(artifact(row.source).revision, row.source.revision);
  }
  assert.equal(result.observation.variableId, result.marginals.find(({ label }) => label === "Constrained supply response").id);
  assert.equal(artifact(result.observation.source).label, "Constrained supply response");
  assert.deepEqual(result.factors.map(({ weight }) => weight.whenAllActive).sort(), [0.5, 3]);
  for (const factor of result.factors) {
    assert.equal(factor.weight.otherwise, 1);
    assert.equal(artifact(factor.source).id, factor.source.claimId);
    assert.equal(artifact(factor.source).revision, factor.source.revision);
    for (const participant of factor.participants) {
      assert.equal(artifact(participant.source).claimId, factor.source.claimId);
      assert.equal(artifact(participant.source).entityId,
        result.marginals.find(({ id }) => id === participant.variableId).source.entityId);
    }
  }
  assert.equal((await read(inferenceUrl)).text, text);
  assert.equal((await read(releaseUrl)).text, before.text);
  await read(`${api}/invalid/inference`, 400);
  await read(`${api}/00000000-0000-0000-0000-000000000000/inference`, 404);
});

test("both releases condition on the same definition and likelihood with different propagation", async () => {
  const url = `${base}/api/knowledge/inference/comparison`;
  const { text, data: { supply, demand } } = await read(url);
  const evidence = supply.observation.evidence;
  assert.deepEqual(demand.observation.evidence, evidence);
  assert.deepEqual((await read(`${base}/api/knowledge/evidence/${evidence.id}`)).data, evidence);
  assert.equal(evidence.observedValue, "positive");
  assert.equal(evidence.kind, "simulated-binary-observation");
  assert.ok(evidence.provenance.source);
  assert.ok(evidence.likelihoodRationale);
  assert.deepEqual(evidence.likelihood, { active: 0.8, inactive: 0.2 });
  assert.equal((await read(`${url}?evidenceId=${evidence.id}`)).text, text);
  assert.notEqual(supply.release.id, demand.release.id);
  assert.equal(demand.release.frameworkRevision, 1);
  assert.deepEqual(demand.model, { id: "housing-demand-toy", version: 1, method: "exact-enumeration", assignments: 8 });
  assert.equal(demand.observation.id, supply.observation.id);
  assert.equal(demand.observation.variableId, supply.observation.variableId);
  assert.deepEqual(demand.observation.likelihood, supply.observation.likelihood);
  assert.equal(demand.observation.source.definitionId, supply.observation.source.definitionId);
  close(demand.observation.probability, .38);
  const shared = (result) => result.marginals.find(({ id }) => id === result.observation.variableId);
  close(shared(supply).posteriorActive, 792 / 1072);
  close(shared(demand).baselineActive, .30);
  close(shared(demand).posteriorActive, 12 / 19);
  const demandBurden = demand.marginals.find(({ label }) => label === "Housing affordability");
  const supplyBurden = supply.marginals.find(({ label }) => label === "Housing affordability");
  assert.equal(demandBurden.source.entityId, supplyBurden.source.entityId);
  assert.notEqual(demandBurden.source.definitionId, supplyBurden.source.definitionId);
  close(supplyBurden.posteriorActive, 616 / 1072);
  close(demandBurden.baselineActive, 16 / 31);
  close(demandBurden.posteriorActive, 16 / 31);
  const financing = demand.marginals.find(({ label }) => label === "Changing financing conditions");
  close(financing.baselineActive, 27 / 62);
  close(financing.posteriorActive, 27 / 62);
  assert.equal(demand.factors.length, 1);
  assert.ok(demand.factors[0].participants.every(({ variableId }) => variableId !== demand.observation.variableId));
  for (const result of [supply, demand]) {
    const releaseUrl = `${api}/${result.release.id}`;
    const { data: release, text: snapshot } = await read(releaseUrl);
    assert.equal(result.release.snapshotSha256, release.snapshotSha256);
    for (const entry of [...result.marginals, ...result.factors, result.observation]) {
      const { source } = entry;
      assert.equal(source.releaseId, release.id);
      const artifact = source.snapshotPointer.slice(1).split("/").reduce((value, key) => value[key], release.snapshot);
      assert.equal(artifact.id, source.claimId ?? source.definitionId);
      assert.equal(artifact.revision, source.revision);
    }
    assert.deepEqual((await read(`${releaseUrl}/inference?evidenceId=${evidence.id}`)).data, result);
    assert.equal((await read(releaseUrl)).text, snapshot);
  }
  assert.equal((await read(url)).text, text);
  await read(`${url}?evidenceId=invalid`, 400);
  await read(`${url}?evidenceId=00000000-0000-0000-0000-000000000000`, 404);
});

test("a separate stored likelihood changes the rerun while preserving the default record", async () => {
  const url = `${base}/api/knowledge/inference/comparison`;
  const original = await read(url);
  const { evidence } = original.data.supply.observation;
  const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
  const response = await fetch(`${base}/api/knowledge/evidence`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      domainId: evidence.domainId, target: evidence.target, slug: `test-neutral-${randomUUID()}`,
      label: "Test neutral simulated signal", observedValue: "positive", likelihood: { active: 0.5, inactive: 0.5 },
      likelihoodRationale: "A neutral signal has the same chance under either definition state.",
      source: "Knowledge inference integration test", rationale: "Verify selection of a distinct record by ID.",
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const persisted = await response.json();
  assert.equal(response.status, 201, JSON.stringify(persisted));
  const neutral = (await read(`${url}?evidenceId=${persisted.id}`)).data;
  for (const kind of ["supply", "demand"]) {
    assert.deepEqual(neutral[kind].observation.evidence, persisted);
    assert.deepEqual(neutral[kind].release, original.data[kind].release);
    close(neutral[kind].observation.probability, 0.5);
    close(neutral.modelComparison[kind].posterior, 0.5);
    for (const row of neutral[kind].marginals) close(row.baselineActive, row.posteriorActive);
  }
  close(neutral.modelComparison.bayesFactorSupplyOverDemand, 1);
  assert.equal((await read(url)).text, original.text);
});

test("supply, financing, and joint cases preserve each released evidence target and posterior", async () => {
  const url = `${base}/api/knowledge/inference/comparison`;
  const [supplyOnly, financingOnly, both] = await Promise.all(["supply", "financing", "both"]
    .map((scenario) => read(`${url}?scenario=${scenario}`).then(({ data }) => data)));
  const supplyId = supplyOnly.supply.observation.evidence.id;
  const financingId = financingOnly.supply.observation.evidence.id;
  assert.notEqual(supplyId, financingId);
  function posterior(result, label) {
    return result.marginals.find((row) => row.label === label).posteriorActive;
  }
  // Isolated financing in supply: .30 * .75 / (.30 * .75 + .70 * .25).
  // Demand after financing: joint mass (.54 * .75 + .70 * .25); burden-active mass (.36 * .75 + .28 * .25).
  const expected = [
    [supplyOnly, [supplyId], [616 / 1072, 16 / 31], [.30, 27 / 62]],
    [financingOnly, [financingId], [238 / 478, 17 / 29], [9 / 16, 81 / 116]],
    [both, [supplyId, financingId], [616 / 1072, 17 / 29], [9 / 16, 81 / 116]],
  ];
  for (const [result, ids, housing, financing] of expected) {
    const query = new URLSearchParams(ids.map((id) => ["evidenceId", id]));
    assert.deepEqual((await read(`${url}?${query}`)).data, result);
    for (const [index, kind] of ["supply", "demand"].entries()) {
      const model = result[kind];
      assert.equal(model.likelihoodCombination, "conditional-independence");
      assert.deepEqual(model.observations.map(({ evidence }) => evidence.id), ids);
      close(posterior(model, "Housing affordability"), housing[index]);
      close(posterior(model, "Changing financing conditions"), financing[index]);
      const releaseUrl = `${api}/${model.release.id}`;
      assert.deepEqual((await read(`${releaseUrl}/inference?${query}`)).data, model);
      const { data: release } = await read(releaseUrl);
      assert.equal(model.release.snapshotSha256, release.snapshotSha256);
      for (const { evidence, source } of model.observations) {
        assert.deepEqual((await read(`${base}/api/knowledge/evidence/${evidence.id}`)).data, evidence);
        assert.equal(source.releaseId, release.id);
        const definition = source.snapshotPointer.slice(1).split("/").reduce((value, key) => value[key], release.snapshot);
        assert.equal(definition.id, evidence.target.definitionId);
        assert.equal(definition.revision, evidence.target.revision);
      }
    }
  }
  for (const kind of ["supply", "demand"]) {
    close(both[kind].evidenceProbability, supplyOnly[kind].evidenceProbability * financingOnly[kind].evidenceProbability);
  }
  await read(`${url}?evidenceId=${supplyId}&evidenceId=${supplyId}`, 400);
  await read(`${url}?evidenceId=${supplyId}&scenario=both`, 400);
});

test("Bayesian model support uses the joint evidence mass and traces all three cases", async () => {
  const { data: overview } = await read(`${base}/api/knowledge/inference/model-comparison`);
  assert.equal(overview.evidence.length, 2);
  const [supplyEvidence, financingEvidence] = overview.evidence;
  // Hand-derived probabilities from each model's normalized, pre-evidence distribution.
  const supplySignal = [536 / 1195, 19 / 50];
  const financingSignal = [2 / 5, 29 / 62];
  const cases = [
    ["supply", [supplyEvidence.id], supplySignal],
    ["financing", [financingEvidence.id], financingSignal],
    ["both", [supplyEvidence.id, financingEvidence.id],
      [supplySignal[0] * financingSignal[0], supplySignal[1] * financingSignal[1]]],
  ];
  for (const [scenario, evidenceIds, [supplyMass, demandMass]] of cases) {
    const summary = overview.scenarios[scenario];
    assert.deepEqual(summary.evidenceIds, evidenceIds);
    assert.equal(summary.supply.prior, 0.5);
    assert.equal(summary.demand.prior, 0.5);
    close(summary.supply.evidenceProbability, supplyMass);
    close(summary.demand.evidenceProbability, demandMass);
    close(summary.supply.posterior, supplyMass / (supplyMass + demandMass));
    close(summary.demand.posterior, demandMass / (supplyMass + demandMass));
    close(summary.bayesFactorSupplyOverDemand, supplyMass / demandMass);
    close(summary.supply.posterior + summary.demand.posterior, 1);
    const query = new URLSearchParams(evidenceIds.map((id) => ["evidenceId", id]));
    const { data: rerun } = await read(`${base}/api/knowledge/inference/comparison?${query}`);
    assert.deepEqual(rerun.modelComparison, summary);
    for (const kind of ["supply", "demand"]) {
      assert.deepEqual(summary[kind].release, rerun[kind].release);
      assert.deepEqual(summary[kind].model, rerun[kind].model);
    }
  }
  assert.ok(overview.scenarios.supply.supply.posterior > 0.5);
  assert.ok(overview.scenarios.financing.demand.posterior > 0.5);
  assert.ok(Math.abs(overview.scenarios.both.supply.posterior - 0.5) < 0.005);
});

test("housing comparison metadata and pinned replay preserve the original fixture responses", async () => {
  const inference = `${base}/api/knowledge/inference`;
  const legacyOverview = await read(`${inference}/model-comparison`);
  const scientificOverview = (await read(`${inference}/model-comparison?format=scientific-v1`)).data;
  assert.deepEqual(scientificOverview.evidence, legacyOverview.data.evidence);

  async function replay(inputs, expectedStatus = 200) {
    const response = await fetch(`${inference}/comparison/replay`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(inputs),
      signal: AbortSignal.timeout(20_000),
    });
    const body = await response.json();
    assert.equal(response.status, expectedStatus, JSON.stringify(body));
    return body;
  }

  for (const scenario of ["supply", "financing", "both"]) {
    const url = `${inference}/comparison?scenario=${scenario}`;
    const legacy = await read(url);
    const { data: scientific } = await read(`${url}&format=scientific-v1`);
    const { inputs, uncertaintyReport, ...comparison } = scientific;
    assert.deepEqual(comparison, legacy.data);
    assert.deepEqual(scientificOverview.scenarios[scenario], { ...comparison.modelComparison, inputs, uncertaintyReport });
    assert.deepEqual(Object.keys(legacy.data), ["supply", "demand", "modelComparison"]);
    assert.equal(inputs.kind, "housing-toy-model-comparison");
    assert.deepEqual(inputs.modelPrior, { kind: "equal-default", probability: 0.5, rationale: "Equal model weight by default." });
    for (const side of ["supply", "demand"]) {
      const { id, snapshotSha256 } = comparison[side].release;
      assert.deepEqual(inputs.releases[side], { id, snapshotSha256 });
      const { model, compiler, likelihoodCombination, marginals, factors } = comparison[side];
      assert.deepEqual(inputs.executions[side], { model, compiler, likelihoodCombination,
        variablePriors: marginals.map(({ id, priorActive }) => ({ id, priorActive })),
        factorWeights: factors.map(({ id, weight }) => ({ id, weight })),
      });
    }
    assert.deepEqual(inputs.evidence.map(({ id }) => id), comparison.modelComparison.evidenceIds);
    assert.deepEqual(inputs.metricContext.scope.evidence, inputs.evidence);
    assert.equal(inputs.metricContext.validation.predictiveValidation, "not-performed");
    assert.match(inputs.metricContext.metrics.modelPosteriors.target, /equal model priors/);
    assert.equal(uncertaintyReport.target, "model-support");
    for (const component of ["measurement", "posterior", "modelSelection"]) {
      assert.equal(uncertaintyReport.components[component].status, "quantified");
      for (const { pointer } of uncertaintyReport.components[component].quantities) {
        const referenced = pointer.slice(1).split("/").reduce((value, key) => value[key], scientific);
        assert.ok(referenced !== undefined, pointer);
      }
    }
    for (const component of ["parameter", "process", "structural", "construct", "dataSource", "predictive"]) {
      assert.equal(uncertaintyReport.components[component].status, "unavailable");
      assert.ok(uncertaintyReport.components[component].reason);
    }
    assert.deepEqual(await replay(inputs), scientific);
    assert.equal((await read(url)).text, legacy.text);
  }

  const inputs = scientificOverview.scenarios.both.inputs;
  const reversedQuery = new URLSearchParams({ format: "scientific-v1" });
  inputs.evidence.map(({ id }) => id).reverse().forEach((id) => reversedQuery.append("evidenceId", id));
  const reversed = (await read(`${inference}/comparison?${reversedQuery}`)).data;
  assert.deepEqual(reversed.inputs.evidence.map(({ id }) => id), [...inputs.evidence].reverse().map(({ id }) => id));
  assert.deepEqual(await replay(reversed.inputs), reversed);

  const legacyInputs = structuredClone(inputs);
  delete legacyInputs.metricContext;
  delete legacyInputs.uncertaintyVersion;
  const legacy = (await read(`${inference}/comparison?scenario=both`)).data;
  assert.deepEqual(await replay(legacyInputs), { ...legacy, inputs: legacyInputs });

  for (const tamper of [
    (copy) => { copy.releases.supply.snapshotSha256 = "0".repeat(64); },
    (copy) => { [copy.releases.supply, copy.releases.demand] = [copy.releases.demand, copy.releases.supply]; },
    (copy) => { copy.evidence[0].likelihood.active = 0.5; },
    (copy) => { copy.executions.supply.model.version++; },
    (copy) => { copy.executions.supply.factorWeights[0].weight.whenAllActive = 10; },
    (copy) => { copy.modelPrior.probability = 0.4; },
    (copy) => { copy.metricContext.scope.evidence.reverse(); },
  ]) {
    const changed = structuredClone(inputs);
    tamper(changed);
    await replay(changed, 422);
  }
  assert.equal((await read(`${inference}/model-comparison`)).text, legacyOverview.text);
});

test("joint sensitivity separates prior preference from evidence and preserves its source records", async () => {
  const url = `${base}/api/knowledge/inference/sensitivity`;
  const baseline = await read(url);
  const original = baseline.data;
  const pins = {
    supplyReleaseId: original.comparison.supply.release.id, demandReleaseId: original.comparison.demand.release.id,
    supplyEvidenceId: original.evidence.supply.id, financingEvidenceId: original.evidence.financing.id,
  };
  const run = async (changes) => (await read(`${url}?${new URLSearchParams({ ...pins, ...changes })}`)).data;
  const supplyMass = (536 / 1195) * .4;
  const demandMass = .38 * (29 / 62);
  close(original.breakEvenSupplyPrior, demandMass / (supplyMass + demandMass));
  close(original.comparison.supply.posterior, supplyMass / (supplyMass + demandMass));
  assert.equal(original.evidenceFavors, "supply");
  assert.equal((await run({ supplyPrior: original.breakEvenSupplyPrior })).posteriorFavors, "tie");
  const lower = await run({ supplyPrior: .4 });
  assert.equal(lower.evidenceFavors, "supply");
  assert.equal(lower.posteriorFavors, "demand");
  close(lower.comparison.supply.posterior, .4 * supplyMass / (.4 * supplyMass + .6 * demandMass));
  const higher = await run({ supplyPrior: .6 });
  assert.equal(higher.posteriorFavors, "supply");
  assert.equal((await run({ supplyPrior: 0 })).comparison.supply.posterior, 0);
  assert.equal((await run({ supplyPrior: 1 })).comparison.supply.posterior, 1);

  const neutralSupply = await run({ supplyActive: .5, supplyInactive: .5 });
  assert.equal(neutralSupply.evidenceFavors, "demand");
  close(neutralSupply.comparison.bayesFactorSupplyOverDemand, .4 / (29 / 62));
  const neutralFinancing = await run({ financingActive: .5, financingInactive: .5 });
  assert.equal(neutralFinancing.evidenceFavors, "supply");
  close(neutralFinancing.comparison.bayesFactorSupplyOverDemand, (536 / 1195) / .38);
  const bothNeutral = await run({ supplyActive: .5, supplyInactive: .5, financingActive: .5, financingInactive: .5 });
  assert.equal(bothNeutral.evidenceFavors, "tie");
  close(bothNeutral.breakEvenSupplyPrior, .5);
  assert.deepEqual(await run({ ...neutralSupply.inputs }), neutralSupply);

  const scientificTrial = await run({ ...neutralSupply.inputs, format: "scientific-v1" });
  const { metricContext, ...legacyTrial } = scientificTrial;
  assert.deepEqual(legacyTrial, neutralSupply);
  assert.equal(metricContext.version, 1);
  assert.deepEqual(metricContext.scope.trial, neutralSupply.inputs);
  assert.deepEqual(metricContext.scope.releases, Object.fromEntries(["supply", "demand"].map((kind) => {
    const { id, snapshotSha256 } = neutralSupply.comparison[kind].release;
    return [kind, { id, snapshotSha256 }];
  })));
  assert.deepEqual(metricContext.scope.evidence.map(({ id, likelihood }) => ({ id, likelihood })),
    [original.evidence.supply, original.evidence.financing].map(({ id, likelihood }) => ({ id, likelihood })));
  assert.equal(metricContext.validation.procedure, "shared-simulated-evidence-sensitivity-v1");
  assert.equal(metricContext.validation.predictiveValidation, "not-performed");
  assert.equal(metricContext.validation.tieTolerance, 1e-12);
  for (const [metric, method] of Object.entries({
    breakEvenSupplyPrior: "reciprocal-of-one-plus-supply-over-demand-bayes-factor",
    evidenceFavors: "classify-supply-over-demand-bayes-factor",
    posteriorFavors: "classify-supply-model-posterior",
  })) {
    assert.ok(metricContext.metrics[metric].target.length > 0);
    assert.deepEqual(metricContext.metrics[metric].method, { id: method, version: 1 });
  }
  assert.deepEqual(await run({ ...metricContext.scope.trial, format: "scientific-v1" }), scientificTrial);

  for (const trial of [lower, neutralSupply, neutralFinancing, bothNeutral]) {
    assert.deepEqual(trial.evidence, original.evidence);
    assert.deepEqual(trial.comparison.evidenceIds, [pins.supplyEvidenceId, pins.financingEvidenceId]);
    for (const kind of ["supply", "demand"]) assert.deepEqual(trial.comparison[kind].release, original.comparison[kind].release);
  }
  assert.equal((await read(url)).text, baseline.text);
  await read(`${url}?supplyPrior=1.01`, 400);
  await read(`${url}?supplyActive=0&supplyInactive=0`, 422);
  await read(`${url}?supplyReleaseId=${pins.supplyReleaseId}`, 400);
});

test("expected information gain ranks joint-posterior predictions and replays their complete trace", async () => {
  const url = `${base}/api/knowledge/inference/information-gain`;
  const [{ data: result }, { data: joint }] = await Promise.all([
    read(url), read(`${base}/api/knowledge/inference/comparison?scenario=both`),
  ]);
  assert.equal(result.version, 1);
  assert.equal(result.method, "expected-model-entropy-reduction");
  assert.deepEqual(result.baseline, joint.modelComparison);
  assert.deepEqual(result.evidence, joint.supply.observations.map(({ evidence }) => evidence));
  const [supplyEvidence, financingEvidence] = result.evidence;
  const weights = [joint.modelComparison.supply.posterior, joint.modelComparison.demand.posterior];
  const pins = {
    version: result.version, supplyReleaseId: joint.supply.release.id, demandReleaseId: joint.demand.release.id,
    supplyEvidenceId: supplyEvidence.id, financingEvidenceId: financingEvidence.id,
  };
  const expected = [
    ["repeat-financing-signal", [17 / 32, 139 / 232], financingEvidence],
    ["repeat-supply-signal", [431 / 670, 11 / 19], supplyEvidence],
    ["housing-cost-burden-check", [75 / 134, 33 / 58], null],
    ["uninformative-control", [0.5, 0.5], null],
  ];
  assert.deepEqual(result.candidates.map(({ id }) => id), expected.map(([id]) => id));
  const releases = Object.fromEntries(await Promise.all(["supply", "demand"].map(async (kind) => {
    const { data } = await read(`${api}/${joint[kind].release.id}`);
    assert.equal(result.baseline[kind].release.snapshotSha256, data.snapshotSha256);
    return [kind, data];
  })));
  for (const [index, candidate] of result.candidates.entries()) {
    const [, positivePrediction, calibration] = expected[index];
    assert.equal(candidate.calibration.evidenceId, calibration?.id ?? null);
    if (calibration) assert.deepEqual(candidate.calibration.positiveLikelihood, calibration.likelihood);
    assert.deepEqual(candidate.outcomes.map(({ value }) => value), ["positive", "negative"]);
    let informationGain = 0;
    for (const [outcomeIndex, outcome] of candidate.outcomes.entries()) {
      const modelPredictions = positivePrediction.map((p) => outcomeIndex === 0 ? p : 1 - p);
      const mixture = modelPredictions.reduce((sum, p, i) => sum + weights[i] * p, 0);
      close(outcome.probability, mixture);
      for (const [i, kind] of ["supply", "demand"].entries()) {
        const { source, posteriorActive } = candidate.targets[kind];
        const marginal = joint[kind].marginals.find(({ source: row }) => row.definitionId === source.definitionId);
        assert.deepEqual(source, marginal.source);
        close(posteriorActive, marginal.posteriorActive);
        const release = releases[kind];
        assert.equal(source.releaseId, release.id);
        const definition = source.snapshotPointer.slice(1).split("/").reduce((value, key) => value[key], release.snapshot);
        assert.equal(definition.id, source.definitionId);
        close(outcome.probabilityByModel[kind], modelPredictions[i]);
        close(outcome.modelPosterior[kind], weights[i] * modelPredictions[i] / mixture);
        // Mutual information computed as the model-weighted KL divergence of each predictive distribution.
        informationGain += weights[i] * modelPredictions[i] * Math.log2(modelPredictions[i] / mixture);
      }
    }
    close(candidate.informationGainBits, informationGain);
    close(candidate.expectedEntropyBits + candidate.informationGainBits, result.baselineEntropyBits);
    close(candidate.outcomes[0].probability + candidate.outcomes[1].probability, 1);
    if (index > 0) assert.ok(result.candidates[index - 1].informationGainBits > candidate.informationGainBits);
  }
  assert.equal(result.candidates.at(-1).informationGainBits, 0);
  const replay = await read(`${url}?${new URLSearchParams(pins)}`);
  assert.deepEqual(replay.data, result);
  for (const evidence of result.evidence) assert.deepEqual((await read(`${base}/api/knowledge/evidence/${evidence.id}`)).data, evidence);
  await read(`${url}?version=2`, 400);
  await read(`${url}?supplyReleaseId=${pins.supplyReleaseId}`, 400);
  await read(`${url}?${new URLSearchParams({ ...pins, supplyEvidenceId: pins.financingEvidenceId })}`, 422);
});

test("stored positive financing follow-up matches its forecast and reranks from all three evidence records", async () => {
  const rankingUrl = `${base}/api/knowledge/inference/information-gain`;
  const followUpUrl = `${rankingUrl}/follow-up`;
  const { text: original, data: ranking } = await read(rankingUrl);
  const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
  const request = {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ source: "Housing information gain demonstration", rationale: "Simulate the top-ranked financing follow-up." }),
    signal: AbortSignal.timeout(20_000),
  };
  const stored = await fetch(followUpUrl, request);
  assert.ok([201, 409].includes(stored.status), await stored.text());
  const repeated = await fetch(followUpUrl, request);
  assert.equal(repeated.status, 409, await repeated.text());
  const { data: run } = await read(followUpUrl);
  const [supply, financing, followUp] = run.after.evidence;
  assert.deepEqual(run.before, ranking.baseline);
  assert.deepEqual(run.completed.candidate, ranking.candidates[0]);
  assert.deepEqual([supply, financing], ranking.evidence);
  assert.equal(followUp.id, run.completed.evidenceId);
  assert.notEqual(followUp.id, financing.id);
  assert.equal(followUp.observedValue, "positive");
  assert.deepEqual(followUp.target, financing.target);
  assert.deepEqual(followUp.likelihood, financing.likelihood);
  assert.deepEqual((await read(`${base}/api/knowledge/evidence/${followUp.id}`)).data, followUp);
  assert.deepEqual(run.after.baseline.evidenceIds, [supply.id, financing.id, followUp.id]);

  const outcomes = run.completed.candidate.outcomes[0];
  const supplyMass = (536 / 1195) * .4 * (17 / 32);
  const demandMass = .38 * (29 / 62) * (139 / 232);
  close(run.after.baseline.demand.posterior, demandMass / (supplyMass + demandMass));
  close(run.after.baseline.demand.posterior, outcomes.modelPosterior.demand);
  assert.ok(run.after.baseline.demand.posterior > 0.5);
  const query = new URLSearchParams(run.after.baseline.evidenceIds.map((id) => ["evidenceId", id]));
  const { data: updated } = await read(`${base}/api/knowledge/inference/comparison?${query}`);
  assert.deepEqual(run.after.baseline, updated.modelComparison);
  for (const kind of ["supply", "demand"]) {
    const { release } = run.after.baseline[kind];
    assert.deepEqual(release, run.before[kind].release);
    assert.deepEqual((await read(`${api}/${release.id}/inference?${query}`)).data, updated[kind]);
    assert.deepEqual(updated[kind].observations[1].source, updated[kind].observations[2].source);
    assert.deepEqual(updated[kind].observations[2].evidence, followUp);
  }
  assert.deepEqual(run.after.candidates.map(({ id }) => id), [
    "repeat-supply-signal", "housing-cost-burden-check", "uninformative-control",
  ]);
  close(run.after.candidates[0].informationGainBits, 0.0031322608049160205);
  close(run.after.candidates[1].informationGainBits, 0.0016191179710784986);
  assert.equal(run.after.candidates[2].informationGainBits, 0);
  const pins = {
    version: 1, supplyReleaseId: run.before.supply.release.id, demandReleaseId: run.before.demand.release.id,
    supplyEvidenceId: supply.id, financingEvidenceId: financing.id, followUpEvidenceId: followUp.id,
  };
  assert.deepEqual((await read(`${followUpUrl}?${new URLSearchParams(pins)}`)).data, run);
  assert.equal((await read(rankingUrl)).text, original);
  await read(`${followUpUrl}?followUpEvidenceId=${followUp.id}`, 400);
  await read(`${followUpUrl}?${new URLSearchParams({ ...pins, followUpEvidenceId: financing.id })}`, 422);
  query.append("evidenceId", followUp.id);
  await read(`${base}/api/knowledge/inference/comparison?${query}`, 400);
});

test("second-round supply follow-up keeps both releases pinned and reranks from four stored records", async () => {
  const firstUrl = `${base}/api/knowledge/inference/information-gain/follow-up`;
  const url = `${firstUrl}/supply`;
  const { text: firstRun, data: first } = await read(firstUrl);
  const [originalSupply, originalFinancing, financing] = first.after.evidence;
  const pins = {
    supplyReleaseId: first.after.baseline.supply.release.id, demandReleaseId: first.after.baseline.demand.release.id,
    supplyEvidenceId: originalSupply.id, financingEvidenceId: originalFinancing.id, followUpEvidenceId: financing.id,
  };
  const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
  const post = (overrides = {}) => fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ source: "Housing information gain demonstration", rationale: "Simulate the top supply follow-up.", ...pins, ...overrides }),
    signal: AbortSignal.timeout(20_000),
  });
  assert.equal((await post({ supplyReleaseId: undefined })).status, 400);
  assert.equal((await post({ followUpEvidenceId: originalFinancing.id })).status, 422);
  const write = await post();
  assert.ok([201, 409].includes(write.status), await write.text());
  assert.equal((await post()).status, 409);

  const { data: run } = await read(url);
  assert.deepEqual(run.before, first.after.baseline);
  assert.deepEqual(run.completed.candidate, first.after.candidates[0]);
  assert.equal(run.completed.candidate.id, "repeat-supply-signal");
  assert.deepEqual(run.after.evidence.slice(0, 3), first.after.evidence);
  const supply = run.after.evidence[3];
  assert.equal(supply.id, run.completed.evidenceId);
  assert.equal(supply.observedValue, "positive");
  assert.deepEqual(supply.target, originalSupply.target);
  assert.deepEqual(supply.likelihood, originalSupply.likelihood);
  assert.deepEqual((await read(`${base}/api/knowledge/evidence/${supply.id}`)).data, supply);
  assert.ok(supply.provenance.source.endsWith(`/api/knowledge/inference/information-gain/follow-up?${new URLSearchParams({ version: 1, ...pins })}`));
  const ids = [originalSupply.id, originalFinancing.id, financing.id, supply.id];
  assert.equal(new Set(ids).size, 4);
  assert.deepEqual(run.after.baseline.evidenceIds, ids);
  const supplyMass = (536 / 1195) * .4 * (17 / 32) * (431 / 670);
  const demandMass = .38 * (29 / 62) * (139 / 232) * (11 / 19);
  close(run.after.baseline.supply.posterior, supplyMass / (supplyMass + demandMass));
  close(run.after.baseline.supply.posterior, run.completed.candidate.outcomes[0].modelPosterior.supply);
  assert.ok(run.after.baseline.supply.posterior > run.before.supply.posterior);
  assert.deepEqual(run.after.candidates.map(({ id }) => id), ["housing-cost-burden-check", "uninformative-control"]);
  close(run.after.candidates[0].informationGainBits, 0.0001219599030337637);
  assert.equal(run.after.candidates[1].informationGainBits, 0);

  const evidenceQuery = new URLSearchParams(ids.map((id) => ["evidenceId", id]));
  for (const kind of ["supply", "demand"]) {
    const { release, evidenceProbability } = run.after.baseline[kind];
    assert.deepEqual(release, first.after.baseline[kind].release);
    const { data: inference } = await read(`${api}/${release.id}/inference?${evidenceQuery}`);
    close(inference.evidenceProbability, evidenceProbability);
    assert.deepEqual(inference.observations.map(({ evidence }) => evidence.id), ids);
    assert.deepEqual(inference.observations[0].source, inference.observations[3].source);
    assert.deepEqual(inference.observations[1].source, inference.observations[2].source);
  }
  const replay = { version: 1, ...pins, supplyFollowUpEvidenceId: supply.id };
  assert.deepEqual((await read(`${url}?${new URLSearchParams(replay)}`)).data, run);
  await read(`${url}?supplyFollowUpEvidenceId=${supply.id}`, 400);
  await read(`${url}?${new URLSearchParams({ ...replay, supplyFollowUpEvidenceId: originalSupply.id })}`, 422);
  assert.equal((await read(firstUrl)).text, firstRun);
});
