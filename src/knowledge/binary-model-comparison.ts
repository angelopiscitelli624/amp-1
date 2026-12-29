import "server-only";

import type { PoolClient } from "pg";
import type { CompiledBinaryFactor } from "./binary-factor-types";
import { evaluateBinaryFactorGraph } from "./binary-factor-inference";
import { comparisonScoring, recordComparisonInputs } from "./comparison-inputs";
import { modelSupportUncertainty } from "./comparison-uncertainty";
import { compileFactorGraph } from "./compiler";
import { binaryEvidenceScore, exactBinaryBackend, inferenceResult } from "./inference-engine";
import { getPinnedMeasurementEvidence, listMeasurementObservations } from "./measurement-records";
import type { BinaryMeasurementObservation } from "./measurement-types";
import { modelSupportFromLogBayesFactor, orientModelPrior, readModelPrior, type ModelPrior, type StoredModelPrior } from "./model-prior";
import type { ScientificRelease } from "./release-types";
import { getRelease } from "./releases";
import { KnowledgeWriteError, uuid } from "./write-input";

type ObservationFactor = Extract<CompiledBinaryFactor, { kind: "observation" }>;
export type BinaryFollowUpFactor = ObservationFactor & { posteriorScopeProbabilities: number[] | null };

function sameModelPrior(left: ModelPrior, right: ModelPrior) {
  if (left.rationale !== right.rationale) return false;
  if (Boolean(left.reversed) === Boolean(right.reversed)) return left.numerator === right.numerator;
  return left.numerator === 1 - right.numerator || right.numerator === 1 - left.numerator;
}

async function inheritedModelPrior(
  client: Pick<PoolClient, "query">, numeratorReleaseId: string, denominatorReleaseId: string, evidenceIds: string[],
  supplied?: ModelPrior,
) {
  const { rows } = await client.query<StoredModelPrior>(
    `select distinct model_prior_release_id as "releaseId", model_prior_probability as probability, model_prior_rationale as rationale
     from scientific_knowledge.binary_measurement_follow_ups
     where observation_id = any($1::uuid[]) and model_prior_release_id is not null
       and least(numerator_release_id, denominator_release_id) = least($2::uuid, $3::uuid)
       and greatest(numerator_release_id, denominator_release_id) = greatest($2::uuid, $3::uuid)
     order by "releaseId", probability, rationale`,
    [evidenceIds, numeratorReleaseId, denominatorReleaseId],
  );
  const inherited = rows.map((row) => orientModelPrior(row, numeratorReleaseId));
  const first = inherited[0];
  if (!first) return supplied;
  if (inherited.some((prior) => !sameModelPrior(first, prior))) {
    throw new KnowledgeWriteError(422, "The selected follow-ups were recorded with conflicting model priors or rationales.");
  }
  if (supplied && !sameModelPrior(first, supplied)) {
    throw new KnowledgeWriteError(422, "The supplied model prior and rationale must match the recorded follow-up.");
  }
  return first;
}

export async function getBinaryComparisonInputs(
  client: Pick<PoolClient, "query">, query: URLSearchParams, options?: { modelPrior?: ModelPrior; replay?: boolean },
) {
  const numeratorReleaseId = uuid({ numeratorReleaseId: query.get("numeratorReleaseId") }, "numeratorReleaseId");
  const denominatorReleaseId = uuid({ denominatorReleaseId: query.get("denominatorReleaseId") }, "denominatorReleaseId");
  if (numeratorReleaseId === denominatorReleaseId) {
    throw new KnowledgeWriteError(400, "Specify two distinct release IDs.");
  }
  const supplied = options?.modelPrior ?? readModelPrior(query);
  const [evidence, numerator, denominator] = await Promise.all([
    getPinnedMeasurementEvidence(client, query, 1), getRelease(client, numeratorReleaseId), getRelease(client, denominatorReleaseId),
  ]);
  const modelPrior = options?.replay ? supplied :
    await inheritedModelPrior(client, numeratorReleaseId, denominatorReleaseId, evidence.map(({ id }) => id), supplied);
  return { evidence, numerator, denominator, modelPrior };
}

export function compileBinaryRelease(release: ScientificRelease) {
  const compiled = compileFactorGraph(release);
  if (!compiled.binaryFactorGraph) throw new KnowledgeWriteError(422, "Both releases must have executable binary factor graphs.");
  return { ...compiled, binaryFactorGraph: compiled.binaryFactorGraph };
}

export async function getBinaryComparisonOptions(client: Pick<PoolClient, "query">, releaseId: string) {
  const release = await getRelease(client, releaseId);
  const graph = compileBinaryRelease(release).binaryFactorGraph;
  const labels = new Map(graph.factors.flatMap((factor) => factor.kind === "observation"
    ? [[factor.operationalizationId, factor.label] as const] : []));
  const { rows: releases } = await client.query<{
    id: string; title: string; version: number; frameworkName: string; operationalizationIds: string[];
  }>(
    `select r.id, r.title, r.version, r.snapshot #>> '{framework,name}' as "frameworkName",
       to_jsonb(shared.ids) as "operationalizationIds"
     from scientific_knowledge.releases r
     join lateral (
       select array_agg(distinct id) as ids from (
         select r.snapshot #>> '{measurement,operationalization,id}' as id
         union all
         select factor #>> '{operationalization,id}'
         from jsonb_array_elements(coalesce(r.snapshot #> '{binaryFactorGraph,factors}', '[]'::jsonb)) as factor
       ) as procedures where id = any($3::text[])
     ) shared on cardinality(shared.ids) > 0
     where r.domain_id = $1 and r.id <> $2 and r.snapshot_format = 1
     order by "frameworkName", r.version desc, r.id`,
    [release.domainId, release.id, [...labels.keys()]],
  );
  const sharedIds = [...new Set(releases.flatMap(({ operationalizationIds }) => operationalizationIds))];
  const evidence = await listMeasurementObservations(client, sharedIds);
  return { releases, evidence: evidence.map((entry) => ({ ...entry, label: labels.get(entry.operationalizationId)! })) };
}

function scoreRelease(
  compiled: ReturnType<typeof compileBinaryRelease>, evidence: BinaryMeasurementObservation[], followUpIds: ReadonlySet<string>,
) {
  const graph = compiled.binaryFactorGraph;
  const observedProcedures = new Set(evidence.map(({ operationalizationId }) => operationalizationId));
  const observationFactors = graph.factors.filter((factor): factor is ObservationFactor =>
    factor.kind === "observation");
  const factors = observationFactors.filter(({ operationalizationId }) => observedProcedures.has(operationalizationId));
  const followUps = observationFactors.filter(({ operationalizationId }) => followUpIds.has(operationalizationId));
  const prior = evaluateBinaryFactorGraph(graph, [], factors.map(({ variableIds }) => variableIds));
  if (!prior.posteriors) {
    throw new KnowledgeWriteError(422, "A release assigns zero prior weight to every state.");
  }
  const observed = evaluateBinaryFactorGraph(graph, evidence, followUps.map(({ variableIds }) => variableIds));
  // Unnormalized potential tables are allowed, so divide the evidence mass by the prior partition.
  const evidenceScore = binaryEvidenceScore(prior, observed);
  const logEvidenceProbability = evidenceScore.value ?? -Infinity;
  return {
    logEvidenceProbability,
    followUps: new Map<string, BinaryFollowUpFactor>(followUps.map((factor, index) => [factor.operationalizationId, {
      ...factor, posteriorScopeProbabilities: observed.scopeProbabilities[index] ?? null,
    }])),
    result: {
      ...inferenceResult(exactBinaryBackend.method, compiled, evidence, {
        posterior: { kind: "binary-marginals" as const, marginals: observed.posteriors },
        evidenceScore,
      }),
      evidenceProbability: Math.exp(logEvidenceProbability),
      logEvidenceProbability: evidenceScore.value,
      posteriors: observed.posteriors,
      variables: compiled.variables.map(({ id, label }) => ({ id, label })),
      observationFactors: factors.map((factor, index) => ({ ...factor, priorScopeProbabilities: prior.scopeProbabilities[index] })),
    },
  };
}

export function compareCompiledBinaryReleases(
  numeratorRelease: ReturnType<typeof compileBinaryRelease>, denominatorRelease: ReturnType<typeof compileBinaryRelease>,
  evidence: BinaryMeasurementObservation[], { followUpIds = new Set<string>(), modelPrior }: {
    followUpIds?: ReadonlySet<string>; modelPrior?: ModelPrior;
  } = {},
) {
  const numerator = scoreRelease(numeratorRelease, evidence, followUpIds);
  const denominator = scoreRelease(denominatorRelease, evidence, followUpIds);
  if (numerator.logEvidenceProbability === -Infinity && denominator.logEvidenceProbability === -Infinity) {
    throw new KnowledgeWriteError(422, "The pinned observations have zero probability under both releases.");
  }

  const logBayesFactor = numerator.logEvidenceProbability - denominator.logEvidenceProbability;
  const ratio = Math.exp(logBayesFactor);
  const { modelPriors, modelPosteriors, modelPriorRationale } = modelSupportFromLogBayesFactor(logBayesFactor, modelPrior);
  return {
    comparison: {
      method: { kind: "exact-binary-model-comparison", version: 1 },
      inputs: recordComparisonInputs(comparisonScoring.binary, numeratorRelease.release, denominatorRelease.release,
        evidence, modelPrior),
      evidence,
      bayesFactor: {
        value: Number.isFinite(ratio) ? ratio : null,
        logValue: Number.isFinite(logBayesFactor) ? logBayesFactor : null,
        infinite: logBayesFactor === Infinity,
      },
      ...(modelPriorRationale !== undefined && { modelPriorRationale }),
      numerator: { ...numerator.result, modelPrior: modelPriors.numerator, modelPosterior: modelPosteriors.numerator },
      denominator: { ...denominator.result, modelPrior: modelPriors.denominator, modelPosterior: modelPosteriors.denominator },
      ...modelSupportUncertainty("binary", {
        numerator: numerator.result.posterior !== null, denominator: denominator.result.posterior !== null,
      }),
    },
    numeratorFollowUps: numerator.followUps,
    denominatorFollowUps: denominator.followUps,
  };
}
