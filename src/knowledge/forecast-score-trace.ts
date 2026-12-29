import "server-only";

import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import type { DatasetEvidence } from "./dataset-evidence-types";
import type { compareForecastScores, readForecastScoreInputs } from "./forecast-score-comparison";
import { readInterventionEvaluation } from "./intervention-outcome-evaluation";
import { readInterventionForecast } from "./intervention-forecast-protocol";
import { releasePin, type ScientificRelease } from "./release-types";
import type { replayStructuralForecast } from "./structural-forecast";
import { readStructuralInterventionEvaluation } from "./structural-intervention-evaluation";
import { KnowledgeWriteError, slug } from "./write-input";

type Reader = Pick<PoolClient, "query">;
type Inputs = ReturnType<typeof readForecastScoreInputs>;
type Prediction = ReturnType<typeof replayStructuralForecast>;

async function readArchive(client: Reader, input: Record<string, unknown>, query: URLSearchParams,
  { scores, baselineScore }: ReturnType<typeof compareForecastScores>,
) {
  function matches(recorded: Inputs | undefined) {
    if (!recorded) return false;
    const archived = JSON.parse(JSON.stringify(recorded)) as Record<string, unknown>;
    return Object.entries(archived).every(([key, value]) => isDeepStrictEqual(value, input[key]));
  }

  if (query.has("retrospective")) {
    const record = await readStructuralInterventionEvaluation(client, slug(Object.fromEntries(query), "retrospective"));
    if (!matches(record.snapshot.comparisonInputs)) {
      throw new KnowledgeWriteError(422, "The score inputs differ from the archived retrospective evaluation.");
    }
    const { scenario, limitations, design, forecasts, anchorEvidence } = record.snapshot;
    if (!isDeepStrictEqual(scores, forecasts.map(({ release, observedMinusForecast }) =>
      ({ releaseId: release.id, observedMinusForecast })))) {
      throw new KnowledgeWriteError(422, "The replayed scores differ from the archived retrospective results.");
    }
    return { scenario, limitations, design, forecasts, anchorEvidence,
      href: `/api/knowledge/structural-intervention-evaluations?${new URLSearchParams({ slug: record.slug })}` };
  }
  if (query.has("forecast") || query.has("evaluation")) {
    const params = Object.fromEntries(query);
    const forecastSlug = slug(params, "forecast");
    const [evaluation, registration] = await Promise.all([
      readInterventionEvaluation(client, forecastSlug, slug(params, "evaluation")),
      readInterventionForecast(client, forecastSlug),
    ]);
    const entry = evaluation.snapshot.outcomes.find((entry) => entry.status === "scored" && matches(entry.comparisonInputs));
    if (registration.id !== evaluation.forecastId || entry?.status !== "scored") {
      throw new KnowledgeWriteError(422, "The score inputs differ from the archived outcome evaluation.");
    }
    if (!isDeepStrictEqual(scores, entry.scores) || !isDeepStrictEqual(baselineScore, entry.baselineScore)) {
      throw new KnowledgeWriteError(422, "The replayed scores differ from the archived outcome evaluation results.");
    }
    const { scenario, timeHorizon } = registration.protocol;
    return { scenario, timeHorizon, limitations: evaluation.snapshot.limitations,
      href: `/api/knowledge/intervention-forecasts?${new URLSearchParams({ slug: registration.slug })}` };
  }
}

function evidenceTrace({ id, dataset, target, observation, transformation, sourceCells }: DatasetEvidence) {
  return { id, dataset, target, observation, transformation, sourceCellCount: sourceCells?.length ?? 0 };
}

export async function deriveForecastScoreTrace(
  client: Reader, query: URLSearchParams, input: Record<string, unknown>, result: ReturnType<typeof compareForecastScores>,
  outcome: DatasetEvidence, releases: ScientificRelease[], regenerated: Prediction[],
) {
  const { inputs } = result;
  const archive = await readArchive(client, input, query, result);
  return {
    kind: "archived-forecast-score-trace" as const,
    version: 1 as const,
    verification: inputs.version === 2 ? "regenerated-predictions" as const : "recorded-predictions" as const,
    ...(archive && { archive: {
      href: archive.href, scenario: archive.scenario, limitations: archive.limitations, design: archive.design,
      timeHorizon: archive.timeHorizon,
    } }),
    limitations: [
      ...(inputs.version === 1 ? ["This archive predates execution pins. Replay verifies the score from the recorded predictions. The original prediction execution is unavailable."] : []),
      ...(!archive ? ["The evaluation or registration context was not supplied with the score pins."] : []),
    ],
    outcome: evidenceTrace(outcome),
    predictions: inputs.forecasts.map(({ forecastExecution, ...summary }, index) => {
      const release = releases[index];
      const { structuralModel, structuralEvidence, trainingEvidence } = release.snapshot;
      const { id, revision, label, specification } = structuralModel!;
      const replayed = regenerated[index];
      const prediction = replayed ?? archive?.forecasts?.[index];
      const varianceTrace = replayed && "varianceTrace" in replayed ? replayed.varianceTrace : undefined;
      const anchorIds = forecastExecution?.version === 1
        ? (forecastExecution.anchor.evidence as { id: string }[]).map(({ id }) => id)
        : archive?.anchorEvidence?.map(({ id }) => id) ?? [];
      const conditioning = new Map(structuralEvidence?.map((record) => [record.id, record]));
      const benchmarkId = forecastExecution?.version === 2 ? forecastExecution.anchorEvidenceId : undefined;
      const benchmark = trainingEvidence?.find(({ id }) => id === benchmarkId);
      return {
        ...summary, release: { ...releasePin(release), version: release.version },
        model: { id, revision, label, specification },
        variableLabels: Object.fromEntries(release.snapshot.entities.map(({ id, definition }) => [id, definition.label])),
        measurement: prediction?.measurement,
        varianceTrace: varianceTrace ?? (!forecastExecution ? {
          status: "unavailable" as const, reason: "This score predates forecast execution pins. The equation-level variance breakdown is unavailable.",
        } : undefined),
        scenario: prediction && "interventionAssignments" in prediction ? {
          referenceAssignments: prediction.referenceAssignments, interventionAssignments: prediction.interventionAssignments,
          changes: forecastExecution?.version === 1 ? forecastExecution.changes : undefined,
        } : undefined,
        conditioning: anchorIds.flatMap((id) => {
          const evidence = conditioning.get(id);
          return evidence ? [evidenceTrace(evidence)] : [];
        }),
        training: (trainingEvidence ?? []).filter(({ id }) => id !== benchmarkId).map(evidenceTrace),
        benchmark: benchmark && evidenceTrace(benchmark),
        limitations: [
          ...(!prediction?.measurement ? ["The selected measurement binding was not recorded in the supplied score archive."] : []),
          ...(anchorIds.some((id) => !conditioning.has(id)) ? ["Some archived conditioning observations are unavailable in the release."] : []),
          ...(!trainingEvidence && inputs.version === 1 ? ["Separate fit or training evidence was not recorded in this release."] : []),
        ],
      };
    }),
  };
}
