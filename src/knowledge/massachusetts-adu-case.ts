import "server-only";

import { connection } from "next/server";
import { knowledgeReader } from "./graph";
import { prepareMassachusettsAduScenario } from "./massachusetts-adu-scenario";
import { listMeasurementValidations } from "./measurement-validations";
import { readStructuralInterventionComparison } from "./structural-intervention-comparison";
import { readStructuralInterventionEvaluation } from "./structural-intervention-evaluation";
import type { syntheticRentBurden } from "./synthetic-rent-burden";
import { KnowledgeWriteError } from "./write-input";

export const evaluationSlug = "massachusetts-adu-2025-replay";
const comparisons = [
  { key: "augmented", label: "Augmented", slug: "massachusetts-adu-2025-augmented-synthetic-control" },
  { key: "without-new-jersey", label: "Without New Jersey", slug: "massachusetts-adu-2025-augmented-synthetic-control-without-new-jersey" },
  { key: "standard", label: "Standard synthetic control", slug: "massachusetts-adu-2025-synthetic-control" },
] as const;

type ComparisonSnapshot = ReturnType<typeof syntheticRentBurden> & {
  caseSlug: string;
  method: string;
  controls: { label: string; rowKey: string; policySourceUrl: string }[];
  forecasts: { release: { id: string; snapshotSha256: string }; forecastChange: number; estimateMinusForecast: number }[];
  panel: Awaited<ReturnType<typeof readStructuralInterventionComparison>>["snapshot"]["panel"];
  metricContext?: Awaited<ReturnType<typeof readStructuralInterventionComparison>>["snapshot"]["metricContext"];
  uncertaintyReport?: Awaited<ReturnType<typeof readStructuralInterventionComparison>>["snapshot"]["uncertaintyReport"];
  estimationAssumptions: string;
  controlRationale: string;
};

export type AduComparison = typeof comparisons[number] & { id: string; snapshot: ComparisonSnapshot };

async function ifPublished<T>(read: Promise<T>) {
  try {
    return await read;
  } catch (error) {
    if (error instanceof KnowledgeWriteError && error.status === 404) return null;
    throw error;
  }
}

export async function readMassachusettsAduCase() {
  await connection();
  const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
  if (!databaseUrl) return { status: "unavailable" } as const;
  try {
    const reader = knowledgeReader(databaseUrl);
    const evaluation = await ifPublished(readStructuralInterventionEvaluation(reader, evaluationSlug));
    if (!evaluation) return { status: "unpublished" } as const;
    const stock = evaluation.snapshot.anchorEvidence.find(({ observation }) => observation.transformationSlug === "recent-housing-stock-share");
    const measurementValidations = stock ? listMeasurementValidations(reader,
      evaluation.snapshot.forecasts.map(({ release }) => release.id), "massachusetts-2025-net-additional-occupied-adus")
      .then((records) => records.filter(({ snapshot: { measurement } }) =>
        (measurement.observationTarget ?? measurement.target).entityId === stock.target.entityId))
      .catch((error: unknown) => {
        console.error("Massachusetts ADU measurement validation read failed.", error instanceof Error ? error.message : error);
        return [];
      }) : [];
    const scenario = prepareMassachusettsAduScenario(reader, evaluation).catch((error: unknown) => {
      console.error("Massachusetts ADU scenario setup failed.", error instanceof Error ? error.message : error);
      return null;
    });
    const results = await Promise.all(comparisons.map(async (entry): Promise<AduComparison | null> => {
      const record = await ifPublished(readStructuralInterventionComparison(reader, entry.slug));
      if (!record) return null;
      const { snapshot } = record;
      const method = entry.key === "standard" ? "annual-rent-burden-synthetic-control-v1" :
        "annual-rent-burden-augmented-synthetic-control-v1";
      if (!("weights" in snapshot) || record.evaluationId !== evaluation.id || snapshot.caseSlug !== evaluation.slug || snapshot.method !== method ||
          snapshot.forecasts.length !== evaluation.snapshot.forecasts.length ||
          !evaluation.snapshot.forecasts.every(({ release, forecastChange }) => snapshot.forecasts.some((forecast) =>
            release.id === forecast.release.id && release.snapshotSha256 === forecast.release.snapshotSha256 &&
            forecast.forecastChange === forecastChange))) {
        throw new Error("The comparison does not match the case's pinned evaluation.");
      }
      return { ...entry, id: record.id, snapshot };
    }));
    return { status: "ready", evaluation, scenario: await scenario, measurementValidations: await measurementValidations,
      comparisons: results.filter((result) => result !== null) } as const;
  } catch (error) {
    console.error("Massachusetts ADU case read failed.", error instanceof Error ? error.message : error);
    return { status: "unavailable" } as const;
  }
}
