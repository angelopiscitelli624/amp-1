import type { DatasetEvidence } from "./dataset-evidence-types";

export function comparisonMetric(target: string, method: string) {
  return { target, method: { id: method, version: 1 as const } };
}

export function comparisonMetricContext<Scope, Validation, Metrics extends Record<string, ReturnType<typeof comparisonMetric>>>(
  scope: Scope, validation: Validation, metrics: Metrics,
) {
  return { version: 1 as const, scope, validation, metrics };
}

// Version 1 inputs without this additive field remain readable and replayable.
export function recordMetricContext<Inputs, Context>(inputs: Inputs, metricContext: Context): Inputs & { metricContext?: Context } {
  return { ...inputs, metricContext };
}

export function datasetMetricScope({ id, kind, domainId, target, dataset, observation }: DatasetEvidence) {
  return {
    id, kind, domainId, target,
    dataset: { id: dataset.id, version: dataset.version, sourceSha256: dataset.sourceSha256, collectionPeriod: dataset.collectionPeriod },
    rowKey: observation.rowKey, unit: observation.unit, coverage: observation.coverage ?? null,
    collectionPeriod: observation.collectionPeriod ?? null,
    transformation: { slug: observation.transformationSlug, version: observation.transformationVersion },
  };
}
