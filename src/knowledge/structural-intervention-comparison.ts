import "server-only";

import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { compareRentBurden, rentBurdenNumerator, rentBurdenSamplingError } from "./comparative-rent-burden";
import { archivedComparisonKind, orderedArchivedModels, recordArchivedComparisonInputs } from "./comparison-inputs";
import { comparisonMetric, comparisonMetricContext, datasetMetricScope } from "./comparison-metrics";
import { comparisonUncertainty, comparisonUncertaintyInput, hasRecordedUncertainty } from "./comparison-uncertainty";
import { getDatasetEvidence } from "./dataset-evidence";
import type { DatasetEvidence } from "./dataset-evidence-types";
import { getDatasetVersion } from "./datasets";
import type { Provenance as RecordedProvenance } from "./graph-types";
import { releasePin } from "./release-types";
import { readStructuralInterventionEvaluation, type StructuralInterventionEvaluation } from "./structural-intervention-evaluation";
import { syntheticRentBurden } from "./synthetic-rent-burden";
import type { Provenance } from "./write-handler";
import { KnowledgeWriteError, choice, list, revision, slug, string, uuid } from "./write-input";

type Reader = Pick<PoolClient, "query">;
type Forecast = Pick<StructuralInterventionEvaluation["snapshot"]["forecasts"][number], "release" | "forecastChange">;

const fields = `
  id, slug, evaluation_id as "evaluationId", snapshot,
  jsonb_build_object('author', author, 'source', source, 'rationale', rationale, 'createdAt', created_at) as provenance
`;
const differenceInDifferences = "annual-rent-burden-difference-in-differences-v1";
const syntheticControl = "annual-rent-burden-synthetic-control-v1";
const augmentedControl = "annual-rent-burden-augmented-synthetic-control-v1";
const comparisonMethods = [differenceInDifferences, syntheticControl, augmentedControl] as const;
type ComparisonMethod = typeof comparisonMethods[number];
type PanelEstimate = ReturnType<typeof rentBurdenSamplingError> & { value: number; evidence: DatasetEvidence };
type Panel = { year: number; treated: PanelEstimate; controls: PanelEstimate[] }[];
type Control = { label: string; rowKey: string; policySourceUrl: string };
type Period = { year: number; treatedId: string; controlIds: string[] };

async function readPanel(client: Reader, outcome: DatasetEvidence, periods: Period[], controls: Control[]) {
  const datasetReads = new Map<string, ReturnType<typeof getDatasetVersion>>();
  async function readEstimate(id: string, rowKey: string, year: number) {
    const record = await getDatasetEvidence(client, id);
    const { target, observation, dataset, transformation } = record;
    const years = dataset.collectionPeriod.match(/\b\d{4}\b/g) ?? [];
    if (target.entityId !== outcome.target.entityId || target.definitionId !== outcome.target.definitionId ||
        target.revision !== outcome.target.revision || observation.rowKey !== rowKey || observation.unit !== "percent" ||
        years.length === 0 || years.some((value) => Number(value) !== year) ||
        transformation.kind !== "percent-of-total" || transformation.total !== "B25070_E001" ||
        transformation.exclusions.join() !== "B25070_E011" ||
        [...transformation.numerator].sort().join() !== rentBurdenNumerator.join()) {
      throw new KnowledgeWriteError(422, "Every panel record must use the same annual ACS rent-burden measure and its specified geography.");
    }
    const key = `${dataset.id}/${dataset.version}`;
    const data = datasetReads.get(key) ?? getDatasetVersion(client, dataset.domain, dataset.slug, dataset.version);
    datasetReads.set(key, data);
    const { sourceText } = await data;
    return { value: observation.value, evidence: record, ...rentBurdenSamplingError(observation.value, sourceText, rowKey) };
  }
  return Promise.all(periods.map(async ({ year, treatedId, controlIds }) => {
    const [treated, ...comparators] = await Promise.all([
      readEstimate(treatedId, outcome.observation.rowKey, year),
      ...controlIds.map((id, index) => readEstimate(id, controls[index].rowKey, year)),
    ]);
    return { year, treated, controls: comparators };
  }));
}

function fitMetadata(method: ComparisonMethod, panel: Panel, controls: Control[], evaluation: StructuralInterventionEvaluation) {
  const synthetic = method !== differenceInDifferences;
  const augmented = method === augmentedControl;
  const metricContext = comparisonMetricContext({
    unit: "percentage points", controlRows: controls.map(({ rowKey }) => rowKey),
    trainingYears: panel.slice(0, -1).map(({ year }) => year), evaluationYear: panel.at(-1)!.year,
    forecastBenchmark: {
      evaluationId: evaluation.id,
      releases: evaluation.snapshot.forecasts.map(({ release }) => releasePin(release)),
    },
    annualPanel: panel.map(({ year, treated, controls }) => ({
      year, treated: datasetMetricScope(treated.evidence), controls: controls.map(({ evidence }) => datasetMetricScope(evidence)),
    })),
  }, {
    procedure: augmented ? "pre-policy-fit-with-leave-one-year-out-ridge-tuning-v1" :
      synthetic ? "in-sample-pre-policy-fit-with-placebos-v1" : "pre-policy-linear-gap-trend-fit-v1",
    estimator: method,
    identification: "separate-design-review",
    estimateMinusForecast: "Compare each pinned scenario forecast change with the treatment estimate from the same archived outcome panel using the selected comparison design.",
    withinSamplingInterval: "Check each pinned forecast change against both inclusive bounds of the panel's conditional ACS sampling interval. This is a descriptive benchmark conditional on the comparison design.",
    ...(!synthetic && {
      trendAdjustedEstimate: "Fit a linear trend to the equal-weight treated-minus-control gaps in the pre-policy years. Compare its extrapolation with the observed policy-year gap.",
      predictionBasedInterval95: "Use a Student-t prediction interval with two residual degrees of freedom under independent normal gap residuals with constant variance. Its width combines residual gap variation and uncertainty in the extrapolated trend.",
      singleControlEstimates: "Compare the treated change with each control change from the final pre-policy year to the policy year. Results follow the recorded control row order and describe sensitivity to control choice.",
    }),
    ...(augmented && { tuning: "leave-one-pre-policy-year-out-for-penalty-selection" }),
  }, {
    estimateMinusForecast: comparisonMetric("Signed difference in percentage points between the policy-year panel treatment estimate and each model's archived forecast change.",
      "treatment-estimate-minus-forecast-change"),
    withinSamplingInterval: comparisonMetric("Whether each archived forecast change is inside the panel treatment estimate's conditional 95% ACS sampling interval.",
      "inclusive-conditional-acs-sampling-interval-membership"),
    ...(!synthetic && {
      preTrendSlope: comparisonMetric("Annual slope of the pre-policy treated-minus-control gap, in percentage points per year.",
        "ols-pre-policy-gap-trend-slope"),
      preTrendInterval95: comparisonMetric("Nominal 95% interval for the slope fitted on the pre-policy gaps.", "student-t-pre-policy-slope-interval"),
      trendAdjustedEstimate: comparisonMetric("Observed policy-year treated-minus-control gap minus the gap projected from the pre-policy trend, in percentage points.",
        "observed-gap-minus-extrapolated-ols-trend"),
      predictionBasedInterval95: comparisonMetric("Nominal 95% interval around the trend-adjusted estimate based on the predicted policy-year gap under the pre-policy trend model.",
        "student-t-pre-policy-gap-prediction-interval"),
      singleControlEstimates: comparisonMetric("Difference-in-differences estimate in percentage points for each control geography used individually.",
        "single-control-last-pre-policy-to-policy-difference-in-differences"),
    }),
    ...(synthetic && {
      preRmspe: comparisonMetric("Root mean squared fitted gap across the same pre-policy years used to estimate donor weights.",
        "in-sample-pre-policy-rmspe"),
      postPreRmspeRatio: comparisonMetric("Absolute policy-year gap divided by the pre-policy fit error, when the denominator is usable.",
        "post-gap-over-pre-policy-rmspe"),
      placeboRanks: comparisonMetric("Descriptive rank of the treated gap or gap-to-fit ratio among the available geographic placebos.",
        "descriptive-placebo-rank"),
    }),
    ...(augmented && {
      ridgeCrossValidationRmspe: comparisonMetric("Root mean squared held-out pre-policy gap used to select the ridge penalty.",
        "leave-one-pre-policy-year-out-rmspe"),
    }),
  });
  const uncertaintyReport = comparisonUncertainty("pre-policy-fit", {
    ...(!synthetic && {
      parameter: { status: "quantified", basis: "exact-under-model",
        rationale: "The Student-t slope interval conditions on the pre-policy linear trend and its residual assumptions.",
        quantities: [{ kind: "record-reference", pointer: "/preTrend/interval95", representation: "pre-policy-slope-interval" }] },
    }),
    dataSource: { status: "quantified", basis: "approximate-under-model",
      rationale: "ACS sampling errors are propagated into annual gaps conditional on the selected controls and weights.",
      quantities: [{ kind: "record-reference", pointer: "/series", representation: "annual-gap-sampling-variances" }] },
    evaluationSampling: { status: "unavailable", reason: "The diagnostic procedure does not estimate variability across panels or dependent annual samples." },
  });
  return { metricContext, uncertaintyReport };
}

function analyzeComparison(method: ComparisonMethod, panel: Panel, controls: Control[], forecasts: Forecast[]) {
  const analysis = method === differenceInDifferences ? compareRentBurden(panel) :
    syntheticRentBurden(panel, controls.map(({ rowKey }) => rowKey), method === augmentedControl);
  return {
    analysis,
    forecasts: forecasts.map(({ release, forecastChange }) => ({
      release, forecastChange, estimateMinusForecast: analysis.estimate - forecastChange,
      withinSamplingInterval: forecastChange >= analysis.samplingInterval95.lower && forecastChange <= analysis.samplingInterval95.upper,
    })),
  };
}

type FitMetadata = ReturnType<typeof fitMetadata>;
type ArchivedComparison = {
  id: string;
  slug: string;
  evaluationId: string;
  provenance: RecordedProvenance;
  snapshot: ReturnType<typeof analyzeComparison>["analysis"] & Partial<FitMetadata> & {
    caseSlug: string;
    controls: Control[];
    method: ComparisonMethod;
    controlRationale: string;
    estimationAssumptions: string;
    panel: Panel;
    forecasts: ReturnType<typeof analyzeComparison>["forecasts"];
  };
};

function diagnosticInputs(snapshot: ArchivedComparison["snapshot"]): typeof comparisonUncertaintyInput & {
  metricContext?: FitMetadata["metricContext"];
} {
  return snapshot.metricContext ? { ...comparisonUncertaintyInput, metricContext: snapshot.metricContext } : {};
}

function withComparisonInputs(record: ArchivedComparison) {
  const { snapshot } = record;
  const comparisonInputs = { ...recordArchivedComparisonInputs(archivedComparisonKind.structuralIntervention, record.id,
    snapshot.method, snapshot.forecasts.map(({ release }) => release)), ...diagnosticInputs(snapshot) };
  return { ...record, snapshot: { ...snapshot, comparisonInputs } };
}

async function getStructuralInterventionComparison(client: Reader, key: "slug" | "id", value: string) {
  const { rows: [record] } = await client.query<ArchivedComparison>(
    `select ${fields} from scientific_knowledge.structural_intervention_comparisons where ${key} = $1`, [value],
  );
  if (!record) throw new KnowledgeWriteError(404, "Structural intervention comparison was not found.");
  return record;
}

export async function readStructuralInterventionComparison(client: Reader, comparisonSlug: string) {
  return withComparisonInputs(await getStructuralInterventionComparison(client, "slug", comparisonSlug));
}

export async function refitArchivedInterventionComparison(client: Reader, comparison: ArchivedComparison, outcome: DatasetEvidence) {
  const { snapshot } = comparison;
  const method = choice(snapshot, "method", comparisonMethods);
  const periods = snapshot.panel.map(({ year, treated, controls }) => ({
    year, treatedId: treated.evidence.id, controlIds: controls.map(({ evidence }) => evidence.id),
  }));
  const panel = await readPanel(client, outcome, periods, snapshot.controls);
  if (!isDeepStrictEqual(JSON.parse(JSON.stringify(panel)), snapshot.panel)) {
    throw new KnowledgeWriteError(422, "The reconstructed panel does not match the archived evidence or survey sampling errors.");
  }
  const { analysis } = analyzeComparison(method, panel, snapshot.controls, snapshot.forecasts);
  return { panel, analysis };
}

export async function replayStructuralInterventionComparison(client: Reader, input: Record<string, unknown>) {
  const { id, snapshot } = await getStructuralInterventionComparison(client, "id", uuid(input, "artifactId"));
  const method = choice(snapshot, "method", comparisonMethods);
  const models = orderedArchivedModels(input, method, snapshot.forecasts);
  const baseInputs = recordArchivedComparisonInputs(archivedComparisonKind.structuralIntervention, id, method,
    models.map(({ release }) => release));
  const report = hasRecordedUncertainty(input) || input.metricContext !== undefined;
  const diagnostics = diagnosticInputs(snapshot);
  if (report && (!diagnostics.metricContext || input.uncertaintyVersion !== diagnostics.uncertaintyVersion ||
      !isDeepStrictEqual(input.metricContext, diagnostics.metricContext))) {
    throw new KnowledgeWriteError(422, "The fit diagnostic metadata must match the archived comparison.");
  }
  const result = analyzeComparison(method, snapshot.panel, snapshot.controls, models);
  return { inputs: report ? { ...baseInputs, ...diagnostics } : baseInputs,
    analysis: { ...result.analysis, ...(report && { metricContext: snapshot.metricContext, uncertaintyReport: snapshot.uncertaintyReport }) },
    forecasts: result.forecasts };
}

export async function writeStructuralInterventionComparison(
  client: PoolClient, input: Record<string, unknown>, provenance: Provenance,
) {
  const comparisonSlug = slug(input);
  const caseSlug = slug(input, "caseSlug");
  const method = input.method === undefined ? differenceInDifferences :
    choice(input, "method", comparisonMethods);
  const synthetic = method !== differenceInDifferences;
  const evaluation = await readStructuralInterventionEvaluation(client, caseSlug);
  const { outcome, anchorEvidence, policy, forecasts } = evaluation.snapshot;
  const treatedRow = outcome.observation.rowKey;
  const policyYear = Number(policy.effectiveDate.slice(0, 4));
  const controls = list(input, "controls", (entry) => {
    const label = string(entry, "label", 250);
    const rowKey = string(entry, "rowKey", 250);
    const policySourceUrl = string(entry, "policySourceUrl", 2_000);
    if (!URL.canParse(policySourceUrl) || !["http:", "https:"].includes(new URL(policySourceUrl).protocol)) {
      throw new KnowledgeWriteError(400, "Provide an HTTP or HTTPS policy source for each comparison geography.");
    }
    return { label, rowKey, policySourceUrl };
  });
  if (controls.length < (synthetic ? 2 : 1) || controls.length > (synthetic ? 16 : 10) ||
      controls.some(({ rowKey }) => rowKey === treatedRow) ||
      new Set(controls.map(({ rowKey }) => rowKey)).size !== controls.length) {
    throw new KnowledgeWriteError(400, "Choose distinct comparison geographies outside the treated geography.");
  }
  const periods = list(input, "periods", (entry) => ({
    year: revision(entry, "year"), treatedId: uuid(entry, "treatedId"),
    controlIds: list(entry, "controlEvidence", (pin) => uuid(pin, "id")),
  })).sort((a, b) => a.year - b.year);
  if (synthetic) {
    if (periods.length < 5 || periods.length > 10 || periods.at(-1)?.year !== policyYear ||
        periods.at(-2)?.year !== policyYear - 1 || periods.some(({ year, controlIds }, i) =>
          (i > 0 && year === periods[i - 1].year) || controlIds.length !== controls.length)) {
      throw new KnowledgeWriteError(400, "Supply four to nine distinct pre-policy periods and the policy year, including the immediately preceding year, with evidence for all selected geographies.");
    }
  } else if (periods.length !== 5 || periods.some(({ year, controlIds }, i) =>
    year !== policyYear - 4 + i || controlIds.length !== controls.length)) {
    throw new KnowledgeWriteError(400, "Supply four annual pre-policy periods and the policy year for all selected geographies.");
  }
  const previous = anchorEvidence.find(({ target, observation }) =>
    target.definitionId === outcome.target.definitionId && target.revision === outcome.target.revision && observation.rowKey === treatedRow);
  if (periods.at(-2)?.treatedId !== previous?.id || periods.at(-1)?.treatedId !== outcome.id) {
    throw new KnowledgeWriteError(422, "Use the evaluation's pinned pre-policy and outcome records in the last two periods.");
  }

  const panel = await readPanel(client, outcome, periods, controls);
  const result = analyzeComparison(method, panel, controls, forecasts);
  const snapshot = {
    caseSlug, controls, method,
    controlRationale: string(input, "controlRationale"), estimationAssumptions: string(input, "estimationAssumptions"),
    panel, ...result.analysis, ...fitMetadata(method, panel, controls, evaluation), forecasts: result.forecasts,
  };
  const { rows: [record] } = await client.query<ArchivedComparison>(
    `insert into scientific_knowledge.structural_intervention_comparisons (slug, evaluation_id, snapshot, author, source, rationale)
     values ($1, $2, $3, $4, $5, $6) returning ${fields}`,
    [comparisonSlug, evaluation.id, JSON.stringify(snapshot), provenance.author, provenance.source, provenance.rationale],
  );
  return withComparisonInputs(record);
}
