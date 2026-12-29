import "server-only";

import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { readReleasePin, replayMetricContext } from "./comparison-inputs";
import { comparisonMetric, comparisonMetricContext, recordMetricContext } from "./comparison-metrics";
import { comparisonUncertainty, comparisonUncertaintyInput, hasRecordedUncertainty } from "./comparison-uncertainty";
import { getHousingEvidence } from "./evidence";
import type { ObservationEvidence } from "./evidence-types";
import { inferHousingToy } from "./inference";
import { housingToyFixtures, housingToyKind, type BayesianModelComparison, type ToyInference, type ToyInferenceComparison } from "./inference-types";
import { recordModelPrior } from "./model-prior";
import { releasePin } from "./release-types";
import { getPinnedRelease, getRelease, listReleases } from "./releases";
import type { ModelSensitivity } from "./sensitivity-types";
import { checkFields, KnowledgeWriteError, list, object, uuid } from "./write-input";

type Reader = Pick<PoolClient, "query">;
export const housingComparisonReplayKind = "housing-toy-model-comparison";
const housingComparisonScoring = "housing-toy-exact-joint-evidence-v1";
const housingEvidenceMetrics = {
  evidenceProbability: comparisonMetric("Joint probability mass of the selected simulated observations under each fixture release.", housingComparisonScoring),
  logEvidenceProbability: comparisonMetric("Joint probability mass of the selected simulated observations on the natural-log scale.", "log-exact-joint-evidence"),
  bayesFactorSupplyOverDemand: comparisonMetric("Ratio of the supply model's joint evidence mass to the demand model's.", "supply-over-demand-evidence-ratio"),
};

function housingObservationScope({ id, kind, domainId, target, observedValue, likelihood, likelihoodRationale, label }: ObservationEvidence) {
  return { id, kind, domainId, target, outcome: observedValue, likelihood, likelihoodRationale, label };
}

export function housingSensitivityMetricContext(result: ModelSensitivity, tieTolerance: number) {
  const { comparison, evidence, inputs } = result;
  return comparisonMetricContext({
    releases: { supply: releasePin(comparison.supply.release), demand: releasePin(comparison.demand.release) },
    evidence: [evidence.supply, evidence.financing].map(housingObservationScope),
    trial: inputs,
  }, {
    procedure: "shared-simulated-evidence-sensitivity-v1",
    evidenceRole: "conditioning-evidence",
    likelihoods: "Use the trial's likelihoods for the same recorded signals in both fixtures.",
    predictiveValidation: "not-performed",
    breakEvenSupplyPrior: "Solve for equal posterior odds with the trial's evidence ratio held fixed.",
    evidenceFavors: "Compare the supply-over-demand Bayes factor with 1.",
    posteriorFavors: "Compare the supply posterior probability with 0.5 at the trial prior.",
    tieTolerance,
    tieRule: "Classify a tie when the absolute distance from the comparison threshold is strictly below the recorded tolerance.",
  }, {
    ...housingEvidenceMetrics,
    modelPosteriors: comparisonMetric("Posterior model probabilities within the recorded fixture pair under the trial prior.",
      "normalize-model-prior-weighted-marginal-evidence"),
    breakEvenSupplyPrior: comparisonMetric("Prior probability for the supply fixture at which the two posterior model probabilities are equal for the trial's likelihoods.",
      "reciprocal-of-one-plus-supply-over-demand-bayes-factor"),
    evidenceFavors: comparisonMetric("Supply, demand, or tie based on the relative joint evidence mass under the trial likelihoods.",
      "classify-supply-over-demand-bayes-factor"),
    posteriorFavors: comparisonMetric("Supply, demand, or tie based on the posterior model probabilities under the trial prior and likelihoods.",
      "classify-supply-model-posterior"),
  });
}

export async function getHousingComparisonReleases(client: Reader) {
  async function read(kind: keyof typeof housingToyFixtures) {
    const fixture = housingToyFixtures[kind];
    const history = await listReleases(client, { domain: "housing-affordability", framework: fixture.framework });
    const published = history.find(({ frameworkRevision }) => frameworkRevision === fixture.revision);
    if (!published) {
      throw new KnowledgeWriteError(404, `Publish ${fixture.framework} framework revision ${fixture.revision} to compare the toy models.`);
    }
    return getRelease(client, published.id);
  }
  const [supply, demand] = await Promise.all([read("supply"), read("demand")]);
  return { supply, demand };
}

export function compareHousingModels(
  releases: Awaited<ReturnType<typeof getHousingComparisonReleases>>,
  evidence: ObservationEvidence[],
  options: { supplyPrior?: number; likelihoodOverrides?: ReadonlyMap<string, ObservationEvidence["likelihood"]> } = {},
): ToyInferenceComparison {
  const supply = inferHousingToy(releases.supply, evidence, options.likelihoodOverrides);
  const demand = inferHousingToy(releases.demand, evidence, options.likelihoodOverrides);
  const supplyPrior = options.supplyPrior ?? 0.5;
  const demandPrior = 1 - supplyPrior;
  const supplyLogMass = Math.log(supplyPrior) + supply.logEvidenceProbability;
  const demandLogMass = Math.log(demandPrior) + demand.logEvidenceProbability;
  const offset = Math.max(supplyLogMass, demandLogMass);
  const supplyMass = Math.exp(supplyLogMass - offset);
  const demandMass = Math.exp(demandLogMass - offset);
  const normalizer = supplyMass + demandMass;

  function support(result: ToyInference, prior: number, mass: number) {
    return {
      release: result.release, model: result.model, prior, evidenceProbability: result.evidenceProbability,
      logEvidenceProbability: result.logEvidenceProbability, posterior: mass / normalizer,
    };
  }
  const modelComparison: BayesianModelComparison = {
    evidenceIds: evidence.map(({ id }) => id),
    bayesFactorSupplyOverDemand: Math.exp(supply.logEvidenceProbability - demand.logEvidenceProbability),
    supply: support(supply, supplyPrior, supplyMass),
    demand: support(demand, demandPrior, demandMass),
  };
  return { supply, demand, modelComparison };
}

export function compareHousingModelsWithMetadata(releases: Awaited<ReturnType<typeof getHousingComparisonReleases>>,
  evidence: ObservationEvidence[]) {
  const result = compareHousingModels(releases, evidence);
  const observations = evidence.map(housingObservationScope);
  const { supply, demand } = result;
  const execution = ({ model, compiler, likelihoodCombination, marginals, factors }: ToyInference) => ({
    model, compiler, likelihoodCombination,
    variablePriors: marginals.map(({ id, priorActive }) => ({ id, priorActive })),
    factorWeights: factors.map(({ id, weight }) => ({ id, weight })),
  });
  const inputs = recordMetricContext({
    kind: housingComparisonReplayKind, version: 1 as const, scoring: housingComparisonScoring,
    releases: { supply: releasePin(supply.release), demand: releasePin(demand.release) },
    executions: { supply: execution(supply), demand: execution(demand) },
    evidence: observations,
    modelPrior: recordModelPrior(supply.release.id, demand.release.id),
    ...comparisonUncertaintyInput,
  }, comparisonMetricContext({ evidence: observations }, {
    procedure: "shared-simulated-evidence-model-support-v1",
    evidenceRole: "conditioning-evidence",
    eligibility: "Both fixture releases must bind each observation to the same exact supply or financing definition.",
    likelihoodCombination: supply.likelihoodCombination,
    predictiveValidation: "not-performed",
  }, {
    ...housingEvidenceMetrics,
    modelPosteriors: comparisonMetric("Posterior model probabilities within the recorded supply and demand pair under equal model priors.",
      "normalize-model-prior-weighted-marginal-evidence"),
  }));
  const uncertaintyReport = comparisonUncertainty("model-support", {
    measurement: {
      status: "quantified", basis: "assumed", rationale: "The selected simulated observations supply fixed conditional likelihoods.",
      quantities: [{ kind: "record-reference", pointer: "/inputs/evidence", representation: "simulated-observation-likelihoods" }],
    },
    posterior: {
      status: "quantified", basis: "exact-under-model", rationale: "Exact enumeration provides within-model marginal probabilities under the recorded evidence.",
      quantities: ["/supply/marginals", "/demand/marginals"].map((pointer) =>
        ({ kind: "record-reference", pointer, representation: "binary-marginals" })),
    },
    modelSelection: {
      status: "quantified", basis: "exact-under-model", rationale: "Posterior model probabilities describe uncertainty within the two fixtures under equal model priors.",
      quantities: ["/modelComparison/supply/posterior", "/modelComparison/demand/posterior"].map((pointer) =>
        ({ kind: "record-reference", pointer, representation: "model-probability" })),
    },
    dataSource: { status: "unavailable", reason: "The simulated signals have no recorded survey sampling or coverage design." },
  });
  return { ...result, inputs, uncertaintyReport };
}

export async function replayHousingModelComparison(client: Reader, input: Record<string, unknown>) {
  checkFields(input, ["kind", "version", "scoring", "releases", "executions", "evidence", "modelPrior", "metricContext",
    "uncertaintyVersion"], "Housing comparison replay inputs");
  if (input.scoring !== housingComparisonScoring) {
    throw new KnowledgeWriteError(422, "The recorded housing comparison scoring method is unavailable.");
  }
  const report = hasRecordedUncertainty(input);
  const releases = object(input.releases);
  const ids = list(input, "evidence", (entry) => uuid(entry, "id"));
  if (!ids.length) throw new KnowledgeWriteError(400, "Supply the ordered housing evidence pins.");
  const query = new URLSearchParams(ids.map((id) => ["evidenceId", id]));
  const [supply, demand, evidence] = await Promise.all([
    getPinnedRelease(client, readReleasePin(object(releases.supply))),
    getPinnedRelease(client, readReleasePin(object(releases.demand))),
    getHousingEvidence(client, query),
  ]);
  if (housingToyKind(supply) !== "supply" || housingToyKind(demand) !== "demand") {
    throw new KnowledgeWriteError(422, "The pinned releases must match the supply and demand fixture roles.");
  }
  const { uncertaintyReport, ...result } = compareHousingModelsWithMetadata({ supply, demand }, evidence);
  const inputs = replayMetricContext(input, result.inputs);
  if (!report) delete inputs.uncertaintyVersion;
  if (!isDeepStrictEqual(input, JSON.parse(JSON.stringify(inputs)))) {
    throw new KnowledgeWriteError(422, "The recorded housing evidence, fixture execution, or prior pins do not match.");
  }
  return { ...result, inputs, ...(report && { uncertaintyReport }) };
}
