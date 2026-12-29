import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { assertReferenceNumbers } from "./assert-reference-numbers.mjs";

export const interventionReference = JSON.parse(await readFile(new URL("./intervention-execution-reference.json", import.meta.url), "utf8"));

export function assertInterventionReference(run, family, expected, covarianceIndices) {
  const reference = interventionReference[family];
  const ids = run.baseline.entityIds;
  const indices = covarianceIndices ?? ids.map((_, index) => index);
  const projectCovariance = (covariance) => indices.map((i) => indices.map((j) => covariance[i][j]));
  assert.deepEqual(Object.keys(run), reference.fields);
  assert.deepEqual(run.method, interventionReference.method);
  assert.deepEqual(run.intervened.entityIds, ids);
  assert.deepEqual(run.model.source, { releaseId: run.release.id, snapshotPointer: "/structuralModel" });
  assertReferenceNumbers(run.baseline.mean, reference.baseline);
  assertReferenceNumbers(projectCovariance(run.baseline.covariance), reference.baselineCovariance);
  assertReferenceNumbers(run.meanChanges, expected.meanChanges);
  assertReferenceNumbers(run.intervened.mean, reference.baseline.map((mean, index) => mean + expected.meanChanges[index]));
  assertReferenceNumbers(projectCovariance(run.intervened.covariance), expected.intervenedCovariance);
  if (expected.aggregateEffects) {
    assert.deepEqual(run.aggregateEffects.map(({ source }) => source.snapshotPointer),
      expected.aggregateEffects.map(([pointer]) => pointer));
    assertReferenceNumbers(run.aggregateEffects.map(({ meanChange, contributions }) => [
      meanChange, ...contributions.flatMap(({ weight, subgroupMeanChange, weightedMeanChange }) =>
        [weight, subgroupMeanChange, weightedMeanChange]),
    ]), expected.aggregateEffects.map(([, ...values]) => values));
  }
  if (expected.laggedEffects) {
    assert.deepEqual(run.laggedEffects.map(({ source, sourceVariableId, targetVariableId }) =>
      [source.snapshotPointer, ids.indexOf(sourceVariableId), ids.indexOf(targetVariableId)]),
    expected.laggedEffects.map(([pointer, source, target]) => [pointer, source, target]));
    assertReferenceNumbers(run.laggedEffects.map(({ coefficient, sourceMeanChange, contribution }) =>
      [coefficient, sourceMeanChange, contribution]), expected.laggedEffects.map(([, , , ...values]) => values));
  }
}
