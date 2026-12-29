import "server-only";

import type { PoolClient } from "pg";
import { aduScenarioDefaults, projectAduScenario, type AduScenario } from "./adu-scenario-projection";
import type { DatasetEvidence } from "./dataset-evidence-types";
import { projectInterventionObservation } from "./intervention-forecast";
import type { ScientificRelease } from "./release-types";
import { getRelease } from "./releases";
import type { StructuralInterventionEvaluation } from "./structural-intervention-evaluation";

function findProxy(release: ScientificRelease, evidence: DatasetEvidence) {
  const measurement = release.snapshot.gaussianMeasurements?.find(({ target, observationTarget, contextRowKey, unit }) => {
    const observed = observationTarget ?? target;
    return observed.entityId === evidence.target.entityId && observed.definitionId === evidence.target.definitionId &&
      observed.revision === evidence.target.revision && unit === evidence.observation.unit &&
      (contextRowKey === undefined || contextRowKey === evidence.observation.rowKey);
  });
  const loading = measurement?.loading ?? 1;
  if (!measurement || !Number.isFinite(loading) || loading === 0) {
    throw new Error("The pinned release is missing a scenario proxy calibration.");
  }
  return { entityId: measurement.target.entityId, unitChange: 1 / loading };
}

export async function prepareMassachusettsAduScenario(
  reader: Pick<PoolClient, "query">, { snapshot }: StructuralInterventionEvaluation,
): Promise<AduScenario> {
  const stockEvidence = snapshot.anchorEvidence.find(({ observation }) => observation.transformationSlug === "recent-housing-stock-share");
  const financingEvidence = snapshot.anchorEvidence.find(({ observation }) => observation.transformationSlug === "annual-30-year-rate");
  const recent = stockEvidence?.sourceCells.find(({ columnKey }) => columnKey === "B25034_E002")?.value;
  const total = stockEvidence?.sourceCells.find(({ columnKey }) => columnKey === "B25034_E001")?.value;
  if (!stockEvidence || !financingEvidence || typeof recent !== "number" || typeof total !== "number" ||
      !Number.isSafeInteger(recent) || !Number.isSafeInteger(total) || recent < 0 || total <= 0 || recent > total) {
    throw new Error("The pinned anchor is missing valid housing-stock counts or the financing proxy.");
  }
  const models = await Promise.all(snapshot.forecasts.map(async (pinned) => {
    const release = await getRelease(reader, pinned.release.id);
    if (release.snapshotSha256 !== pinned.release.snapshotSha256) {
      throw new Error("The scenario model does not match the pinned forecast release.");
    }
    const stock = findProxy(release, stockEvidence);
    const financing = findProxy(release, financingEvidence);
    const assignments = pinned.referenceAssignments;
    if (assignments.length !== 2 || stock.entityId === financing.entityId ||
        ![stock.entityId, financing.entityId].every((entityId) => assignments.some((assignment) => assignment.entityId === entityId))) {
      throw new Error("The forecast must pin separate supply and financing assignments.");
    }
    const reference = projectInterventionObservation(release, assignments, pinned.measurement);
    function responseTo({ entityId, unitChange }: ReturnType<typeof findProxy>) {
      const shifted = assignments.map((entry) => entry.entityId === entityId ? { ...entry, value: entry.value + unitChange } : entry);
      return projectInterventionObservation(release, shifted, pinned.measurement).observationMean - reference.observationMean;
    }
    // With the same two equations fixed, the mean is affine and the predictive variance is constant.
    return {
      releaseId: release.id, label: pinned.model.label.replace(/ ACS example$/u, ""),
      referenceMean: reference.observationMean, pinnedMean: pinned.forecastMean,
      recentStockResponse: responseTo(stock), financingResponse: responseTo(financing),
      predictionRadius: reference.radius,
    };
  }));
  const scenario = { models, stock: { recent, total }, observed: snapshot.outcome.observation.value };
  const { uptake, financingShift } = aduScenarioDefaults;
  if (projectAduScenario(scenario, uptake, financingShift).some(({ mean, lower, upper }, index) => {
    const pinned = snapshot.forecasts[index];
    return !(Math.abs(mean - pinned.forecastMean) < 1e-9 && Math.abs(lower - pinned.predictiveInterval95.lower) < 1e-9 &&
      Math.abs(upper - pinned.predictiveInterval95.upper) < 1e-9);
  })) {
    throw new Error("The default scenario does not reproduce the pinned forecast.");
  }
  return scenario;
}
