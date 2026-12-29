import "server-only";

import { evaluateCompositionDraft } from "@/src/knowledge/composition-draft";
import type { knowledgeReader } from "@/src/knowledge/graph";
import { getRelease, listReleases } from "@/src/knowledge/releases";
import type { StructuralInterventionEvaluation } from "@/src/knowledge/structural-intervention-evaluation";

export type LaborExploration = NonNullable<Awaited<ReturnType<typeof loadLaborExploration>>>;

export async function loadLaborExploration(
  reader: ReturnType<typeof knowledgeReader>, evaluation: StructuralInterventionEvaluation,
) {
  const { forecasts, outcome } = evaluation.snapshot;
  const versions = await listReleases(reader, { domain: outcome.dataset.domain, framework: "adu-labor-composition" });
  const first = versions.find(({ version }) => version === 1);
  if (!first) return null;
  const release = await getRelease(reader, first.id);
  const manifest = release.snapshot.composition;
  if (manifest?.version !== 2 || manifest.components.length !== 2 || manifest.mappings.length !== 2) {
    throw new Error("The ADU labor exploration requires two pinned components and mappings.");
  }
  const components = await Promise.all(manifest.components.map(({ release }) => getRelease(reader, release.id)));
  const housing = components.find(({ domainId }) => domainId === outcome.domainId);
  const labor = components.find(({ domainId }) => domainId !== outcome.domainId);
  if (!housing?.snapshot.structuralModel || !labor?.snapshot.structuralModel) {
    throw new Error("The ADU labor exploration requires both structural model revisions.");
  }
  const housingEquations = housing.snapshot.structuralModel.specification.equations;
  const laborEquations = labor.snapshot.structuralModel.specification.equations;
  const inputs = manifest.mappings.map(({ source, target, transformation, compatibility }, mappingIndex) => {
    const equationIndex = laborEquations.findIndex(({ variable }) => variable.entityId === source.entityId);
    const equation = laborEquations[equationIndex];
    const unit = equation?.contract?.unit;
    if (source.releaseId !== labor.id || target.releaseId !== housing.id || (unit !== "percent" && unit !== "usd")) {
      throw new Error("The ADU labor inputs must map employment and annual income into the housing release.");
    }
    return {
      source, target, unit, transformation, compatibility,
      sourcePointer: `/structuralModel/specification/equations/${equationIndex}`,
      mappingPointer: `/composition/mappings/${mappingIndex}`, mean: equation.intercept,
      initialMean: Math.max(0, equation.intercept - (unit === "percent" ? 4 : 5_000)),
      label: labor.snapshot.entities.find(({ id }) => id === source.entityId)!.definition.label,
      housingLabel: housing.snapshot.entities.find(({ id }) => id === target.entityId)!.definition.label,
    };
  });
  if (new Set(inputs.map(({ unit }) => unit)).size !== 2) throw new Error("Specify both an employment and an income input.");
  const outcomes = forecasts.map(({ release, model }) => {
    const artifact = housing.snapshot.entities.find(({ kind, definition }) =>
      kind === "scientific_release" && definition.artifactRecord.id === release.id);
    const link = housing.snapshot.entityRelationships?.find(({ kind, target }) =>
      kind === "depends_on" && target.entityId === artifact?.id);
    const equationIndex = housingEquations.findIndex(({ variable }) => variable.entityId === link?.fromEntityId);
    const equation = housingEquations[equationIndex];
    if (!equation || equation.contract?.unit !== "percent" || equation.parents.length !== inputs.length) {
      throw new Error("The ADU labor exploration must trace each outcome to an original case release.");
    }
    const pathways = inputs.map(({ target }) => {
      const parent = equation.parents.find(({ entityId }) => entityId === target.entityId);
      if (!parent) throw new Error("Each ADU forecast must consume both mapped labor inputs.");
      return { target, coefficient: parent.coefficient };
    });
    return {
      variable: { releaseId: housing.id, entityId: equation.variable.entityId },
      originReleaseId: release.id, label: model.label.replace(/ ACS example$/u, ""), pathways,
      sourcePointer: `/structuralModel/specification/equations/${equationIndex}`,
    };
  });
  const { version, components: pins, mappings, assumptions } = manifest;
  const initial = await evaluateCompositionDraft(reader, {
    composition: { version, components: pins, mappings, assumptions },
    outcomes: outcomes.map(({ variable }) => ({ variable })),
    scenarios: [{
      id: "labor-assumptions", label: "Selected labor assumptions",
      assumptions: "Vary the employment and income means in the pinned labor model.",
      inputs: inputs.map(({ source, unit, initialMean }) => ({ variable: source, unit, mean: initialMean })),
    }],
  });
  if (initial.baseline.forecasts.some(({ mean }, index) => Math.abs(mean - forecasts[index].forecastMean) > 1e-9)) {
    throw new Error("The ADU labor extension does not reproduce the archived reference means.");
  }
  const publicRelease = ({ id, title, version }: typeof release) => ({ id, title, version });
  return {
    release: publicRelease(release), labor: publicRelease(labor), housing: publicRelease(housing),
    inputs, outcomes, initial: { inputs: initial.inputs, baseline: initial.baseline, scenario: initial.scenarios[0] },
  };
}
