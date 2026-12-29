import "server-only";

import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { replayInterventionComparison } from "./binary-intervention-study";
import { compareCompiledBinaryReleases, compileBinaryRelease } from "./binary-model-comparison";
import { causalAssessmentReplayKind, replayCausalEvaluation } from "./causal-intervention-evaluation";
import { replayCausalPanelEvaluation } from "./causal-panel-assessment";
import { archivedComparisonKind, comparisonScoring, readReleasePin, replayMetricContext } from "./comparison-inputs";
import { hasRecordedUncertainty } from "./comparison-uncertainty";
import { compositionComparisonKind, replayCompositionComparison } from "./composition-comparison";
import { getDatasetEvidence } from "./dataset-evidence";
import { rollingQueryScope } from "./daily-count-window";
import { verifiedRollingEvidence } from "./datasets";
import { compareForecastScores, forecastScoring, readForecastScoreInputs, recordForecastScoreInputs } from "./forecast-score-comparison";
import { deriveForecastScoreTrace } from "./forecast-score-trace";
import { compareHeldOut, heldOutComparisonKind } from "./held-out-comparison";
import { getPinnedMeasurementEvidence } from "./measurement-records";
import { affineCalibrationReplayKind, replayMappingCalibration } from "./mapping-calibration";
import { compareMixedReleases } from "./mixed-comparison";
import { housingComparisonReplayKind, replayHousingModelComparison } from "./model-comparison";
import { equalModelPriorRationale, orientModelPrior, parseModelPrior } from "./model-prior";
import { getPinnedRelease } from "./releases";
import { holdoutFindingReplayKind, policyFindingReplayKind, replayHoldoutFinding, replayPolicyFinding } from "./research-findings";
import { holdoutReviewReplayKind, researchReviewReplayKind, replayResearchReview } from "./research-revisions";
import { replayStructuralForecast } from "./structural-forecast";
import { compareStructuralReleases, selectedStructuralEvidenceIds } from "./structural-inference";
import { replayStructuralInterventionComparison } from "./structural-intervention-comparison";
import { KnowledgeWriteError, choice, object, uuid } from "./write-input";

type Reader = Pick<PoolClient, "query">;

function replayModelSupport<Result extends {
  inputs: { metricContext?: unknown; uncertaintyVersion?: number }; uncertaintyReport?: unknown;
}>(recorded: Record<string, unknown>, result: Result) {
  const comparison = { ...result, inputs: { ...replayMetricContext(recorded, result.inputs) } };
  if (!hasRecordedUncertainty(recorded)) {
    delete comparison.inputs.uncertaintyVersion;
    delete comparison.uncertaintyReport;
  }
  return comparison;
}

async function replayForecastScores(client: Reader, input: Record<string, unknown>, trace?: URLSearchParams) {
  const inputs = readForecastScoreInputs(input);
  const [outcome, ...releases] = await Promise.all([
    getDatasetEvidence(client, inputs.outcome.id),
    ...inputs.forecasts.map(({ release }) => getPinnedRelease(client, release)),
  ]);
  const { dataset, observation, domainId } = outcome;
  const pinned = inputs.outcome.dataset;
  if (dataset.id !== pinned.id || dataset.version !== pinned.version || dataset.sourceSha256 !== pinned.sourceSha256 ||
      observation.value !== inputs.outcome.value) {
    throw new KnowledgeWriteError(422, "The pinned dataset and observation do not match the recorded outcome.");
  }
  if (releases.some((release) => release.domainId !== domainId || !release.snapshot.structuralModel)) {
    throw new KnowledgeWriteError(422, "Use structural forecast releases in the outcome's domain.");
  }
  const continuation = inputs.forecasts[0].forecastExecution;
  if (continuation?.version === 2) {
    const anchor = await getDatasetEvidence(client, continuation.anchorEvidenceId);
    const [basis, observed] = await Promise.all([verifiedRollingEvidence(client, anchor), verifiedRollingEvidence(client, outcome)]);
    if (basis.window.series !== observed.window.series || basis.window.kind !== observed.window.kind ||
        basis.window.timeZone !== observed.window.timeZone || basis.window.period.end >= observed.window.period.start ||
        (observed.window.kind === "observed" && rollingQueryScope(basis.window) !== rollingQueryScope(observed.window)) ||
        anchor.dataset.sourceUrl !== outcome.dataset.sourceUrl ||
        anchor.transformation.slug !== outcome.transformation.slug || anchor.transformation.version !== outcome.transformation.version) {
      throw new KnowledgeWriteError(422, "The forecast and outcome extracts must match the same bounded count series.");
    }
  }
  const regenerated = inputs.version === 1 ? [] : inputs.forecasts.map((recorded, index) => {
    const release = releases[index];
    if (inputs.scoring === forecastScoring.retrospective && release.snapshot.structuralEvidence?.some(({ id }) => id === outcome.id)) {
      throw new KnowledgeWriteError(422, "Use a separate outcome record for retrospective forecast replay.");
    }
    const forecast = replayStructuralForecast(release, outcome, recorded.forecastExecution!, trace !== undefined);
    const { forecastMean, predictiveInterval95, varianceComponents } = forecast;
    const summary = JSON.parse(JSON.stringify({ forecastMean, predictiveInterval95, varianceComponents }));
    if (!isDeepStrictEqual(summary, {
      forecastMean: recorded.forecastMean, predictiveInterval95: recorded.predictiveInterval95,
      varianceComponents: recorded.varianceComponents,
    })) {
      throw new KnowledgeWriteError(422, "The regenerated prediction does not match the recorded forecast summary.");
    }
    return forecast;
  });
  const current = recordForecastScoreInputs(inputs.scoring, inputs.version === 1 ? inputs.forecasts : regenerated,
    outcome, inputs.uncertaintyVersion !== undefined);
  if (!isDeepStrictEqual(current.baseline, input.baseline)) {
    throw new KnowledgeWriteError(422, "The pinned predictive benchmark does not match the recorded baseline.");
  }
  const recordedForecasts = input.forecasts;
  if (current.uncertaintyVersion !== undefined && Array.isArray(recordedForecasts) &&
      current.forecasts.some((forecast, index) => !isDeepStrictEqual(forecast.uncertaintyReport, object(recordedForecasts[index]).uncertaintyReport))) {
    throw new KnowledgeWriteError(422, "The forecast uncertainty report does not match the recorded summary.");
  }
  const result = compareForecastScores(replayMetricContext(input, current));
  if (!trace) return result;
  return { ...result, trace: await deriveForecastScoreTrace(client, trace, input, result, outcome, releases, regenerated) };
}

function readPrior(value: unknown, numeratorId: string, denominatorId: string) {
  const input = object(value);
  const kind = choice(input, "kind", ["equal-default", "specified"]);
  if (kind === "equal-default") {
    if (input.probability !== 0.5 || input.rationale !== equalModelPriorRationale) {
      throw new KnowledgeWriteError(400, "The equal-default prior must match the recorded default.");
    }
    return undefined;
  }
  const releaseId = uuid(input, "releaseId");
  if (releaseId !== numeratorId && releaseId !== denominatorId) {
    throw new KnowledgeWriteError(400, "The prior must name one of the two pinned releases.");
  }
  const parsed = parseModelPrior(input.probability, input.rationale);
  if (!parsed) throw new KnowledgeWriteError(400, "Supply the prior probability and rationale.");
  return orientModelPrior({ releaseId, probability: parsed.numerator, rationale: parsed.rationale }, numeratorId);
}

async function readComparisonCandidates(client: Reader, input: Record<string, unknown>) {
  const releases = object(input.releases);
  const numeratorPin = readReleasePin(object(releases.numerator));
  const denominatorPin = readReleasePin(object(releases.denominator));
  if (numeratorPin.id === denominatorPin.id) throw new KnowledgeWriteError(400, "Specify two distinct release IDs.");
  const modelPrior = readPrior(input.modelPrior, numeratorPin.id, denominatorPin.id);
  if (!Array.isArray(input.evidenceIds) || input.evidenceIds.length < 1 || input.evidenceIds.length > 64) {
    throw new KnowledgeWriteError(400, "Supply 1 to 64 pinned evidence IDs.");
  }
  const query = new URLSearchParams();
  for (const id of input.evidenceIds) query.append("evidenceId", uuid({ id }, "id"));

  const [numerator, denominator] = await Promise.all([getPinnedRelease(client, numeratorPin), getPinnedRelease(client, denominatorPin)]);
  return { numerator, denominator, query, modelPrior };
}

export async function replayMixedComposedComparison(client: Reader, input: Record<string, unknown>) {
  if (input.version !== 1 || input.scoring !== comparisonScoring.mixed) {
    throw new KnowledgeWriteError(400, "Use the recorded version 1 mixed comparison inputs.");
  }
  const { numerator, denominator, query, modelPrior } = await readComparisonCandidates(client, input);
  if (!numerator.snapshot.composition || !denominator.snapshot.composition) {
    throw new KnowledgeWriteError(422, "Use two published composed releases.");
  }
  return replayModelSupport(input, await compareMixedReleases(client, numerator, denominator, selectedStructuralEvidenceIds(query), modelPrior));
}

export async function replayComparison(client: Reader, value: unknown, trace?: URLSearchParams) {
  const input = object(value);
  if (trace && input.kind !== "forecast-score-comparison") {
    throw new KnowledgeWriteError(400, "The score trace requires archived forecast comparison inputs.");
  }
  if (input.kind === heldOutComparisonKind) return compareHeldOut(client, input, true);
  if (input.kind === compositionComparisonKind) return replayCompositionComparison(client, input);
  if (input.kind === "forecast-score-comparison") return replayForecastScores(client, input, trace);
  if (input.kind === causalAssessmentReplayKind && input.version === 2) return replayCausalPanelEvaluation(client, input);
  if (input.version !== 1) throw new KnowledgeWriteError(400, "Comparison replay requires version 1 inputs.");
  if (input.kind === policyFindingReplayKind) return replayPolicyFinding(client, input, replayComparison);
  if (input.kind === holdoutFindingReplayKind) return replayHoldoutFinding(client, input);
  if (input.kind === researchReviewReplayKind || input.kind === holdoutReviewReplayKind) return replayResearchReview(client, input, replayComparison);
  if (input.kind === housingComparisonReplayKind) return replayHousingModelComparison(client, input);
  if (input.kind === affineCalibrationReplayKind) return replayMappingCalibration(client, input);
  if (input.kind === causalAssessmentReplayKind) return replayCausalEvaluation(client, input);
  if (input.kind === archivedComparisonKind.binaryIntervention) return replayInterventionComparison(client, input);
  if (input.kind === archivedComparisonKind.structuralIntervention) return replayStructuralInterventionComparison(client, input);
  const scoring = choice(input, "scoring", Object.values(comparisonScoring));
  const { numerator, denominator, query, modelPrior } = await readComparisonCandidates(client, input);

  if (scoring === comparisonScoring.mixed) {
    return replayModelSupport(input, await compareMixedReleases(client, numerator, denominator, selectedStructuralEvidenceIds(query), modelPrior));
  }
  if (scoring === comparisonScoring.gaussian) {
    return replayModelSupport(input, compareStructuralReleases(numerator, denominator, selectedStructuralEvidenceIds(query), modelPrior));
  }
  const evidence = await getPinnedMeasurementEvidence(client, query, 1);
  return replayModelSupport(input, compareCompiledBinaryReleases(compileBinaryRelease(numerator), compileBinaryRelease(denominator),
    evidence, { modelPrior }).comparison);
}
