import "server-only";

import type { PoolClient } from "pg";
import { forecastIntervention, studyModel } from "./binary-intervention-model";
import { readInterventionStudy } from "./binary-intervention-study";
import { copyParentComposition } from "./binary-review-successor";
import type { EntityDefinitionReference } from "./ontology-types";
import { getRelease, publishRelease } from "./releases";
import type { Provenance } from "./write-handler";
import { KnowledgeWriteError, uuid } from "./write-input";
import { writeDefinition } from "./write-records";

type Reader = Pick<PoolClient, "query">;

export async function loadInterventionSuccessor(client: Reader, studyId: string) {
  const { study, review, release, outcome, evaluation } = await readInterventionStudy(client, studyId);
  if (!review || !evaluation.complete || !evaluation.matchesFrozenForecast) {
    throw new KnowledgeWriteError(422, "A completed study with a saved research review is required.");
  }
  const [parent, { rows }] = await Promise.all([
    getRelease(client, study.releaseId),
    client.query<{ releaseId: string }>(
      `select release_id as "releaseId" from scientific_knowledge.binary_intervention_successors where study_id = $1`,
      [studyId],
    ),
  ]);
  const model = studyModel(parent)!;
  const successor = rows[0] ? await getRelease(client, rows[0].releaseId) : null;
  return {
    study, review, release, outcome, parent, model, successor,
    comparison: successor ? {
      parent: study.forecast,
      successor: forecastIntervention(successor, study.operationalizationId),
    } : null,
  };
}

function probability(input: Record<string, unknown>, key: string) {
  const value = input[key];
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new KnowledgeWriteError(400, `${key} must be a probability between 0 and 1.`);
  }
  return value;
}

function conditional(scope: EntityDefinitionReference[], first: number, second: number) {
  return { kind: "potential", scope, weights: [1 - first, first, 1 - second, second] };
}

export async function publishInterventionSuccessor(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  const studyId = uuid(input, "studyId");
  const comparisonReceipt = probability(input, "comparisonReceipt");
  const interventionReceipt = probability(input, "interventionReceipt");
  const transferWithoutReceipt = probability(input, "transferWithoutReceipt");
  const transferWithReceipt = probability(input, "transferWithReceipt");
  const { study, parent, model, successor } = await loadInterventionSuccessor(client, studyId);
  if (successor) throw new KnowledgeWriteError(409, "A successor release is already published for this study review.");
  let receipt: EntityDefinitionReference;
  if (model.receipt) {
    receipt = model.receipt.conditional.scope[1];
  } else {
    const definition = await writeDefinition(client, {
      domainId: parent.domainId, entityKind: "mechanism", label: input.receiptLabel, description: input.receiptDescription,
    }, provenance);
    receipt = { entityId: definition.entityId, definitionId: definition.definitionId, revision: definition.revision };
  }
  const revision = await copyParentComposition(client, parent, provenance, model.receipt ? undefined : receipt);
  const release = await publishRelease(client, {
    domain: parent.snapshot.domain.slug, framework: parent.snapshot.framework.slug, revision, title: input.title,
    binaryFactorGraph: { factors: [
      model.prior,
      conditional([model.prior.scope[0], receipt], comparisonReceipt, interventionReceipt),
      conditional([receipt, model.conditional.scope[1]], transferWithoutReceipt, transferWithReceipt),
      ...model.outcomes.map(({ operationalization, ...factor }) => ({ ...factor, operationalizationId: operationalization.id })),
    ] },
  }, provenance);
  const forecast = forecastIntervention(release, study.operationalizationId);
  await client.query(
    `insert into scientific_knowledge.binary_intervention_successors (study_id, release_id) values ($1, $2)`,
    [studyId, release.id],
  );
  return { successor: release, comparison: { parent: study.forecast, successor: forecast } };
}
