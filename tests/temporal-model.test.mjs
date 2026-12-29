import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { assertInterventionReference, interventionReference } from "./fixtures/assert-intervention-reference.mjs";
import { assertReferenceNumbers } from "./fixtures/assert-reference-numbers.mjs";

const base = new URL("/api/knowledge/", process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://127.0.0.1:3000");
const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const domain = "housing-affordability";
const source = "Massachusetts ADU temporal model verification";
const rationale = "Verify two annual model variables using the statewide ACS observations pinned to the ADU case.";
const executionReference = JSON.parse(await readFile(new URL("./fixtures/indexed-adu-execution-reference.json", import.meta.url), "utf8"));

function assertIndexedConditioning(run, reference, { fields, compiled, evidence, indices }) {
  assert.deepEqual(Object.keys(run), fields);
  assert.deepEqual(run.compiler, compiled.compiler);
  assert.deepEqual(run.method, { kind: "exact-linear-gaussian", version: 1 });
  assert.deepEqual(run.release, compiled.release);
  assert.deepEqual(run.evidence, evidence);
  assert.deepEqual(run.posterior.entityIds, compiled.joint.entityIds);
  assert.equal(run.posterior.kind, "gaussian-joint");
  assert.equal(run.evidenceScore.kind, "log-density");
  assertReferenceNumbers([run.evidenceScore.value], [reference.score]);
  assertReferenceNumbers(run.posterior.mean, reference.mean);
  assertReferenceNumbers(indices.map((i) => indices.map((j) => run.posterior.covariance[i][j])), reference.covariance);
  assert.deepEqual(run.measurements.map(({ source }) => source),
    reference.measurementPointers.map((snapshotPointer) =>
      compiled.gaussianMeasurements.find(({ source }) => source.snapshotPointer === snapshotPointer).source));
  if (reference.aggregations) {
    assert.deepEqual(run.aggregations.map(({ source }) => source.snapshotPointer),
      reference.aggregations.map(({ pointer }) => pointer));
    assertReferenceNumbers(run.aggregations.map(({ mean }) => mean), reference.aggregations.map(({ mean }) => mean));
    assertReferenceNumbers(run.aggregations.map(({ contributions }) => contributions.map(({ weight, subgroupMean, weightedMean }) =>
      [weight, subgroupMean, weightedMean])), reference.aggregations.map(({ contributions }) => contributions));
  }
}

async function request(path, { body, status = body ? 201 : 200, provenance = true } = {}) {
  const response = await fetch(new URL(path, base), {
    signal: AbortSignal.timeout(30_000),
    ...(body && {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(provenance ? { source, rationale, ...body } : body),
    }),
  });
  const text = await response.text();
  assert.equal(response.status, status, text);
  return JSON.parse(text);
}

async function importScopedAcsEvidence(original, coverage, datasetSlug) {
  const { slug, version } = original.dataset;
  const dataset = await request(`datasets?domain=${domain}&slug=${slug}&version=${version}`);
  const { rowKey, transformationSlug } = original.observation;
  const collectionPeriod = coverage.referencePeriod;
  const metadata = { ...dataset.metadata, observationCoverage: [{ rowKey, transformationSlug, coverage, collectionPeriod }] };
  const imported = await request("datasets", {
    body: { domain, slug: datasetSlug, label: dataset.label,
      sourceText: dataset.sourceText, metadata, transformations: dataset.transformations },
  });
  assert.equal(imported.sourceSha256, original.dataset.sourceSha256);
  const { records: [record] } = await request("dataset-evidence", {
    body: { datasetId: imported.datasetId, datasetVersion: imported.version, target: original.target, rowKeys: [rowKey], transformationSlug },
  });
  assert.equal(record.observation.value, original.observation.value);
  assert.equal(record.dataset.collectionPeriod, original.dataset.collectionPeriod);
  assert.deepEqual(record.observation.collectionPeriod, collectionPeriod);
  assert.deepEqual(record.observation.coverage, coverage);
  assert.deepEqual(await request(`dataset-evidence/${record.id}`), record);
  return record;
}

test("both archived ADU models replay conditioning sensitivity on the same pre-policy evidence", async () => {
  const archivePath = "structural-intervention-evaluations?slug=massachusetts-adu-2025-replay";
  const archive = await request(archivePath);
  const { forecasts, anchorEvidence, outcome } = archive.snapshot;
  assert.equal(forecasts.length, 2);
  const inputs = anchorEvidence.map(({ id }) => id);
  assert.ok(inputs.length >= 2 && !inputs.includes(outcome.id));
  const variableId = outcome.target.entityId;
  const replayPath = `inference/execution/replay?${new URLSearchParams({ diagnostic: "gaussian-omission-v1", variableId })}`;
  const replay = (body, status = 200, path = replayPath) => request(path, { body, status, provenance: false });
  const marginal = ({ posterior }) => {
    const index = posterior.entityIds.indexOf(variableId);
    assert.ok(index >= 0);
    return { mean: posterior.mean[index], standardDeviation: Math.sqrt(posterior.covariance[index][index]) };
  };
  const verified = [];

  for (const { release } of forecasts) {
    const path = `releases/${release.id}/inference`;
    const condition = (ids, format) => {
      const query = new URLSearchParams(ids.map((id) => ["evidenceId", id]));
      if (format) query.set("format", format);
      return request(`${path}?${query}`);
    };
    const baseline = await condition(inputs, "execution-v1");
    const result = await replay(baseline.request);
    assert.deepEqual(result.request, baseline.request);
    assert.deepEqual(result.request.release, { id: release.id, snapshotSha256: release.snapshotSha256 });
    assert.equal(result.target.variableId, variableId);
    assert.equal(result.target.unit, "percent");
    assert.deepEqual(result.full, marginal(baseline.output));
    assert.deepEqual(result.omissions.map(({ omitted }) => omitted), baseline.bindings);
    for (const [index, row] of result.omissions.entries()) {
      const subset = inputs.filter((_, i) => i !== index);
      assert.deepEqual(row.retainedEvidenceIds, subset);
      assert.deepEqual(row.without, marginal(await condition(subset)));
      assert.equal(row.meanChange, result.full.mean - row.without.mean);
    }
    assert.deepEqual(await replay(baseline.request, 200, "inference/execution/replay"), baseline);
    const [assignment] = archive.snapshot.scenario.changes;
    const anchor = baseline.bindings.find(({ pin }) => pin.target.entityId === variableId);
    const counterfactualPath = "inference/execution/replay?format=counterfactual-v1";
    const caseRequest = { requestVersion: 1, operation: "counterfactual", release: baseline.request.release,
      evidence: [anchor.pin], configuration: { case: { rowKey: anchor.pin.observation.rowKey,
        episode: { start: "2024-01-01", end: "2024-12-31" } }, outcomeVariableId: variableId, measurement: anchor.measurement,
        assignment: { entityId: assignment.entityId, factual: 0, alternative: assignment.change } } };
    assert.match((await replay(caseRequest, 422, counterfactualPath)).error, /Declare the factual assignment/);
    const { id, kind, target, dataset, observation } = outcome;
    const heldOutPin = { id, kind, target, dataset: { id: dataset.id, version: dataset.version, sourceSha256: dataset.sourceSha256 },
      observation: { rowKey: observation.rowKey, transformationSlug: observation.transformationSlug,
        transformationVersion: observation.transformationVersion, value: observation.value, unit: observation.unit, coverage: observation.coverage } };
    assert.match((await replay({ ...caseRequest, evidence: [heldOutPin], configuration: { ...caseRequest.configuration,
      assumptions: { factualAssignment: { source: "Unverified fixture claim", rationale: "Exercise the held-out evidence refusal." },
        nonTargetInvariance: { affirmed: true, rationale: "Fixture assertion." },
        sharedDisturbances: { affirmed: true, rationale: "Fixture assertion." } } } }, 422, counterfactualPath)).error,
    /factual observation pin does not match evidence in the release/);
    const { request: single } = await condition(inputs.slice(0, 1), "execution-v1");
    assert.match((await replay(single, 422)).error, /at least two pinned conditioning observations/);
    assert.match((await replay({ ...baseline.request, evidence: undefined }, 400)).error, /execution evidence pins/);
    assert.match((await replay(baseline.request, 422, replayPath.replace(variableId, "missing-variable"))).error,
      /selected variable is unavailable/);
    for (const mutate of [
      (input) => { input.release.snapshotSha256 = "0".repeat(64); },
      (input) => { input.evidence[0].dataset.sourceSha256 = "0".repeat(64); },
      (input) => { input.evidence[0].observation.value += 1; },
    ]) {
      const altered = structuredClone(baseline.request);
      mutate(altered);
      assert.match((await replay(altered, 422)).error, /fingerprint does not match|evidence does not match/);
    }
    verified.push(result);
  }

  const { revisions } = await request("research?question=massachusetts-adu-rent-burden");
  const review = revisions.find(({ slug }) => slug === "massachusetts-adu-attenuated-supply-response");
  const successor = await request(`releases/${review.candidate.release.id}`);
  const parent = verified.find(({ request }) => request.release.id === successor.previousReleaseId);
  assert.ok(parent);
  const query = new URLSearchParams([["format", "execution-v1"], ...inputs.map((id) => ["evidenceId", id])]);
  const candidate = await request(`releases/${successor.id}/inference?${query}`);
  const successorResult = await replay(candidate.request);
  assert.notDeepEqual(successorResult.omissions.map(({ meanChange }) => meanChange),
    parent.omissions.map(({ meanChange }) => meanChange));
  for (const result of verified) assert.deepEqual(await replay(result.request), result);
  assert.deepEqual(await request(archivePath), archive);
});

test("the Massachusetts ADU case can condition two annual variables from one observed definition", async () => {
  const { snapshot } = await request("structural-intervention-evaluations?slug=massachusetts-adu-2025-replay");
  const { snapshot: basis } = await request(`releases/${snapshot.forecasts[0].release.id}`);
  const baseline = snapshot.anchorEvidence.find(({ observation }) => observation.transformationSlug === "rent-burden-30-plus");
  assert.ok(baseline);
  const { target } = baseline;
  assert.deepEqual(snapshot.outcome.target, target);

  const framework = `adu-temporal-test-${randomUUID()}`;
  const { id: frameworkId } = await request("frameworks", {
    body: { domainId: basis.domain.id, slug: framework, name: "Massachusetts ADU temporal test" },
  });
  const { entityId, definitionId, revision: definitionRevision } = await request("definitions", {
    body: { domainId: basis.domain.id, entityKind: "population", label: "ACS B25070 renter-occupied units",
      description: "Renter-occupied housing units in Massachusetts in the ACS B25070 universe, including Boston." },
  });
  const population = { entityId, definitionId, revision: definitionRevision };
  const { revision } = await request("membership", {
    body: { frameworkId, expectedRevision: 1,
      definitions: [...basis.entities.map(({ id, definition, membershipRole }) =>
        ({ entityId: id, definitionId: definition.id, revision: definition.revision, role: membershipRole })),
      { ...population, role: "adopts" }],
      claims: basis.claims.map(({ id, revision, membershipRole }) => ({ claimId: id, revision, role: membershipRole })),
      claimLinks: basis.claimLinks.map(({ fromClaimId, toClaimId, kind }) => ({ fromClaimId, toClaimId, kind })),
    },
  });
  const contract = { population, geography: { namespace: "census-geoid", code: "0400000US25" },
    temporalResolution: "annual", unit: "percent" };
  const { unit, ...coverageScope } = contract;
  const periods = [2024, 2025].map((year) => ({ start: `${year}-01-01`, end: `${year}-12-31` }));

  const evidence = await Promise.all([baseline, snapshot.outcome].map((original, index) =>
    importScopedAcsEvidence(original, { ...coverageScope, referencePeriod: periods[index] }, `${framework}-${index}`)));

  const candidate = { domain, framework, revision };
  const spec = { kind: "linear-gaussian", timeIndexed: true,
    assumptions: "Illustrative annual persistence of statewide rent burden with fixed period-specific parameters.",
    equations: [
      { variable: target, contract, referencePeriod: periods[0], intercept: 50, noiseVariance: 4, parents: [] },
      { variable: target, contract, referencePeriod: periods[1], intercept: 26, noiseVariance: 9,
        parents: [{ entityId: target.entityId, referencePeriod: periods[0], coefficient: 0.5 }] },
    ],
  };
  const modelInput = { ...candidate, label: "Two annual Massachusetts rent-burden variables", specification: spec };
  await request("structural-models", { body: { ...modelInput, specification: {
    ...spec, equations: [spec.equations[0], spec.equations[0]],
  } }, status: 422 });
  await request("structural-models", { body: { ...modelInput, specification: {
    ...spec, equations: [spec.equations[0], { ...spec.equations[1],
      parents: [{ entityId: target.entityId, coefficient: 0.5 }] }],
  } }, status: 422 });
  const model = await request("structural-models", { body: modelInput });
  assert.deepEqual(model.specification, spec);

  const measurement = async (targetReferencePeriod, variance) => {
    const channel = await request("measurement-models", { body: { ...candidate, label: "Annual rent burden channel", specification: {
      kind: "linear-gaussian", version: 1, channel: { target, targetReferencePeriod, unit, variance,
        targetCoverage: { ...coverageScope, referencePeriod: targetReferencePeriod }, assumptions: "Illustrative observation variance." },
    } } });
    return { id: channel.id, revision: channel.revision };
  };
  const measurementModels = await Promise.all([measurement(periods[1], 2), measurement(periods[0], 1)]);
  const releaseInput = { ...candidate, title: "Massachusetts ADU temporal verification",
    structuralModel: { id: model.id, revision: model.revision }, structuralEvidenceIds: evidence.map(({ id }) => id) };
  await request("releases", { body: { ...releaseInput, measurementModels: measurementModels.slice(0, 1) }, status: 422 });
  const release = await request("releases", { body: {
    ...releaseInput, measurementModels,
  } });
  const releasePath = `releases/${release.id}`;
  const compiled = await request(`${releasePath}/compile`);
  assert.equal(compiled.release.snapshotSha256, release.snapshotSha256);
  assert.deepEqual(compiled.variables.map(({ referencePeriod }) => referencePeriod), periods);
  assert.deepEqual(compiled.variables.map(({ source: { entityId } }) => entityId), [target.entityId, target.entityId]);
  assert.deepEqual(compiled.joint.entityIds, compiled.variables.map(({ variableId }) => variableId));
  assert.equal(new Set(compiled.joint.entityIds).size, 2);
  assert.deepEqual(compiled.joint.mean, [50, 51]);
  assert.deepEqual(compiled.joint.covariance, [[4, 2], [2, 10]]);
  assert.deepEqual(compiled.structuralEvidence, evidence);

  const infer = (observations) => request(`${releasePath}/inference?${new URLSearchParams(
    observations.map(({ id }) => ["evidenceId", id]),
  )}`);
  const anchored = await infer([evidence[0]]);
  assert.ok(Math.abs(anchored.posterior.mean[1] - (51 + 0.4 * (evidence[0].observation.value - 50))) < 1e-9);
  const paired = await infer(evidence);
  const reversed = await infer(evidence.toReversed());
  const { annual } = executionReference;
  for (const [run, reference, observations] of [
    [anchored, annual.anchored, [evidence[0]]],
    [paired, annual.paired, evidence],
    [reversed, annual.reversed, evidence.toReversed()],
  ]) {
    assertIndexedConditioning(run, reference, { fields: annual.fields, compiled, evidence: observations, indices: [0, 1] });
  }
  assert.deepEqual(await request(`${releasePath}/inference?evidenceId=${snapshot.outcome.id}`, { status: 422 }), {
    error: "Each evidence record must be pinned in the release.",
  });
  assert.deepEqual(paired.measurements.map(({ targetReferencePeriod }) => targetReferencePeriod), periods);
  assert.deepEqual(paired.evidence, evidence);
  assert.ok(paired.posterior.covariance[1][1] < anchored.posterior.covariance[1][1]);
  assert.ok(paired.posterior.mean.every((mean, index) => Math.abs(mean - reversed.posterior.mean[index]) < 1e-9));
  assert.ok(Math.abs(paired.evidenceScore.value - reversed.evidenceScore.value) < 1e-9);
});

test("Massachusetts ADU policy and market scenarios replay by version and compare across groups and years", async () => {
  const { snapshot } = await request("structural-intervention-evaluations?slug=massachusetts-adu-2025-replay");
  const { snapshot: basis } = await request(`releases/${snapshot.forecasts[0].release.id}`);
  const { target } = snapshot.outcome;
  const framework = `adu-subgroup-test-${randomUUID()}`;
  const { id: frameworkId } = await request("frameworks", {
    body: { domainId: basis.domain.id, slug: framework, name: "Massachusetts ADU subgroup test" },
  });
  const groupDefinitions = [
    ["Massachusetts renter-occupied units", "Statewide renter-occupied housing units in the ACS B25070 universe."],
    ["Boston renter-occupied units", "Units in the statewide universe located within Boston."],
    ["Renter-occupied units in covered municipalities", "Units in the statewide universe in municipalities covered by the statewide protected-use ADU provision."],
    ["Massachusetts owner-occupied units", "Owner-occupied housing units in Massachusetts."],
  ];
  const [population, boston, covered, owners] = await Promise.all(groupDefinitions.map(async ([label, description]) => {
    const { entityId, definitionId, revision } = await request("definitions", {
      body: { domainId: basis.domain.id, entityKind: "population", label, description },
    });
    return { entityId, definitionId, revision };
  }));
  const [policy, supply, financing] = await Promise.all([
    ["Protected-use ADU policy exposure", "Illustrative index with zero for no exposure and one for exposure."],
    ["ADU housing supply response", "Illustrative change in supply following prior rent pressure and policy exposure."],
    ["Financing pressure", "Illustrative market index with zero for neutral financing and one for tighter financing."],
  ].map(async ([label, description]) => {
    const { entityId, definitionId, revision } = await request("definitions", {
      body: { domainId: basis.domain.id, entityKind: "construct", label, description },
    });
    return { entityId, definitionId, revision };
  }));
  const { revision } = await request("membership", {
    body: { frameworkId, expectedRevision: 1,
      definitions: [...basis.entities.map(({ id, definition, membershipRole }) =>
        ({ entityId: id, definitionId: definition.id, revision: definition.revision, role: membershipRole })),
      ...[population, boston, covered, owners, policy, supply, financing].map((pin) => ({ ...pin, role: "adopts" }))],
      claims: basis.claims.map(({ id, revision, membershipRole }) => ({ claimId: id, revision, role: membershipRole })),
      claimLinks: basis.claimLinks.map(({ fromClaimId, toClaimId, kind }) => ({ fromClaimId, toClaimId, kind })),
      entityRelationships: [boston, covered].map((group, index) => ({
        fromEntityId: group.entityId, toEntityId: population.entityId, kind: "subtype_of",
        scientificRole: "conceptual", status: "proposed", scope: groupDefinitions[index + 1][1],
      })),
    },
  });
  const candidate = { domain, framework, revision };
  const years = [2024, 2025];
  const periods = [...years, 2026, 2027].map((year) => ({ start: `${year}-01-01`, end: `${year}-12-31` }));
  const observedPeriods = periods.slice(0, 2);
  const groups = [
    { population: boston, code: "boston", baseline: 50, intercept: 25, coefficient: 0.6, noiseVariance: 4, policyEffect: -0.5, marketEffect: 1 },
    { population: covered, code: "covered-municipalities", baseline: 45, intercept: 10, coefficient: 0.8, noiseVariance: 9, policyEffect: -2.5, marketEffect: 1.5 },
  ];
  const contractFor = (group) => ({
    population: group, geography: { namespace: "census-geoid", code: "0400000US25" }, temporalResolution: "annual", unit: "percent",
  });
  const indexExposure = (population, referencePeriod) => ({ entityId: policy.entityId, population, referencePeriod });
  const indexFinancing = (population) => ({ entityId: financing.entityId, population, referencePeriod: periods[1] });
  const subgroupEquations = groups.flatMap((group) => {
    const contract = contractFor(group.population);
    const exposure = (period) => ({ ...indexExposure(group.population, period), coefficient: group.policyEffect });
    return [
      { variable: target, contract, referencePeriod: periods[0], intercept: group.baseline, noiseVariance: group.noiseVariance,
        parents: [exposure(periods[0])] },
      { variable: target, contract, referencePeriod: periods[1], intercept: group.intercept, noiseVariance: 1,
        parents: [{ entityId: target.entityId, referencePeriod: periods[0], population: group.population, coefficient: group.coefficient },
          exposure(periods[1]), { ...indexFinancing(group.population), coefficient: group.marketEffect }] },
    ];
  });
  const policyEquations = groups.flatMap(({ population }) => observedPeriods.map((referencePeriod) => ({
    variable: policy, referencePeriod, contract: { ...contractFor(population), unit: "index" },
    intercept: 0, noiseVariance: 1, parents: [],
  })));
  const marketEquations = groups.map(({ population }) => ({
    variable: financing, referencePeriod: periods[1], contract: { ...contractFor(population), unit: "index" },
    intercept: 0, noiseVariance: 1, parents: [],
  }));
  const weights = [[0.2, 0.8], [0.25, 0.75], [0.25, 0.75], [0.3, 0.7]];
  const aggregation = { kind: "weighted-mean",
    weightBasis: "Illustrative shares of renter-occupied units with a computed rent-to-income ratio",
    source: "Synthetic test weights for the Massachusetts ADU case",
    rationale: "Treat Boston and the covered municipalities as nonoverlapping and exhaustive for the statewide test population." };
  const statewide = periods.map((referencePeriod, index) => ({
    variable: target, contract: contractFor(population), referencePeriod, intercept: 0, noiseVariance: 0, aggregation,
    parents: groups.map((group, groupIndex) => ({
      entityId: target.entityId, population: group.population, referencePeriod, coefficient: weights[index][groupIndex],
    })),
  }));
  const causalAssumptions = {
    causalDirection: "Policy exposure changes rent burden on impact and supply with a delay. Earlier rent burden influences later supply and supply feeds back into rent burden.",
    disturbanceIndependence: "The model gives the unassigned exposure, supply and rent-burden equations independent disturbances.",
    nonTargetInvariance: "Policy scenarios hold supply and rent-burden equations and statewide weights fixed.",
    interventionTargets: [...groups.flatMap(({ population }) => observedPeriods.map((period) => ({
      ...indexExposure(population, period), rationale: "Set the group's illustrative exposure to the statewide provision in this period.",
    }))), ...groups.map(({ population }) => ({
      ...indexFinancing(population), rationale: "Set illustrative financing pressure in the first policy year.",
    }))],
  };
  const specification = { kind: "linear-gaussian", timeIndexed: true, populationIndexed: true, population, dynamics: "lagged",
    equations: [...subgroupEquations, ...policyEquations, ...marketEquations],
    assumptions: "Illustrative annual rent-burden trajectories for the geographic groups in the Massachusetts ADU case." };
  const modelInput = { ...candidate, label: "Massachusetts rent burden by ADU policy geography and year", specification };
  const invalid = await request("structural-models", { status: 422, body: {
    ...modelInput, specification: { ...specification,
      equations: [{ ...subgroupEquations[0], contract: contractFor(owners) }] },
  } });
  assert.match(invalid.error, /subgroup linked by subtype_of/);
  const badWeights = await request("structural-models", { status: 422, body: {
    ...modelInput, specification: { ...specification, equations: [...specification.equations, {
      ...statewide[0], parents: statewide[0].parents.map((parent) => ({ ...parent, coefficient: 0.7 })),
    }] },
  } });
  assert.match(badWeights.error, /weights.*sum to one/);
  const mixedYears = await request("structural-models", { status: 422, body: {
    ...modelInput, specification: { ...specification, equations: [...specification.equations, {
      ...statewide[0], parents: [statewide[0].parents[0], { ...statewide[0].parents[1], referencePeriod: periods[1] }],
    }] },
  } });
  assert.match(mixedYears.error, /strictly earlier nonoverlapping period/);
  const feedbackEquations = periods.slice(2).flatMap((referencePeriod, i) => groups.flatMap((group, j) => {
    const earlier = periods[i + 1];
    const baseline = j === 0 ? 55 : 46;
    const priorRent = { entityId: target.entityId, population: group.population, referencePeriod: earlier };
    return [
      {
        variable: supply, contract: { ...contractFor(group.population), unit: "index" }, referencePeriod,
        intercept: -0.4 * baseline - (j === 0 ? 0.2 * 46 : 0), noiseVariance: 1,
        parents: [
          { ...priorRent, coefficient: 0.4 },
          ...(j === 0 ? [{ entityId: target.entityId, population: covered, referencePeriod: earlier, coefficient: 0.2 }] : []),
          ...(i === 0 ? [{ ...indexExposure(group.population, periods[1]), coefficient: j === 0 ? 0.5 : 2 }] : []),
        ],
      },
      {
        variable: target, contract: contractFor(group.population), referencePeriod,
        intercept: (1 - group.coefficient) * baseline, noiseVariance: 1,
        parents: [
          { ...priorRent, coefficient: group.coefficient },
          { entityId: supply.entityId, population: group.population, referencePeriod, coefficient: -1 },
        ],
      },
    ];
  }));
  const aggregatedSpecification = { ...specification, causalAssumptions,
    equations: [...subgroupEquations, ...statewide, ...policyEquations, ...feedbackEquations, ...marketEquations] };
  const overlappingPeriod = { start: "2025-12-01", end: "2026-11-30" };
  const overlapping = await request("structural-models", { status: 422, body: {
    ...modelInput, specification: { ...aggregatedSpecification, equations: [...aggregatedSpecification.equations, {
      ...feedbackEquations[0], referencePeriod: overlappingPeriod,
    }] },
  } });
  assert.match(overlapping.error, /strictly earlier nonoverlapping period/);
  const firstSupply = feedbackEquations[0];
  const contemporaneousCycle = await request("structural-models", { status: 422, body: {
    ...modelInput, specification: { ...aggregatedSpecification, equations: aggregatedSpecification.equations.map((equation) =>
      equation === firstSupply ? { ...equation, parents: [...equation.parents,
        { entityId: target.entityId, population: boston, referencePeriod: periods[2], coefficient: 0.1 }] } : equation) },
  } });
  assert.match(contemporaneousCycle.error, /acyclic/);
  const aggregateTarget = await request("structural-models", { status: 422, body: {
    ...modelInput, specification: { ...aggregatedSpecification, causalAssumptions: { ...causalAssumptions,
      interventionTargets: [{ entityId: target.entityId, population, referencePeriod: periods[1], rationale: "Try to bypass the subgroup rollup." }],
    } },
  } });
  assert.match(aggregateTarget.error, /nonaggregate variable/);
  const model = await request("structural-models", { body: { ...modelInput, specification: aggregatedSpecification } });
  assert.deepEqual(model.specification, aggregatedSpecification);

  const rows = [
    ...groups.flatMap((group, i) => years.map((year, j) => ({
      rowKey: `${group.code}-${year}`, population: group.population,
      period: periods[j], value: [[55, 56], [40, 42]][i][j],
    }))),
  ];
  const transformationSlug = "rent-burden-30-plus";
  const dataset = await request("datasets", { body: {
    domain, slug: framework, label: "Synthetic Massachusetts ADU subgroup observations",
    source: "Synthetic integration-test values using geographic groups from the archived Massachusetts ADU case",
    metadata: {
      sourceUrl: "https://example.test/adu-subgroup-test-fixture", sourceRelease: "Synthetic test fixture",
      sourceSelection: "Four synthetic annual rent-burden percentages.", collectionPeriod: "Synthetic 2024 and 2025 windows",
      samplingMethod: "Synthetic values", population: "Boston and covered municipalities",
      geographicScope: "Massachusetts", missingness: "Empty cells indicate missing values", limitations: "Synthetic evidence for model verification.",
      keyColumn: "ROW", missingTokens: [""], columns: [{ key: "VALUE", label: "Rent burden", unit: "percent", coding: "Synthetic percentage" }],
      observationCoverage: rows.map(({ rowKey, period, population }) => {
        const { geography, temporalResolution } = contractFor(population);
        return { rowKey, transformationSlug, collectionPeriod: period,
          coverage: { population, geography, temporalResolution, referencePeriod: period } };
      }),
    },
    sourceText: ["ROW|VALUE", ...rows.map(({ rowKey, value }) => `${rowKey}|${value}`)].join("\n"),
    transformations: [{ slug: transformationSlug, version: 1, kind: "identity", column: "VALUE",
      label: "Synthetic rent-burden rate", rationale: "Exercise subgroup evidence selection." }],
  } });
  const { records } = await request("dataset-evidence", { body: {
    datasetId: dataset.datasetId, datasetVersion: dataset.version, target, transformationSlug, rowKeys: rows.map(({ rowKey }) => rowKey),
  } });
  const baseline = snapshot.anchorEvidence.find(({ observation }) => observation.transformationSlug === transformationSlug);
  assert.ok(baseline);
  const { unit, ...coverageScope } = contractFor(population);
  const statewideEvidence = await Promise.all([baseline, snapshot.outcome].map((original, index) =>
    importScopedAcsEvidence(original, { ...coverageScope, referencePeriod: periods[index] }, `${framework}-statewide-${index}`)));
  const evidence = [...records, ...statewideEvidence];
  const measurement = async ({ contract, referencePeriod }) => {
    const { unit, ...scope } = contract;
    const channel = await request("measurement-models", { body: { ...candidate, label: "Subgroup rent burden channel", specification: {
      kind: "linear-gaussian", version: 1, channel: { target, targetPopulation: contract.population, targetReferencePeriod: referencePeriod,
        targetCoverage: { ...scope, referencePeriod }, unit, variance: 1, assumptions: "Illustrative observation variance." },
    } } });
    return { id: channel.id, revision: channel.revision };
  };
  const measurementModels = await Promise.all(subgroupEquations.toReversed().map(measurement));
  const releaseInput = { ...candidate, title: "Massachusetts ADU aggregation verification", measurementModels,
    structuralModel: { id: model.id, revision: model.revision } };
  const wrongPopulation = await request("releases", { status: 422, body: {
    ...releaseInput, structuralEvidenceIds: statewideEvidence.map(({ id }) => id),
  } });
  assert.match(wrongPopulation.error, /coverage.*population/);
  const release = await request("releases", { body: { ...releaseInput, structuralEvidenceIds: evidence.map(({ id }) => id),
    measurementModels: [...measurementModels, ...await Promise.all(statewide.map(measurement))] } });
  const path = `releases/${release.id}`;
  const compiled = await request(`${path}/compile`);
  assert.equal(compiled.release.snapshotSha256, release.snapshotSha256);
  assert.equal(compiled.population.source.definitionId, population.definitionId);
  const outcomes = compiled.variables.filter(({ source, referencePeriod }) =>
    source.entityId === target.entityId && referencePeriod.end <= periods[1].end);
  assert.deepEqual(outcomes.map(({ population }) => population.label),
    [groupDefinitions[1][0], groupDefinitions[1][0], groupDefinitions[2][0], groupDefinitions[2][0],
      groupDefinitions[0][0], groupDefinitions[0][0]]);
  assert.deepEqual(outcomes.map(({ referencePeriod }) => referencePeriod), [...observedPeriods, ...observedPeriods, ...observedPeriods]);
  assert.equal(new Set(compiled.variables.map(({ variableId }) => variableId)).size, 22);
  assert.deepEqual(compiled.aggregations.map(({ definition }) => definition), periods.map(() => aggregation));
  assert.deepEqual(compiled.aggregations.slice(0, 2).map(({ contributions }) => contributions.map(({ weightedMean }) => weightedMean)),
    [[10, 36], [13.75, 34.5]]);
  const indices = new Map(compiled.joint.entityIds.map((id, index) => [id, index]));
  const outcomeIndices = outcomes.map(({ variableId }) => indices.get(variableId));
  assert.deepEqual(outcomeIndices.map((index) => compiled.joint.mean[index]), [50, 55, 45, 46, 46, 48.25]);
  function verifyContributions(aggregations, joint) {
    for (const [periodIndex, { variableId, mean, contributions, source }] of aggregations.entries()) {
      assert.deepEqual(source, { releaseId: release.id, snapshotPointer: `/structuralModel/specification/equations/${4 + periodIndex}` });
      const index = indices.get(variableId);
      assert.deepEqual(compiled.variables[index].referencePeriod, periods[periodIndex]);
      assert.equal(joint.mean[index], mean);
      assert.deepEqual(contributions.map(({ weight }) => weight), weights[periodIndex]);
      assert.ok(Math.abs(contributions.reduce((sum, { weightedMean }) => sum + weightedMean, 0) - mean) < 1e-9);
      const [left, right] = contributions.map(({ variableId, weight, subgroupMean, weightedMean }, groupIndex) => {
        const subgroupIndex = indices.get(variableId);
        assert.equal(compiled.variables[subgroupIndex].population.source.entityId, groups[groupIndex].population.entityId);
        assert.deepEqual(compiled.variables[subgroupIndex].referencePeriod, periods[periodIndex]);
        assert.equal(joint.mean[subgroupIndex], subgroupMean);
        assert.equal(weightedMean, weight * subgroupMean);
        return subgroupIndex;
      });
      const [leftWeight, rightWeight] = weights[periodIndex];
      const { covariance } = joint;
      const variance = leftWeight ** 2 * covariance[left][left] + rightWeight ** 2 * covariance[right][right] +
        2 * leftWeight * rightWeight * covariance[left][right];
      assert.ok(Math.abs(variance - covariance[index][index]) < 1e-9);
    }
  }
  verifyContributions(compiled.aggregations, compiled.joint);

  const bostonOnly = await request(`${path}/inference?evidenceId=${evidence[0].id}`);
  const expectedBoston = 55 + 0.6 * 4.25 / 5.25 * 5;
  assert.ok(Math.abs(bostonOnly.posterior.mean[outcomeIndices[1]] - expectedBoston) < 1e-9);
  assert.deepEqual(outcomeIndices.slice(2, 4).map((index) => bostonOnly.posterior.mean[index]), [45, 46]);
  verifyContributions(bostonOnly.aggregations, bostonOnly.posterior);
  const all = await request(`${path}/inference?${new URLSearchParams(evidence.map(({ id }) => ["evidenceId", id]))}`);
  const { subgroups } = executionReference;
  assertIndexedConditioning(bostonOnly, subgroups.bostonOnly, {
    fields: subgroups.fields, compiled, evidence: [evidence[0]], indices: outcomeIndices,
  });
  assertIndexedConditioning(all, subgroups.all, {
    fields: subgroups.fields, compiled, evidence, indices: outcomeIndices,
  });
  const indexedQuery = new URLSearchParams([["format", "execution-v1"], ...evidence.map(({ id }) => ["evidenceId", id])]);
  const recordedConditioning = await request(`${path}/inference?${indexedQuery}`);
  assert.deepEqual(recordedConditioning.output.posterior, all.posterior);
  assert.deepEqual(recordedConditioning.bindings.map(({ variableIds }) => variableIds), outcomeIndices.map((i) => [all.posterior.entityIds[i]]));
  const replayExecution = (body, status = 200) => request("inference/execution/replay", { body, status, provenance: false });
  assert.deepEqual(await replayExecution(recordedConditioning.request), recordedConditioning);
  assert.deepEqual(all.measurements.map(({ targetPopulation }) => targetPopulation), [boston, boston, covered, covered, population, population]);
  assert.deepEqual(all.evidence, evidence);
  assert.ok(all.posterior.covariance[outcomeIndices[0]][outcomeIndices[2]] < 0);
  verifyContributions(all.aggregations, all.posterior);
  assert.ok(outcomeIndices.every((index) => all.posterior.covariance[index][index] < compiled.joint.covariance[index][index]));

  assert.equal(snapshot.policy.effectiveDate.slice(0, 4), "2025");
  const projectPolicy = (assignments, status = 200) =>
    request(`${path}/intervention-forecast`, { status, provenance: false, body: { assignments } });
  const assignment = (group, period, value) => ({ ...indexExposure(group, period), value });
  const scenario = [assignment(boston, periods[1], 0), assignment(covered, periods[1], 1)];
  const forecast = await projectPolicy(scenario);
  assertInterventionReference(forecast, "indexed", interventionReference.indexed.policy, outcomeIndices);
  const recordedForecast = await request(`${path}/intervention-forecast?format=execution-v1`, {
    status: 200, provenance: false, body: { assignments: scenario },
  });
  assert.equal(recordedForecast.request.operation, "intervene");
  assert.deepEqual(recordedForecast.request.configuration.assignments, scenario);
  assert.deepEqual(recordedForecast.request.evidence, []);
  assert.deepEqual(recordedForecast.output.intervened, forecast.intervened);
  assert.deepEqual(await replayExecution(recordedForecast.request), recordedForecast);
  assert.match((await replayExecution({ ...recordedForecast.request, evidence: recordedConditioning.request.evidence }, 422)).error,
    /evidence does not match/);
  assert.deepEqual(forecast.assignments, scenario);
  assert.deepEqual(outcomeIndices.map((index) => forecast.meanChanges[index]), [0, 0, 0, -2.5, 0, -1.875]);
  assert.deepEqual(forecast.aggregateEffects.slice(0, 2).map(({ contributions }) => contributions.map(({ weightedMeanChange }) => weightedMeanChange)),
    [[0, 0], [0, -1.875]]);
  for (const [periodIndex, changes, statewideChange] of [[2, [0.5, -3], -2.125], [3, [0.7, -1.2], -0.63]]) {
    const effect = forecast.aggregateEffects[periodIndex];
    assert.deepEqual(forecast.variables[indices.get(effect.variableId)].referencePeriod, periods[periodIndex]);
    assert.ok(Math.abs(effect.meanChange - statewideChange) < 1e-9);
    for (const [groupIndex, { subgroupMeanChange, weightedMeanChange }] of effect.contributions.entries()) {
      assert.ok(Math.abs(subgroupMeanChange - changes[groupIndex]) < 1e-9);
      assert.ok(Math.abs(weightedMeanChange - changes[groupIndex] * weights[periodIndex][groupIndex]) < 1e-9);
    }
  }
  const variableAt = ({ entityId }, group, period) => compiled.variables.find(({ source, population, referencePeriod }) =>
    source.entityId === entityId && population.source.entityId === group.entityId && referencePeriod.start === period.start).variableId;
  const laggedContribution = (from, to) => forecast.laggedEffects.find(({ sourceVariableId, targetVariableId }) =>
    sourceVariableId === from && targetVariableId === to).contribution;
  const coveredSupply2026 = variableAt(supply, covered, periods[2]);
  const coveredRent2026 = variableAt(target, covered, periods[2]);
  const coveredSupply2027 = variableAt(supply, covered, periods[3]);
  assert.equal(laggedContribution(variableAt(policy, covered, periods[1]), coveredSupply2026), 2);
  assert.equal(laggedContribution(variableAt(target, covered, periods[1]), coveredSupply2026), -1);
  assert.ok(Math.abs(laggedContribution(coveredRent2026, coveredSupply2027) - (-1.2)) < 1e-9);
  assert.ok(forecast.laggedEffects.every(({ sourceVariableId, targetVariableId }) =>
    forecast.variables[indices.get(sourceVariableId)].referencePeriod.end < forecast.variables[indices.get(targetVariableId)].referencePeriod.start));

  // Equal exposure isolates the difference in subgroup response coefficients.
  const equalExposure = await projectPolicy(groups.flatMap(({ population }) => observedPeriods.map((period) => assignment(population, period, 1))));
  assertInterventionReference(equalExposure, "indexed", interventionReference.indexed.equalExposure, outcomeIndices);
  for (const [periodIndex, expected] of [[0, [-0.5, -2.5]], [1, [-0.8, -4.5]]]) {
    const effect = equalExposure.aggregateEffects[periodIndex];
    const sum = expected.reduce((total, value, groupIndex) => total + weights[periodIndex][groupIndex] * value, 0);
    assert.ok(Math.abs(effect.meanChange - sum) < 1e-9);
    assert.ok(Math.abs(equalExposure.meanChanges[indices.get(effect.variableId)] - sum) < 1e-9);
    assert.deepEqual(effect.source, compiled.aggregations[periodIndex].source);
    for (const [groupIndex, contribution] of effect.contributions.entries()) {
      assert.equal(contribution.weight, weights[periodIndex][groupIndex]);
      assert.equal(contribution.variableId, compiled.aggregations[periodIndex].contributions[groupIndex].variableId);
      assert.ok(Math.abs(contribution.subgroupMeanChange - expected[groupIndex]) < 1e-9);
      assert.ok(Math.abs(contribution.weightedMeanChange - contribution.weight * expected[groupIndex]) < 1e-9);
    }
  }
  await projectPolicy([scenario[0], scenario[0]], 400);
  await projectPolicy([{ entityId: policy.entityId, value: 1 }], 422);
  await projectPolicy([{ ...scenario[0], population }], 422);

  const scenariosPath = "structural-scenarios";
  const releasePin = { id: release.id, snapshotSha256: release.snapshotSha256 };
  const neutralMarket = { assumptions: "Hold financing pressure at zero in both groups in 2025.",
    assignments: groups.map(({ population }) => ({ ...indexFinancing(population), value: 0 })) };
  const noPolicy = { assumptions: "Set policy exposure to zero in Boston and the covered municipalities in 2025.",
    assignments: groups.map(({ population }) => assignment(population, periods[1], 0)) };
  const coveredPolicy = { assumptions: "Set 2025 policy exposure to one in covered municipalities and zero in Boston.", assignments: scenario };
  const scenarioInput = { release: releasePin, label: "Covered policy with neutral financing",
    conditions: { policy: coveredPolicy, market: neutralMarket } };
  await request(scenariosPath, { status: 422, body: {
    ...scenarioInput, release: { ...releasePin, snapshotSha256: "0".repeat(64) },
  } });
  await request(scenariosPath, { status: 400, body: {
    ...scenarioInput, conditions: { policy: coveredPolicy, market: { ...neutralMarket, assignments: [scenario[0]] } },
  } });
  const reference = await request(scenariosPath, { body: {
    ...scenarioInput, label: "No policy with neutral financing", conditions: { policy: noPolicy, market: neutralMarket },
  } });
  const alternative = await request(scenariosPath, { body: scenarioInput });
  const amendment = {
    ...scenarioInput, scenarioId: alternative.id, expectedVersion: alternative.version, label: "Covered policy with tighter financing",
    conditions: { policy: coveredPolicy, market: { assumptions: "Set financing pressure to one in both groups in 2025.",
      assignments: groups.map(({ population }) => ({ ...indexFinancing(population), value: 1 })) } },
  };
  const revised = await request(scenariosPath, { body: amendment });
  assert.equal(revised.id, alternative.id);
  assert.equal(revised.version, 2);
  assert.equal(revised.previousVersion, 1);
  await request(scenariosPath, { status: 409, body: amendment });

  const scenarioUrl = ({ id, version }, replay = false) => `${scenariosPath}/${id}?version=${version}&replay=${replay}`;
  const { scenarios } = await request(`${scenariosPath}?releaseId=${release.id}`);
  assert.equal(scenarios.length, 3);
  for (const [index, record] of [reference, alternative, revised].entries()) {
    assert.ok(scenarios.some(({ id, version }) => id === record.id && version === record.version));
    assert.deepEqual(await request(scenarioUrl(record)), record);
    const replay = await request(scenarioUrl(record, true));
    assertInterventionReference(replay.forecast, "indexed", interventionReference.indexed.archives[index], outcomeIndices);
    assert.deepEqual(replay.forecast, record.snapshot.forecast);
    assert.deepEqual(record.snapshot.release, releasePin);
  }
  assert.deepEqual(alternative.snapshot.conditions, scenarioInput.conditions);
  assert.deepEqual(revised.snapshot.conditions, amendment.conditions);
  const compare = (reference, alternative, status = 200) => request(`${scenariosPath}/compare?${new URLSearchParams({
    referenceId: reference.id, referenceVersion: reference.version, alternativeId: alternative.id, alternativeVersion: alternative.version,
  })}`, { status });
  await compare(reference, reference, 400);
  const policyComparison = await compare(reference, alternative);
  const marketComparison = await compare(alternative, revised);
  assert.deepEqual(policyComparison.release, releasePin);
  assert.equal(marketComparison.reference.version, 1);
  assert.equal(marketComparison.alternative.version, 2);
  for (const [comparison, expected] of [
    [policyComparison, [[0, 0, 0], [0, -2.5, -1.875], [0.5, -3, -2.125], [0.7, -1.2, -0.63]]],
    [marketComparison, [[0, 0, 0], [1, 1.5, 1.375], [-0.1, 0.6, 0.425], [-0.14, 0.24, 0.126]]],
  ]) {
    assert.deepEqual([...new Set(comparison.results.map(({ referencePeriod }) => referencePeriod.start))],
      periods.map(({ start }) => start));
    for (const [periodIndex, period] of periods.entries()) {
      const differences = [boston, covered, population].map((group) =>
        comparison.results.find(({ variableId }) => variableId === variableAt(target, group, period)).meanDifference);
      assert.ok(differences.every((difference, index) => Math.abs(difference - expected[periodIndex][index]) < 1e-9));
      const aggregate = comparison.aggregateDifferences[periodIndex];
      assert.equal(aggregate.meanDifference, differences[2]);
      assert.ok(Math.abs(aggregate.contributions.reduce((sum, { weightedMeanDifference }) => sum + weightedMeanDifference, 0) -
        aggregate.meanDifference) < 1e-9);
    }
  }
});
