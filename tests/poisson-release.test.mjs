import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { prepareGaussianPoissonFixture } from "./fixtures/gaussian-poisson.mjs";
import { preparePoissonFixture } from "./fixtures/poisson-release.mjs";

const baseUrl = process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://127.0.0.1:3000";
const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const provenance = { source: "Synthetic count panel", rationale: "Exercise the released count prediction workflow." };

async function request(path, expected, input) {
  const options = input === undefined ? {} : { method: "POST", body: JSON.stringify({
    ...(expected === 201 && provenance), ...input,
  }), headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` } };
  const response = await fetch(`${baseUrl}/api/knowledge/${path}`, { ...options, signal: AbortSignal.timeout(30_000) });
  const result = await response.json();
  assert.equal(response.status, expected, JSON.stringify(result));
  return result;
}

function close(actual, expected, tolerance = 1e-7) {
  assert.ok(Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected)), `Expected ${expected}, received ${actual}`);
}

// Composite Simpson integration of the ordinary Poisson PMF, independent of the runtime log-space Gauss rule.
function referencePrediction(training, holdout, interceptPrior, slopePrior, gaussianSd = 0) {
  function grid({ lower, upper }, steps) {
    return Array.from({ length: steps + 1 }, (_, i) => [lower + (upper - lower) * i / steps,
      i === 0 || i === steps ? 1 : i % 2 ? 4 : 2]);
  }
  function mass(count, mean) {
    let probability = Math.exp(-mean);
    for (let k = 1; k <= count; k++) probability *= mean / k;
    return probability;
  }
  function rate(row, intercept, slope) {
    return row.exposure * Math.exp(intercept + slope * row.x);
  }
  const divisions = gaussianSd ? 160 : 400;
  const intercepts = grid(interceptPrior, divisions);
  const slopes = slopePrior ? grid(slopePrior, divisions) : [[0, 1]];
  const normals = gaussianSd ? grid({ lower: -12, upper: 12 }, 192).map(([z, w]) =>
    [gaussianSd * z, w * (24 / 192) / 3 * Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI)]) : [[0, 1]];
  const numerators = holdout.map(() => ({ mass: 0, mean: 0, square: 0, squaredConditionalMean: 0 }));
  let normalizer = 0;
  for (const [intercept, iWeight] of intercepts) {
    for (const [slope, sWeight] of slopes) {
      const weight = training.reduce((value, row) => value * mass(row.count, rate(row, intercept, slope)), iWeight * sWeight);
      normalizer += weight;
      for (const [i, row] of holdout.entries()) {
        let conditionalMean = 0;
        for (const [delta, w] of normals) {
          const mean = rate(row, intercept, slope) * Math.exp(slope * delta);
          conditionalMean += w * mean;
          numerators[i].mass += weight * w * mass(row.count, mean);
          numerators[i].mean += weight * w * mean;
          numerators[i].square += weight * w * mean ** 2;
        }
        numerators[i].squaredConditionalMean += weight * conditionalMean ** 2;
      }
    }
  }
  return numerators.map((row) => ({ logPredictiveMass: Math.log(row.mass / normalizer),
    mean: row.mean / normalizer, rateVariance: row.square / normalizer - (row.mean / normalizer) ** 2,
    coefficientVariance: row.squaredConditionalMean / normalizer - (row.mean / normalizer) ** 2,
    predictorVariance: (row.square - row.squaredConditionalMean) / normalizer }));
}

const permits = JSON.parse(await readFile(new URL("../examples/synthetic-adu-permits.json", import.meta.url), "utf8"));

function referenceDesign(spec) {
  return spec.rows.map((row) => ({ role: row.role, count: row.count.observation.value, exposure: row.exposure.observation.value,
    x: row.covariate ? (row.covariate.observation.value - spec.covariate.center) / spec.covariate.scale : 0 }));
}

function referenceForRelease({ snapshot: { poissonModel: spec } }) {
  const design = referenceDesign(spec);
  return referencePrediction(design.filter(({ role }) => role === "training"), design.filter(({ role }) => role === "holdout"),
    spec.interceptPrior, spec.covariate?.prior);
}

const priorSensitivityPath = "inference/execution/replay?diagnostic=poisson-coefficient-prior-sensitivity-v1";

async function verifyPriorSensitivity(release, run, coefficient, prior) {
  const spec = release.snapshot.poissonModel;
  const [{ countEvidenceId }] = run.output.heldOut.predictions;
  const inputs = { version: 1, execution: run.request, countEvidenceId, coefficient, prior };
  const replay = await request(priorSensitivityPath, 200, inputs);
  const { trace, ...baseline } = replay;
  assert.deepEqual(baseline, run);
  assert.deepEqual(trace.inputs, inputs);
  assert.equal(trace.kind, "poisson-coefficient-prior-sensitivity");
  assert.equal(trace.version, 1);
  assert.deepEqual(trace.releasedPriors, { intercept: spec.interceptPrior, ...(spec.covariate && { slope: spec.covariate.prior }) });
  assert.ok(trace.holdout.bindings.some(({ pin }) => pin.id === countEvidenceId));

  const [released] = referenceForRelease(release);
  const design = referenceDesign(spec);
  const [alternative] = referencePrediction(design.filter(({ role }) => role === "training"),
    [design.find(({ role }) => role === "holdout")], coefficient === "intercept" ? prior : spec.interceptPrior,
    coefficient === "slope" ? prior : spec.covariate?.prior);
  for (const [key, before, after] of [
    ["mean", released.mean, alternative.mean],
    ["variance", released.mean + released.rateVariance, alternative.mean + alternative.rateVariance],
    ["logPredictiveMass", released.logPredictiveMass, alternative.logPredictiveMass],
  ]) {
    close(trace.baseline[key], before, 1e-6);
    close(trace.alternative[key], after, 1e-6);
    close(trace.change[key], after - before, 1e-6);
  }
  assert.ok(Math.abs(trace.change.mean) > 0.01);
  const unchanged = await request(priorSensitivityPath, 200, { ...inputs, prior: trace.releasedPriors[coefficient] });
  assert.deepEqual(unchanged.trace.change, { mean: 0, variance: 0, logPredictiveMass: 0 });
  for (const change of [
    (execution) => { execution.release.snapshotSha256 = "0".repeat(64); },
    (execution) => { execution.evidence[0].dataset.sourceSha256 = "0".repeat(64); },
  ]) {
    const execution = structuredClone(inputs.execution);
    change(execution);
    await request(priorSensitivityPath, 422, { ...inputs, execution });
  }
  await request(priorSensitivityPath, 422, { ...inputs, countEvidenceId: spec.rows[0].count.id });
  await request(priorSensitivityPath, 400, { ...inputs, prior: { ...prior, rationale: "" } });
  await request(priorSensitivityPath, 422, { ...inputs, prior: { ...prior, upper: prior.lower } });
  return replay;
}

async function verifyTrainingOmission(release, run) {
  const spec = release.snapshot.poissonModel;
  const [prediction] = run.output.heldOut.predictions;
  const endpoint = "inference/execution/replay?diagnostic=poisson-training-row-omission-v1";
  const path = `${endpoint}&countEvidenceId=${prediction.countEvidenceId}`;
  const replay = await request(path, 200, run.request);
  const { trace, ...execution } = replay;
  assert.deepEqual(execution, run);
  assert.equal(trace.kind, "poisson-training-row-omission");
  assert.equal(trace.version, 1);
  assert.equal(trace.unit, spec.measurement.unit);
  assert.deepEqual(trace.source, { releaseId: release.id, snapshotPointer: "/poissonModel" });
  assert.deepEqual(trace.priors, { intercept: spec.interceptPrior, ...(spec.covariate && { slope: spec.covariate.prior }) });
  const holdoutIndex = spec.rows.findIndex(({ count }) => count.id === prediction.countEvidenceId);
  assert.equal(trace.holdout.countEvidenceId, prediction.countEvidenceId);
  assert.equal(trace.holdout.rowKey, prediction.rowKey);
  assert.deepEqual(trace.holdout.bindings, run.bindings.filter(({ pin }) => pin.row === holdoutIndex));
  for (const measure of ["mean", "variance", "logPredictiveMass"]) {
    assert.equal(trace.baseline[measure], prediction[measure]);
  }
  const design = referenceDesign(spec);
  const trainingRows = spec.rows.flatMap(({ role }, index) => role === "training" ? [index] : []);
  assert.equal(trace.omissions.length, trainingRows.length);
  for (const [index, omitted] of trace.omissions.entries()) {
    const row = trainingRows[index];
    assert.equal(omitted.omitted.rowKey, spec.rows[row].count.observation.rowKey);
    assert.deepEqual(omitted.omitted.bindings, run.bindings.filter(({ pin }) => pin.row === row));
    const retained = trainingRows.filter((candidate) => candidate !== row).map((candidate) => design[candidate]);
    const covariates = retained.map(({ x }) => x);
    if (spec.covariate && Math.max(...covariates) - Math.min(...covariates) < 1e-8) {
      assert.equal(omitted.status, "unavailable");
      assert.equal(omitted.reason.code, "poisson-training-rank");
      assert.equal(omitted.change, undefined);
      continue;
    }
    assert.equal(omitted.status, "estimated");
    const [expected] = referencePrediction(retained, [design[holdoutIndex]], spec.interceptPrior, spec.covariate?.prior);
    const reference = { mean: expected.mean, variance: expected.mean + expected.rateVariance, logPredictiveMass: expected.logPredictiveMass };
    for (const measure of Object.keys(reference)) {
      close(omitted.refit[measure], reference[measure]);
      assert.equal(omitted.change[measure], prediction[measure] - omitted.refit[measure]);
    }
  }
  for (const change of [
    (input) => { input.release.snapshotSha256 = "0".repeat(64); },
    (input) => { input.evidence.find((pin) => pin.split === "training" && pin.role === "exposure").dataset.sourceSha256 = "0".repeat(64); },
    (input) => { input.evidence.find((pin) => pin.id === prediction.countEvidenceId).observation.value += 1; },
  ]) {
    const altered = structuredClone(run.request);
    change(altered);
    await request(path, 422, altered);
  }
  await request(`${endpoint}&countEvidenceId=${spec.rows[trainingRows[0]].count.id}`, 422, run.request);
  return { path, replay };
}

async function verifyPredictionTraces(release, run, reference) {
  const spec = release.snapshot.poissonModel;
  const endpoint = "inference/execution/replay?diagnostic=poisson-prediction-v1";
  const traces = [];
  for (const [index, prediction] of run.output.heldOut.predictions.entries()) {
    const path = `${endpoint}&countEvidenceId=${prediction.countEvidenceId}`;
    const replay = await request(path, 200, run.request);
    const { trace, ...execution } = replay;
    assert.deepEqual(execution, run);
    assert.equal(trace.kind, "poisson-prediction");
    assert.equal(trace.version, 1);
    assert.deepEqual(trace.source, { releaseId: release.id, snapshotPointer: "/poissonModel" });
    assert.deepEqual(trace.measurement.source.measurementModel, spec.measurement.measurementModel);
    assert.equal(trace.measurement.variance, 0);
    assert.deepEqual(trace.priors, { intercept: spec.interceptPrior, ...(spec.covariate && { slope: spec.covariate.prior }) });
    assert.equal(trace.trainingRowCount, spec.rows.filter(({ role }) => role === "training").length);
    assert.deepEqual(trace.prediction, prediction);
    close(trace.prediction.mean, reference[index].mean);
    close(trace.prediction.conditionalCountVariance, reference[index].mean);
    close(trace.prediction.coefficientVariance, reference[index].rateVariance);
    close(trace.prediction.variance, reference[index].mean + reference[index].rateVariance);
    close(trace.prediction.logPredictiveMass, reference[index].logPredictiveMass);
    const rowIndex = spec.rows.findIndex(({ count }) => count.id === prediction.countEvidenceId);
    const row = spec.rows[rowIndex];
    assert.deepEqual(trace.inputs.map(({ pin }) => pin), run.request.evidence.filter((pin) => pin.row === rowIndex));
    for (const { pin, snapshotPointer, transformation, sourceCells } of trace.inputs) {
      assert.equal(pin.split, "holdout");
      assert.equal(snapshotPointer, `/poissonModel/rows/${rowIndex}/${pin.role}`);
      assert.deepEqual(transformation, row[pin.role].transformation);
      assert.deepEqual(sourceCells, row[pin.role].sourceCells);
    }
    close(trace.design.offset, Math.log(row.exposure.observation.value));
    if (spec.covariate) {
      const { center, scale } = spec.covariate;
      assert.deepEqual(trace.design.covariate, { center, scale, standardized: (row.covariate.observation.value - center) / scale });
    } else {
      assert.equal(trace.design.covariate, undefined);
    }
    assert.ok(trace.unavailable.inputAttribution);
    traces.push({ path, replay });
  }

  const { path, replay } = traces[0];
  const tamperedEvidence = structuredClone(run.request);
  const selected = tamperedEvidence.evidence.find(({ id }) => id === replay.trace.prediction.countEvidenceId);
  selected.dataset.sourceSha256 = "0".repeat(64);
  await request(path, 422, tamperedEvidence);
  await request(path, 422, { ...run.request, release: { ...run.request.release, snapshotSha256: "0".repeat(64) } });
  await request(`${endpoint}&countEvidenceId=${spec.rows.find(({ role }) => role === "training").count.id}`, 422, run.request);
  await request(endpoint, 400, run.request);
  return traces;
}

test("two-year labor-to-permits prediction integrates the full Gaussian and replays pinned releases", async () => {
  const { panel, housing, spec, baselineSpec, target, countSpec, holdout, referencePeriod, scope, periods, labor, rate, commuters,
    sourceFramework, jointFramework, observations, leakedObservation, publishSource, source, pin, composition, candidate, forecastCutoff } =
    await prepareGaussianPoissonFixture(request, permits);
  for (const [poissonModel, issue] of [
    [{ ...spec, covariate: { ...spec.covariate, center: 100 } }, /transformed covariate/],
    [{ ...spec, interceptPrior: { ...spec.interceptPrior, upper: 20 } }, /rate across the prior bounds/],
  ]) assert.match((await request("releases/validate", 422, { ...housing.scope, poissonModel })).error, issue);
  const validate = (changes, expected = 422) => request("releases/validate", expected, { ...candidate, composition: { ...composition, ...changes } });
  await validate({}, 200);
  for (const role of ["count", "exposure"]) {
    const result = await validate({ target: { ...composition.target, role } });
    assert.match(result.error, /covariate/);
    assert.deepEqual(result.compatibilityDiagnostic, { category: "mathematical", code: "unsupported-target-role", path: "/composition/target/role" });
  }
  const incompatibilities = [
    [{ source: { ...composition.source, release: pin(target) } }, "mathematical", "unsupported-source-family", "/source/release"],
    [{ source: { ...composition.source, referencePeriod: periods[0] } }, "scope", "period-mismatch", "/source/referencePeriod"],
    [{ target: { ...composition.target, countEvidenceId: countSpec.rows.at(-1).count.id } }, "scope", "geography-mismatch", "/target/countEvidenceId"],
    [{ target: { ...composition.target, countEvidenceId: countSpec.rows[0].count.id } }, "scope", "holdout-row-required", "/target/countEvidenceId"],
    [{ mapping: { ...composition.mapping, unit: "fraction" } }, "semantic", "unit-mismatch", "/mapping/unit"],
    [{ target: { ...composition.target, release: { ...pin(target), snapshotSha256: "0".repeat(64) } } },
      "pin", "fingerprint-mismatch", "/target/release"],
  ];
  for (const [changes, category, code, diagnosticPath] of incompatibilities) {
    const result = await validate(changes);
    assert.deepEqual(result.compatibilityDiagnostic, { category, code, path: `/composition${diagnosticPath}` });
    assert.deepEqual(await request("releases", 422, {
      ...candidate, ...provenance, composition: { ...composition, ...changes },
    }), result);
  }
  const missing = await validate({ source: { ...composition.source, release: { ...pin(source), id: randomUUID() } } }, 404);
  assert.deepEqual(missing.compatibilityDiagnostic, { category: "pin", code: "release-not-found", path: "/composition/source/release" });
  const noCorrespondence = await validate({ mapping: { ...composition.mapping, semanticCorrespondence: "" } }, 400);
  assert.equal(noCorrespondence.compatibilityDiagnostic.code, "missing-correspondence");
  const { releases: rejected } = await request(`releases?domain=${candidate.domain}&framework=${candidate.framework}`, 200);
  assert.equal(rejected.length, 0);
  await validate({ prediction: "fixed-covariate" }, 400);
  const release = await request("releases", 201, { ...candidate, composition });
  const path = `releases/${release.id}`;
  const compiled = await request(`${path}/compile`, 200);
  assert.deepEqual(compiled.predictionContract.validation.trainingEvidenceIds, countSpec.rows.filter((r) => r.role === "training")
    .flatMap((r) => [r.count.id, r.exposure.id, r.covariate.id]));
  const infer = (...ids) => request(`${path}/inference?format=execution-v1${ids.map((id) => "&evidenceId=" + id).join("")}`, 200);
  const prior = await infer();
  const firstYear = await infer(observations[0].record.id);
  assert.deepEqual(firstYear.output.prediction, prior.output.prediction);
  const updated = await infer(observations[1].record.id);
  assert.equal(updated.bindings[0].measurement.releaseId, source.id);
  close(updated.output.posterior.mean, 60.4);
  close(updated.output.posterior.variance, 3.2);
  const training = countSpec.rows.filter((r) => r.role === "training").map((r) => ({ count: r.count.observation.value,
    exposure: r.exposure.observation.value, x: (r.covariate.observation.value - 55) / 5 }));
  const tracePath = "inference/execution/replay?diagnostic=gaussian-poisson-prediction-v1";
  const omissionPath = "inference/execution/replay?diagnostic=gaussian-poisson-observation-omission-v1";
  const sensitivityPath = "inference/execution/replay?diagnostic=gaussian-poisson-coefficient-prior-sensitivity-v1";
  const trainingOmissionPath = "inference/execution/replay?diagnostic=gaussian-poisson-training-row-omission-v1";
  const traces = [];
  const references = [];
  let conditionedReference;
  for (const [run, mean, variance] of [[prior, 58, 16], [updated, 60.4, 3.2]]) {
    const [reference] = referencePrediction(training, [{ count: 4, exposure: 1100, x: (mean - 55) / 5 }],
      spec.interceptPrior, spec.covariate.prior, Math.sqrt(variance) / 5);
    if (run === updated) conditionedReference = reference;
    const prediction = run.output.prediction;
    close(prediction.mean, reference.mean, 1e-6);
    close(prediction.variance, reference.mean + reference.rateVariance, 1e-6);
    close(prediction.logPredictiveMass, reference.logPredictiveMass, 1e-6);
    close(prediction.variance, prediction.conditionalCountVariance + prediction.coefficientVariance + prediction.predictorVariance);
    const replay = await request(tracePath, 200, run.request);
    const { trace, ...execution } = replay;
    assert.deepEqual(execution, run);
    assert.equal(trace.kind, "gaussian-poisson-prediction");
    assert.equal(trace.version, 1);
    assert.deepEqual(trace.source.release, pin(source));
    assert.deepEqual(trace.source.referencePeriod, referencePeriod);
    assert.equal(trace.source.equationPointer, compiled.predictionContract.validation.sourceEquation);
    close(trace.source.gaussian.mean, mean);
    close(trace.source.gaussian.variance, variance);
    assert.deepEqual(trace.source.conditioning.map(({ pin, measurement }) => ({ pin, measurement })),
      run.bindings.map(({ pin, measurement }) => ({ pin, measurement })));
    if (run === updated) {
      assert.deepEqual(trace.source.conditioning[0].transformation, observations[1].record.transformation);
      assert.deepEqual(trace.source.conditioning[0].sourceCells, observations[1].record.sourceCells);
    }
    assert.equal(trace.mapping.semanticCorrespondence, composition.mapping.semanticCorrespondence);
    assert.equal(trace.mapping.dependence, composition.dependence);
    assert.equal(trace.mapping.extrapolation, composition.prediction);
    close(trace.mapping.standardized.mean, (mean - 55) / 5);
    close(trace.mapping.standardized.variance, variance / 25);
    assert.deepEqual(trace.target.release, pin(target));
    assert.deepEqual(trace.target.measurement.source.measurementModel, countSpec.measurement.measurementModel);
    assert.equal(trace.target.measurement.variance, 0);
    assert.deepEqual(trace.target.trainingEvidenceIds, compiled.predictionContract.validation.trainingEvidenceIds);
    for (const [label, field, record] of [
      ["scoringOutcome", "count", holdout.count], ["exposure", "exposure", holdout.exposure],
      ["compatibilityCovariate", "covariate", holdout.covariate],
    ]) {
      const input = trace.target[label];
      assert.equal(input.pin.id, record.id);
      assert.equal(input.pin.dataset.sourceSha256, record.dataset.sourceSha256);
      assert.equal(input.snapshotPointer, `${compiled.predictionContract.validation.targetRow}/${field}`);
      assert.deepEqual(input.transformation, record.transformation);
      assert.deepEqual(input.sourceCells, record.sourceCells);
    }
    close(trace.target.offset, Math.log(1100));
    close(replay.output.prediction.conditionalCountVariance, reference.mean, 1e-6);
    close(replay.output.prediction.coefficientVariance, reference.coefficientVariance, 1e-6);
    close(replay.output.prediction.predictorVariance, reference.predictorVariance, 1e-6);
    traces.push(replay);
    references.push({ gaussianMean: mean, gaussianVariance: variance, mean: reference.mean,
      variance: reference.mean + reference.rateVariance, predictorVariance: reference.predictorVariance,
      logPredictiveMass: reference.logPredictiveMass });
  }
  const combined = await infer(...observations.map(({ record }) => record.id));
  assert.deepEqual(combined.output.prediction, updated.output.prediction);
  const omissionReplay = await request(omissionPath, 200, combined.request);
  const { trace: omissionTrace, ...originalExecution } = omissionReplay;
  assert.deepEqual(originalExecution, combined);
  assert.equal(omissionTrace.kind, "gaussian-poisson-observation-omission");
  assert.equal(omissionTrace.version, 1);
  assert.equal(omissionTrace.omissions.length, 2);
  for (const [index, omission] of omissionTrace.omissions.entries()) {
    assert.equal(omission.status, "estimated");
    assert.deepEqual(omission.omitted, combined.bindings[index]);
    assert.deepEqual(omission.retainedEvidenceIds, [observations[1 - index].record.id]);
    for (const [key, full] of Object.entries(references[1])) {
      const without = references[1 - index][key];
      close(omissionTrace.baseline[key], full, 1e-6);
      close(omission.without[key], without, 1e-6);
      close(omission.change[key], full - without, 1e-6);
      if (index === 0) assert.equal(omission.change[key], 0);
    }
  }
  const singleOmission = await request(omissionPath, 200, updated.request);
  assert.deepEqual(singleOmission.trace.omissions[0].retainedEvidenceIds, []);
  assert.deepEqual(singleOmission.trace.omissions[0].without, omissionTrace.omissions[1].without);
  await request(omissionPath, 422, prior.request);
  const sensitivityReplays = [];
  for (const [coefficient, alternativePrior] of [
    ["slope", { lower: -0.8, upper: 1.5, rationale: "Test a narrower range of employment rate ratios." }],
    ["intercept", { lower: -9.5, upper: -4.5, rationale: "Test narrower support for the permit rate at the reference employment level." }],
  ]) {
    const inputs = { version: 1, execution: updated.request, countEvidenceId: holdout.count.id, coefficient, prior: alternativePrior };
    const replay = await request(sensitivityPath, 200, inputs);
    const { trace, ...execution } = replay;
    assert.deepEqual(execution, updated);
    assert.equal(trace.kind, "gaussian-poisson-coefficient-prior-sensitivity");
    assert.equal(trace.version, 1);
    assert.deepEqual(trace.inputs, inputs);
    assert.deepEqual(trace.releasedPriors, { intercept: spec.interceptPrior, slope: spec.covariate.prior });
    close(trace.predictor.mean, 60.4);
    close(trace.predictor.variance, 3.2);
    close(trace.predictor.standardized.mean, 1.08);
    close(trace.predictor.standardized.variance, 3.2 / 25);
    const [alternativeReference] = referencePrediction(training, [{ count: 4, exposure: 1100, x: 1.08 }],
      coefficient === "intercept" ? alternativePrior : spec.interceptPrior,
      coefficient === "slope" ? alternativePrior : spec.covariate.prior, Math.sqrt(3.2) / 5);
    const quantities = (reference) => ({ mean: reference.mean, variance: reference.mean + reference.rateVariance,
      logPredictiveMass: reference.logPredictiveMass, conditionalCountVariance: reference.mean,
      coefficientVariance: reference.coefficientVariance, predictorVariance: reference.predictorVariance });
    const baseline = quantities(conditionedReference);
    const alternative = quantities(alternativeReference);
    for (const [key, value] of Object.entries(baseline)) {
      close(trace.baseline[key], value, 1e-6);
      close(trace.alternative[key], alternative[key], 1e-6);
      close(trace.change[key], alternative[key] - value, 1e-6);
    }
    assert.ok(Math.abs(trace.change.mean) > 1e-6);
    const unchanged = await request(sensitivityPath, 200, { ...inputs, prior: trace.releasedPriors[coefficient] });
    assert.deepEqual(unchanged.trace.alternative, trace.baseline);
    assert.ok(Object.values(unchanged.trace.change).every((value) => value === 0));
    sensitivityReplays.push(replay);
  }
  const sensitivityInputs = sensitivityReplays[0].trace.inputs;
  const trainingOmission = await request(trainingOmissionPath, 200, updated.request);
  const { trace: trainingTrace, ...trainingExecution } = trainingOmission;
  assert.deepEqual(trainingExecution, updated);
  assert.equal(trainingTrace.kind, "gaussian-poisson-training-row-omission");
  assert.equal(trainingTrace.version, 1);
  assert.deepEqual(trainingTrace.predictor, sensitivityReplays[0].trace.predictor);
  assert.deepEqual(trainingTrace.priors, { intercept: spec.interceptPrior, slope: spec.covariate.prior });
  assert.deepEqual(trainingTrace.baseline, sensitivityReplays[0].trace.baseline);
  assert.equal(trainingTrace.omissions.length, 3);
  const trainingRows = countSpec.rows.filter(({ role }) => role === "training");
  for (const [index, omission] of trainingTrace.omissions.entries()) {
    assert.equal(omission.status, "estimated", JSON.stringify(omission));
    const row = trainingRows[index];
    assert.equal(omission.omitted.rowKey, row.count.observation.rowKey);
    assert.deepEqual(omission.retainedCountEvidenceIds, trainingRows.filter((_, i) => i !== index).map(({ count }) => count.id));
    assert.deepEqual(omission.omitted.bindings.map(({ role, pin, snapshotPointer, transformation, sourceCells }) =>
      ({ role, id: pin.id, sha256: pin.dataset.sourceSha256, snapshotPointer, transformation, sourceCells })),
    ["count", "exposure", "covariate"].map((role) => ({
      role, id: row[role].id, sha256: row[role].dataset.sourceSha256, snapshotPointer: `/poissonModel/rows/${index}/${role}`,
      transformation: row[role].transformation, sourceCells: row[role].sourceCells,
    })));
    const [refit] = referencePrediction(training.filter((_, i) => i !== index), [{ count: 4, exposure: 1100, x: 1.08 }],
      spec.interceptPrior, spec.covariate.prior, Math.sqrt(3.2) / 5);
    for (const [key, full, reduced] of [
      ["mean", conditionedReference.mean, refit.mean],
      ["variance", conditionedReference.mean + conditionedReference.rateVariance, refit.mean + refit.rateVariance],
      ["logPredictiveMass", conditionedReference.logPredictiveMass, refit.logPredictiveMass],
      ["conditionalCountVariance", conditionedReference.mean, refit.mean],
      ["coefficientVariance", conditionedReference.coefficientVariance, refit.coefficientVariance],
      ["predictorVariance", conditionedReference.predictorVariance, refit.predictorVariance],
    ]) {
      close(omission.refit[key], reduced, 1e-6);
      close(omission.change[key], full - reduced, 1e-6);
    }
  }
  await request(trainingOmissionPath, 422, { ...updated.request,
    release: { ...updated.request.release, snapshotSha256: "0".repeat(64) } });
  await request(sensitivityPath, 422, { ...sensitivityInputs, countEvidenceId: countSpec.rows.at(-1).count.id });
  await request(sensitivityPath, 422, { ...sensitivityInputs, coefficient: "intercept",
    prior: { lower: 0, upper: 30, rationale: "Exercise the constituent row-rate limit." } });
  for (const change of [
    (input) => { input.composition.manifest.source.release.snapshotSha256 = "0".repeat(64); },
    (input) => { input.composition.manifest.target.release.snapshotSha256 = "0".repeat(64); },
    (input) => { input.evidence[0].dataset.sourceSha256 = "0".repeat(64); },
  ]) {
    const altered = structuredClone(updated.request);
    change(altered);
    await request(tracePath, 422, altered);
    await request(omissionPath, 422, altered);
    await request(trainingOmissionPath, 422, altered);
    await request(sensitivityPath, 422, { ...sensitivityInputs, execution: altered });
  }
  await housing.seal(2);
  const targetSuccessor = await request("releases", 201, { ...housing.scope, revision: 3, title: "Permits without employment", poissonModel: baselineSpec });
  assert.equal(targetSuccessor.previousReleaseId, target.id);
  assert.match((await validate({ target: { ...composition.target, release: pin(targetSuccessor) } })).error, /released Poisson covariate/);
  const comparisonOptions = () => request(`${path}/comparison-options?family=holdout`, 200);
  const options = await comparisonOptions();
  assert.deepEqual(options.releases.map(({ id, holdout }) => [id, holdout.map((record) => record.id)]), [[targetSuccessor.id, [holdout.count.id]]]);
  assert.ok(options.conditioning.some(({ id }) => id === observations[0].record.id));
  assert.ok(!options.conditioning.some(({ id }) => id === leakedObservation.id));
  const comparisonPlan = {
    forecastCutoff, holdoutEvidenceIds: [holdout.count.id],
    numerator: { release: pin(release), availabilityRationale: "The employment state model and the 2025 survey were available by the cutoff.",
      gaussianConditioningEvidenceIds: [observations[0].record.id] },
    denominator: { release: pin(targetSuccessor), availabilityRationale: "The training counts and planned exposure were available by the cutoff." },
  };
  const compare = (plan, status = 200) => request("inference/comparison", status, plan);
  const result = await compare(comparisonPlan);
  assert.equal(result.inputs.version, 3);
  assert.equal(result.inputs.protocol.matchedCount.exposure.id, holdout.exposure.id);
  assert.equal(result.inputs.protocol.matchedCount.gaussianBindings[0].measurement.releaseId, source.id);
  assert.equal(result.inputs.protocol.matchedCount.assumptions, composition.assumptions);
  assert.deepEqual(result.inputs.executions.numerator, firstYear.request);
  const baselineExecution = await request("inference/execution/replay", 200, result.inputs.executions.denominator);
  assert.deepEqual(baselineExecution.output.heldOut.predictions.map(({ countEvidenceId }) => countEvidenceId), [holdout.count.id]);
  const row = result.rows[0];
  assert.equal(result.rows.length, 1);
  const [mixedReference] = referencePrediction(training, [{ count: 4, exposure: 1100, x: (58 - 55) / 5 }],
    spec.interceptPrior, spec.covariate.prior, 4 / 5);
  const [baselineReference] = referencePrediction(training, [{ count: 4, exposure: 1100, x: 0 }], spec.interceptPrior);
  close(row.numerator.logScore, mixedReference.logPredictiveMass, 1e-6);
  close(row.denominator.logScore, baselineReference.logPredictiveMass, 1e-6);
  close(row.difference, mixedReference.logPredictiveMass - baselineReference.logPredictiveMass, 1e-6);
  assert.equal(result.comparison.difference, row.difference);
  assert.ok(row.numerator.uncertainty.predictorVariance > 0);
  assert.equal(row.denominator.uncertainty.predictorVariance, undefined);
  close(row.numerator.variance, row.numerator.uncertainty.conditionalCountVariance +
    row.numerator.uncertainty.coefficientVariance + row.numerator.uncertainty.predictorVariance);
  const saved = await request("held-out-comparisons", 201, { id: randomUUID(), title: "Matched labor-to-permits comparison", inputs: result.inputs });
  assert.deepEqual(saved.snapshot, result);
  const compareWithEvidence = (id) => compare({ ...comparisonPlan,
    numerator: { ...comparisonPlan.numerator, gaussianConditioningEvidenceIds: [id] } }, 422);
  assert.match((await compareWithEvidence(observations[1].record.id)).error, /available at the cutoff/);
  assert.match((await compareWithEvidence(leakedObservation.id)).error, /source cells/);
  assert.match((await compare({ ...comparisonPlan, forecastCutoff: "2025-12-30" }, 422)).error, /available at the cutoff/);
  assert.match((await compare({ ...comparisonPlan, forecastCutoff: "2026-01-01" }, 422)).error, /follow the cutoff/);
  assert.match((await compare({ ...comparisonPlan, holdoutEvidenceIds: [countSpec.rows.at(-1).count.id] }, 422)).error, /single held-out count/);
  assert.match((await compare({ ...comparisonPlan, denominator: { ...comparisonPlan.denominator, release: pin(target) } }, 422)).error, /intercept-only/);
  for (const change of [
    (input) => { input.executions.numerator.composition.manifest.mapping.semanticCorrespondence = "Changed correspondence"; },
    (input) => { input.executions.numerator.evidence[0].id = randomUUID(); },
    (input) => { input.plan.denominator.release.snapshotSha256 = "0".repeat(64); },
    (input) => { delete input.executions.denominator.identity.method.fitDiagnosticsVersion; },
    (input) => { input.protocol.matchedCount.exposure.id = randomUUID(); },
  ]) {
    const altered = structuredClone(result.inputs);
    change(altered);
    await request("inference/comparison/replay", 422, altered);
  }
  await sourceFramework.seal(2);
  const nearFixed = await publishSource(3, 1e-12);
  assert.equal(nearFixed.previousReleaseId, source.id);
  for (const replay of traces) {
    assert.deepEqual(await request(tracePath, 200, replay.request), replay);
  }
  assert.deepEqual(await request(omissionPath, 200, combined.request), omissionReplay);
  assert.deepEqual(await request(trainingOmissionPath, 200, updated.request), trainingOmission);
  for (const replay of sensitivityReplays) {
    assert.deepEqual(await request(sensitivityPath, 200, replay.trace.inputs), replay);
  }
  await jointFramework.seal(2);
  const fixed = await request("releases", 201, { ...candidate, revision: 3,
    composition: { ...composition, source: { ...composition.source, release: pin(nearFixed) } } });
  const fixedRun = await request(`releases/${fixed.id}/inference`, 200);
  const standalone = await request(`releases/${target.id}/inference?format=execution-v1`, 200);
  await request(tracePath, 422, standalone.request);
  await request(omissionPath, 422, standalone.request);
  await request(trainingOmissionPath, 422, standalone.request);
  await request(sensitivityPath, 422, { ...sensitivityInputs, execution: standalone.request });
  const fixedReference = standalone.output.heldOut.predictions.find((r) => r.countEvidenceId === holdout.count.id);
  for (const field of ["mean", "variance", "logPredictiveMass"]) close(fixedRun.prediction[field], fixedReference[field]);
  const archived = await request(`held-out-comparisons?id=${saved.id}&replay=true`, 200);
  assert.equal(archived.matches, true);
  assert.deepEqual(archived.result, result);
  // Change only the realized count and the recorded holdout covariate. Neither contributes to fitting.
  await housing.seal(3);
  const revisedRows = await housing.publishData(panel.sourceText.replace("alder-2026|4|1100|58", "alder-2026|8|1100|43"), 1);
  const revisedTarget = await request("releases", 201, { ...housing.scope, revision: 4, title: "Revised held-out observations",
    poissonModel: { ...spec, rows: revisedRows } });
  await jointFramework.seal(3);
  const revisedJoint = await request("releases", 201, { ...candidate, revision: 4, composition: { ...composition,
    target: { ...composition.target, release: pin(revisedTarget), countEvidenceId: revisedRows[3].countEvidenceId } } });
  const rescored = await request(`releases/${revisedJoint.id}/inference`, 200);
  close(rescored.prediction.mean, prior.output.prediction.mean);
  close(rescored.prediction.variance, prior.output.prediction.variance);
  for (const [i, coefficient] of rescored.posterior.coefficients.entries()) {
    close(coefficient.mean, prior.output.posterior.coefficients[i].mean);
    close(coefficient.variance, prior.output.posterior.coefficients[i].variance);
  }
  assert.notEqual(rescored.prediction.logPredictiveMass, prior.output.prediction.logPredictiveMass);
  async function publishChangedBaseline(revision, title, patch) {
    await housing.seal(revision - 1);
    return request("releases", 201, { ...housing.scope, revision, title, poissonModel: { ...baselineSpec, ...patch } });
  }
  const { records: [otherExposure] } = await request("dataset-evidence", 201, { datasetId: holdout.exposure.dataset.id,
    datasetVersion: holdout.exposure.dataset.version, target: spec.exposure.target, transformationSlug: "unverified-exposure",
    rowKeys: [holdout.exposure.observation.rowKey] });
  const exposureRows = baselineSpec.rows.map((row) => row.countEvidenceId === holdout.count.id
    ? { ...row, exposureEvidenceId: otherExposure.id } : row);
  await housing.seal(4);
  const measurement = await request("measurement-models", 201, { ...housing.measurementInput, revision: 5,
    modelId: housing.measurement.id, expectedRevision: housing.measurement.revision });
  const otherMeasurement = await request("releases", 201, { ...housing.scope, revision: 5, title: "Different count revision",
    poissonModel: { ...baselineSpec, measurement: { id: measurement.id, revision: measurement.revision } } });
  const otherOutcome = await publishChangedBaseline(6, "Different holdout count", {
    rows: baselineSpec.rows.filter(({ countEvidenceId }) => countEvidenceId !== holdout.count.id),
  });
  const exposureBaseline = await publishChangedBaseline(7, "Different holdout exposure", { rows: exposureRows });
  const otherTraining = await publishChangedBaseline(8, "Different training fit", { rows: baselineSpec.rows.slice(1) });
  const compareAgainst = (baseline) => compare({ ...comparisonPlan, denominator: { ...comparisonPlan.denominator, release: pin(baseline) } }, 422);
  assert.match((await compareAgainst(otherMeasurement)).error, /measurement revision/);
  assert.match((await compareAgainst(otherOutcome)).error, /pin the composition.s held-out count/);
  assert.match((await compareAgainst(exposureBaseline)).error, /same held-out exposure pin/);
  assert.match((await compareAgainst(otherTraining)).error, /same training counts and exposures/);
  assert.deepEqual((await comparisonOptions()).releases.map(({ id }) => id), [targetSuccessor.id]);

  await housing.seal(8);
  const unverifiedTarget = await request("releases", 201, { ...housing.scope, revision: 9, title: "No exposure date",
    poissonModel: { ...spec, rows: spec.rows.map((row) => row.countEvidenceId === holdout.count.id
      ? { ...row, exposureEvidenceId: otherExposure.id } : row) } });
  await jointFramework.seal(4);
  const unverified = await request("releases", 201, { ...candidate, revision: 5, title: "Composition without exposure availability",
    composition: { ...composition, target: { ...composition.target, release: pin(unverifiedTarget) } } });
  assert.match((await compare({ ...comparisonPlan, numerator: { ...comparisonPlan.numerator, release: pin(unverified) },
    denominator: { ...comparisonPlan.denominator, release: pin(exposureBaseline) } }, 422)).error, /recorded collection period/);

  await sourceFramework.seal(3);
  const wideSource = await publishSource(4, 1e6);
  await jointFramework.seal(5);
  const wide = await request("releases", 201, { ...candidate, revision: 6, title: "Composition beyond predictive numerical range",
    composition: { ...composition, source: { ...composition.source, release: pin(wideSource) } } });
  const failed = await compare({ ...comparisonPlan, numerator: { ...comparisonPlan.numerator, release: pin(wide) } });
  assert.equal(failed.rows[0].numerator.status, "failed");
  assert.equal(failed.rows[0].denominator.status, "scored");
  assert.equal(failed.comparison.difference, null);
  assert.equal(failed.diagnostics.numerator[0].stage, "numerical");
  assert.deepEqual(await request("inference/comparison/replay", 200, failed.inputs), failed);
  await sourceFramework.seal(4);
  const newScope = { domain: labor.slug, framework: sourceFramework.framework, revision: 5 };
  const commuterModel = await request("structural-models", 201, { ...newScope, label: "Commuter employment",
    specification: { kind: "linear-gaussian", timeIndexed: true, assumptions: "Synthetic commuter population.",
      equations: [{ variable: rate, parents: [], intercept: 58, noiseVariance: 16, referencePeriod,
        contract: { ...scope, population: commuters, unit: "percent" } }] } });
  const commuterRelease = await request("releases", 201, { ...newScope, title: "Commuter employment",
    structuralModel: { id: commuterModel.id, revision: commuterModel.revision } });
  const populationMismatch = await validate({ source: { ...composition.source, release: pin(commuterRelease) } });
  assert.match(populationMismatch.error, /population definition/);
  assert.equal(populationMismatch.compatibilityDiagnostic.code, "population-mismatch");
  assert.deepEqual(await request("inference/execution/replay", 200, updated.request), updated);
});

test("publishes, scores and replays synthetic permit count releases", async (t) => {
  const { scope, seal, measurement, measurementInput, specification, publishData } = await preparePoissonFixture(request, permits, "Synthetic ADU permits");
  const first = specification.rows[0].countEvidenceId;
  const likelihoodPath = `measurement-models/${measurement.id}/likelihood`;
  const exact = await request(likelihoodPath, 200, { revision: 1, evidenceId: first, targetValue: 0 });
  assert.equal(exact.likelihood.value, 0);
  assert.equal(exact.uncertainty.measurementVariance, 0);
  assert.equal((await request(likelihoodPath, 200, { ...exact.inputs, targetValue: 1 })).likelihood.value, null);
  assert.deepEqual(await request(likelihoodPath, 200, exact.inputs), exact);
  await request(likelihoodPath, 400, { ...exact.inputs, targetVariance: 1 });

  const { covariate, ...withoutSlope } = specification;
  const baseline = await request("releases", 201, { ...scope, title: "Permit baseline", poissonModel: { ...withoutSlope,
    rows: specification.rows.map(({ role, countEvidenceId, exposureEvidenceId }) => ({ role, countEvidenceId, exposureEvidenceId })),
  } });
  const validation = await request("releases/validate", 200, { ...scope, poissonModel: specification });
  assert.equal(validation.modelKind, specification.kind);
  assert.equal(validation.rowCount, 8);
  await request("releases/validate", 422, { ...scope, poissonModel: { ...specification, covariate: { ...covariate, scale: 1e12 } } });
  await request("releases/validate", 422, { ...scope, poissonModel: { ...specification, rows: specification.rows.map((row, index) =>
    index === 0 ? { ...row, exposureEvidenceId: specification.rows[4].exposureEvidenceId } : index === 4 ?
      { ...row, exposureEvidenceId: specification.rows[0].exposureEvidenceId } : row) } });
  await request("releases/validate", 422, { ...scope, poissonModel: { ...specification, rows: specification.rows.map((row, index) =>
    index === 0 ? { ...row, role: "holdout" } : row) } });

  await seal(2);
  const slope = await request("releases", 201, { ...scope, revision: 3, title: "Permit forecast with lagged rate", poissonModel: specification });
  const compiled = await request(`releases/${slope.id}/compile`, 200);
  assert.equal(compiled.compiler.mode, "poisson-log-linear");
  assert.deepEqual(compiled.specification, slope.snapshot.poissonModel);
  assert.equal(compiled.measurementSource.measurementModel.id, measurement.id);

  const inferencePath = (release) => `releases/${release.id}/inference?format=execution-v1`;
  const baselineRun = await request(inferencePath(baseline), 200);
  const slopeRun = await request(inferencePath(slope), 200);
  const slopeSensitivity = await verifyPriorSensitivity(slope, slopeRun, "slope", {
    lower: -0.5, upper: 1.3, rationale: "Test a narrower range of permit rate ratios.",
  });
  const failedSensitivity = await request(priorSensitivityPath, 422, {
    ...slopeSensitivity.trace.inputs, prior: { lower: 0.8, upper: 1.5, rationale: "Exercise a refit that exceeds the numerical budget." },
  });
  assert.match(failedSensitivity.error, /did not converge/);
  await request(priorSensitivityPath, 422, { ...slopeSensitivity.trace.inputs, execution: baselineRun.request });
  const permitOmissions = [await verifyTrainingOmission(baseline, baselineRun), await verifyTrainingOmission(slope, slopeRun)];
  const { metricContext, uncertaintyReport } = slopeRun.output.heldOut;
  assert.equal(slopeRun.request.identity.method.fitDiagnosticsVersion, 1);
  assert.equal(metricContext.validation.fit, "training-only");
  assert.equal(metricContext.metrics.expectedZeros.method.id, "sum-predictive-zero-probabilities");
  assert.equal(uncertaintyReport.components.measurement.quantities[0].value, 0);
  assert.equal(uncertaintyReport.components.evaluationSampling.status, "unavailable");
  const legacyExecution = structuredClone(slopeRun);
  delete legacyExecution.request.identity.method.fitDiagnosticsVersion;
  delete legacyExecution.output.heldOut.metricContext;
  delete legacyExecution.output.heldOut.uncertaintyReport;
  assert.deepEqual(await request("inference/execution/replay", 200, legacyExecution.request), legacyExecution);
  const permitTraces = [];
  for (const [release, run] of [[baseline, baselineRun], [slope, slopeRun]]) {
    const reference = referenceForRelease(release);
    const { heldOut, evidenceScore, uncertainty } = run.output;
    assert.equal(run.request.identity.method.accuracy, "approximate");
    assert.equal(heldOut.scoringRule, "sum-pointwise-log-predictive-mass");
    assert.equal(heldOut.observedZeros, 1);
    assert.equal(uncertainty.measurementVariance, 0);
    assert.equal(evidenceScore.kind, "log-probability");
    close(heldOut.score, reference.reduce((sum, row) => sum + row.logPredictiveMass, 0));
    permitTraces.push(...await verifyPredictionTraces(release, run, reference));
  }
  assert.deepEqual(baselineRun.output.heldOut.predictions.map(({ countEvidenceId }) => countEvidenceId),
    slopeRun.output.heldOut.predictions.map(({ countEvidenceId }) => countEvidenceId));
  assert.notEqual(slopeRun.output.heldOut.score, baselineRun.output.heldOut.score);
  t.diagnostic(`Held-out log scores: intercept-only ${baselineRun.output.heldOut.score.toFixed(4)}, lagged-rate ${slopeRun.output.heldOut.score.toFixed(4)}.`);
  assert.equal(slopeRun.bindings[0].measurement.measurementModel.revision, 1);
  assert.equal(slopeRun.request.evidence[0].observation.value, 0);
  assert.equal(slopeRun.request.evidence[12].split, "holdout");
  assert.equal(slopeRun.request.evidence[13].role, "exposure");
  assert.equal(slopeRun.request.evidence[14].role, "covariate");

  const pin = (release) => ({ id: release.id, snapshotSha256: release.snapshotSha256 });
  const candidate = (release) => ({ release: pin(release), availabilityRationale:
    "Synthetic training counts were finalized at the cutoff. Exposure and prior-year rates were assigned before the forecast period." });
  const plan = { forecastCutoff: "2025-12-31",
    holdoutEvidenceIds: specification.rows.filter(({ role }) => role === "holdout").map(({ countEvidenceId }) => countEvidenceId),
    numerator: candidate(slope), denominator: candidate(baseline) };
  const matched = await request("inference/comparison", 200, plan);
  assert.equal(matched.inputs.protocol.scoring, "sum-pointwise-log-predictive-mass");
  assert.deepEqual(matched.inputs.executions, { numerator: slopeRun.request, denominator: baselineRun.request });
  assert.equal(matched.evaluatedRowCount, 4);
  assert.deepEqual(matched.rows.map(({ evidenceId }) => evidenceId), plan.holdoutEvidenceIds);
  close(matched.comparison.numeratorTotal, slopeRun.output.heldOut.score);
  close(matched.comparison.denominatorTotal, baselineRun.output.heldOut.score);
  close(matched.comparison.difference, slopeRun.output.heldOut.score - baselineRun.output.heldOut.score);
  matched.rows.forEach((row, i) => {
    const predicted = slopeRun.output.heldOut.predictions[i];
    close(row.numerator.logScore, predicted.logPredictiveMass);
    assert.deepEqual(row.numerator.uncertainty, { measurementVariance: 0,
      conditionalCountVariance: predicted.conditionalCountVariance, coefficientVariance: predicted.coefficientVariance });
    const { components } = row.numerator.uncertaintyReport;
    assert.equal(components.measurement.status, "quantified");
    assert.equal(components.measurement.basis, "assumed");
    assert.deepEqual(components.measurement.quantities, [{ kind: "variance", value: 0, unit: "(permits)²" }]);
    close(components.process.quantities[0].value, predicted.conditionalCountVariance);
    close(components.parameter.quantities[0].value, predicted.coefficientVariance);
    assert.equal(components.structural.status, "unavailable");
    assert.equal("quantities" in components.structural, false);
  });
  assert.equal(matched.uncertaintyReport.target, "paired-log-score-difference");
  assert.equal(matched.uncertaintyReport.components.predictive.status, "unavailable");
  await request("inference/comparison", 422, { ...plan, holdoutEvidenceIds: [...plan.holdoutEvidenceIds].reverse() });
  await request("inference/comparison", 422, { ...plan, forecastCutoff: "2026-01-01" });
  await request("inference/comparison", 422, { ...plan, forecastCutoff: "2025-12-30" });
  const changedScoring = structuredClone(matched.inputs);
  changedScoring.protocol.implementationVersion++;
  await request("inference/comparison/replay", 422, changedScoring);
  const groupedDesign = { kind: "grouped-geography",
    samplingRationale: "For this fixture, treat the simulated municipalities as independent, exchangeable evaluation groups conditional on the training fit." };
  const grouped = await request("inference/comparison", 200, { ...plan, validation: groupedDesign });
  assert.equal(grouped.inputs.version, 2);
  assert.deepEqual(grouped.inputs.plan.validation, groupedDesign);
  assert.deepEqual(grouped.comparison, matched.comparison);
  assert.deepEqual(grouped.rows, matched.rows);
  const changedGroups = structuredClone(grouped.inputs);
  changedGroups.protocol.validation.groups.reverse();
  await request("inference/comparison/replay", 422, changedGroups);
  await request("inference/comparison/replay", 422, { ...grouped.inputs, version: 1 });
  await request("inference/comparison/replay", 422, { ...grouped.inputs, uncertaintyVersion: undefined });

  const revised = await request("measurement-models", 201, { ...measurementInput, revision: 3, modelId: measurement.id, expectedRevision: 1 });
  const updatedRows = await publishData(permits.sourceText.replace("cedar-2026|13|", "cedar-2026|17|"), 1);
  await seal(3);
  const successor = await request("releases", 201, { ...scope, revision: 4, title: "Revised holdout source", poissonModel: { ...specification,
    rows: updatedRows, measurement: { id: revised.id, revision: revised.revision },
  } });
  const successorRun = await request(inferencePath(successor), 200);
  assert.deepEqual(successorRun.output.posterior, slopeRun.output.posterior);
  assert.deepEqual(successorRun.output.evidenceScore, slopeRun.output.evidenceScore);
  assert.notEqual(successorRun.output.heldOut.score, slopeRun.output.heldOut.score);
  for (const { path, replay } of permitTraces) {
    assert.deepEqual(await request(path, 200, replay.request), replay);
  }
  assert.equal(successor.previousReleaseId, slope.id);
  assert.deepEqual(await request(priorSensitivityPath, 200, slopeSensitivity.trace.inputs), slopeSensitivity);
  for (const { path, replay } of permitOmissions) {
    assert.deepEqual(await request(path, 200, replay.request), replay);
  }
  await request("inference/comparison", 422, { ...plan, numerator: candidate(successor) });
  assert.deepEqual(await request("inference/comparison/replay", 200, matched.inputs), matched);
  assert.deepEqual(await request("inference/comparison/replay", 200, grouped.inputs), grouped);
  const legacy = structuredClone(matched);
  delete legacy.inputs.uncertaintyVersion;
  delete legacy.uncertaintyReport;
  for (const row of legacy.rows) {
    delete row.numerator.uncertaintyReport;
    delete row.denominator.uncertaintyReport;
  }
  assert.deepEqual(await request("inference/comparison/replay", 200, legacy.inputs), legacy);
  await request("inference/comparison/replay", 422, { ...matched.inputs, uncertaintyVersion: 2 });
  assert.deepEqual(await request("inference/execution/replay", 200, slopeRun.request), slopeRun);
  assert.deepEqual(await request(inferencePath(baseline), 200), baselineRun);
  const tampered = structuredClone(slopeRun.request);
  tampered.evidence[12].split = "training";
  await request("inference/execution/replay", 422, tampered);
  await request(`releases/${slope.id}/inference?evidenceId=${first}`, 422);

  const fractionalRows = await publishData(permits.sourceText.replace("cedar-2026|13|", "cedar-2026|13.5|"), 2);
  await request("releases/validate", 422, { ...scope, revision: 4, poissonModel: { ...specification, rows: fractionalRows } });

  const sharpRows = await publishData(permits.sourceText.replace("cedar-2025|9|", "cedar-2025|100000|"), 3);
  await seal(4);
  const sharp = await request("releases", 201, { ...scope, revision: 5, title: "Sharp posterior numerical limit", poissonModel: {
    ...specification, rows: sharpRows,
  } });
  const failure = await request(inferencePath(sharp), 422);
  assert.match(failure.error, /did not converge within its .* evaluation budget/);
  await seal(5);
  const stable = await request("releases", 201, { ...scope, revision: 6, title: "Stable fit on the matched holdout",
    poissonModel: { ...specification, rows: sharpRows.map((row, index) =>
      row.role === "training" ? specification.rows[index] : row) } });
  const incomplete = await request("inference/comparison", 200, { ...plan,
    holdoutEvidenceIds: sharpRows.filter(({ role }) => role === "holdout").map(({ countEvidenceId }) => countEvidenceId),
    numerator: candidate(sharp), denominator: candidate(stable), validation: groupedDesign });
  assert.equal(incomplete.evaluatedRowCount, 0);
  assert.equal(incomplete.comparison.numeratorTotal, null);
  assert.ok(Number.isFinite(incomplete.comparison.denominatorTotal));
  assert.equal(incomplete.comparison.difference, null);
  assert.equal(incomplete.diagnostics.numerator[0].code, "poisson-quadrature-budget");
  assert.ok(incomplete.rows.every((row) => row.numerator.status === "failed" && row.denominator.status === "scored" && row.difference === null));
  assert.equal(incomplete.rows[0].numerator.uncertaintyReport.components.predictive.status, "unavailable");
  assert.ok(incomplete.validation.groups.every(({ pairedRowCount, difference }) => pairedRowCount === 0 && difference === null));
  assert.equal(incomplete.uncertaintyReport.components.evaluationSampling.status, "unavailable");
  assert.deepEqual(await request("inference/comparison/replay", 200, incomplete.inputs), incomplete);
  t.diagnostic(`Poisson omission Workspace fixture ${JSON.stringify({ domain: scope.domain, framework: scope.framework,
    title: slope.title, version: slope.version, releaseId: slope.id, countEvidenceId: permitOmissions[1].replay.trace.holdout.countEvidenceId,
    rowKey: permitOmissions[1].replay.trace.holdout.rowKey })}`);
});

test("reuses direct-count releases for synthetic library checkout forecasts", async (t) => {
  const library = JSON.parse(await readFile(new URL("../examples/synthetic-library-checkouts.json", import.meta.url), "utf8"));
  library.sourceText += "hill-2027|13|135|0.07\nlake-2027|24|110|0.18\n";
  const { scope, specification, seal } = await preparePoissonFixture(request, library, "Synthetic library checkouts");
  const poissonModel = {
    ...specification, interceptPrior: { lower: -5, upper: 1, rationale: "Bound checkout rates per open hour." },
  };
  const release = await request("releases", 201, { ...scope, title: "Library checkout forecast", poissonModel });
  const run = await request(`releases/${release.id}/inference?format=execution-v1`, 200);
  assert.equal(run.output.uncertainty.unit, "checkouts");
  assert.deepEqual(run.output.heldOut.predictions.map(({ rowKey }) => rowKey), ["hill-2026", "lake-2026", "hill-2027", "lake-2027"]);
  assert.deepEqual(await request("inference/execution/replay", 200, run.request), run);
  const libraryTraces = await verifyPredictionTraces(release, run, referenceForRelease(release));
  const libraryOmission = await verifyTrainingOmission(release, run);
  await seal(2);
  const interceptOnly = structuredClone(poissonModel);
  delete interceptOnly.covariate;
  for (const row of interceptOnly.rows) delete row.covariateEvidenceId;
  const alternate = await request("releases", 201, { ...scope, revision: 3, title: "Library checkout baseline",
    poissonModel: interceptOnly });
  const alternateRun = await request(`releases/${alternate.id}/inference?format=execution-v1`, 200);
  const interceptSensitivity = await verifyPriorSensitivity(alternate, alternateRun, "intercept", {
    lower: -3, upper: -2, rationale: "Test a narrower range for the checkout rate per open hour.",
  });
  const invalidRate = await request(priorSensitivityPath, 422, {
    ...interceptSensitivity.trace.inputs, prior: { lower: 0, upper: 30, rationale: "Exercise the released rate limits." },
  });
  assert.match(invalidRate.error, /rate across the prior bounds/);
  const interceptOmission = await verifyTrainingOmission(alternate, alternateRun);
  await seal(3);
  const identical = await request("releases", 201, { ...scope, revision: 4, title: "Same model, different release", poissonModel });
  for (const { path, replay } of libraryTraces) {
    assert.deepEqual(await request(path, 200, replay.request), replay);
  }
  assert.equal(alternate.previousReleaseId, release.id);
  assert.deepEqual(await request(libraryOmission.path, 200, libraryOmission.replay.request), libraryOmission.replay);
  assert.equal(identical.previousReleaseId, alternate.id);
  assert.deepEqual(await request(priorSensitivityPath, 200, interceptSensitivity.trace.inputs), interceptSensitivity);
  assert.deepEqual(await request(interceptOmission.path, 200, interceptOmission.replay.request), interceptOmission.replay);
  const candidate = ({ id, snapshotSha256 }) => ({ release: { id, snapshotSha256 },
    availabilityRationale: "Synthetic data and exposures were fixed before evaluation." });
  const plan = { forecastCutoff: "2025-12-31", numerator: candidate(release), denominator: candidate(alternate),
    holdoutEvidenceIds: specification.rows.filter(({ role }) => role === "holdout").map(({ countEvidenceId }) => countEvidenceId),
    validation: { kind: "grouped-geography",
      samplingRationale: "Assume the synthetic branches are independent and exchangeable, with dependence allowed within each branch." } };
  const grouped = await request("inference/comparison", 200, plan);
  const differences = grouped.rows.map(({ difference }) => difference);
  const [hill, lake] = grouped.validation.groups;
  assert.deepEqual(hill.evidenceIds, [plan.holdoutEvidenceIds[0], plan.holdoutEvidenceIds[2]]);
  assert.deepEqual(lake.evidenceIds, [plan.holdoutEvidenceIds[1], plan.holdoutEvidenceIds[3]]);
  assert.equal(hill.pairedRowCount, 2);
  close(hill.difference, differences[0] + differences[2]);
  close(lake.difference, differences[1] + differences[3]);
  const standardError = Math.abs(hill.difference - lake.difference);
  assert.ok(standardError > 0);
  close(grouped.validation.standardError, standardError);
  const sampling = grouped.uncertaintyReport.components.evaluationSampling;
  assert.equal(sampling.status, "quantified");
  close(sampling.quantities[0].value, standardError ** 2);

  const descriptive = await request("inference/comparison", 200, { ...plan, validation: { kind: "grouped-geography" } });
  assert.deepEqual(descriptive.validation.groups, grouped.validation.groups);
  assert.equal(descriptive.validation.standardError, undefined);
  assert.equal(descriptive.uncertaintyReport.components.evaluationSampling.status, "unavailable");

  const equal = await request("inference/comparison", 200, { ...plan, denominator: candidate(identical) });
  assert.equal(equal.validation.standardError, 0);
  assert.equal(equal.uncertaintyReport.components.evaluationSampling.status, "quantified");
  assert.equal(equal.uncertaintyReport.components.evaluationSampling.quantities[0].value, 0);

  await seal(4);
  const shortSlope = await request("releases", 201, { ...scope, revision: 5, title: "Uneven checkout panel",
    poissonModel: { ...poissonModel, rows: poissonModel.rows.slice(0, -1) } });
  await seal(5);
  const shortBaseline = await request("releases", 201, { ...scope, revision: 6, title: "Uneven checkout baseline",
    poissonModel: { ...interceptOnly, rows: interceptOnly.rows.slice(0, -1) } });
  const uneven = await request("inference/comparison", 200, { ...plan, holdoutEvidenceIds: plan.holdoutEvidenceIds.slice(0, -1),
    numerator: candidate(shortSlope), denominator: candidate(shortBaseline) });
  assert.deepEqual(uneven.validation.groups.map(({ pairedRowCount }) => pairedRowCount), [2, 1]);
  assert.ok(Number.isFinite(uneven.comparison.difference));
  assert.equal(uneven.validation.standardError, undefined);
  assert.match(uneven.uncertaintyReport.components.evaluationSampling.reason, /same outcome periods/);
  t.diagnostic(`Poisson omission Workspace fixture ${JSON.stringify({ domain: scope.domain, framework: scope.framework,
    title: alternate.title, version: alternate.version, releaseId: alternate.id, countEvidenceId: interceptOmission.replay.trace.holdout.countEvidenceId,
    rowKey: interceptOmission.replay.trace.holdout.rowKey })}`);
});
