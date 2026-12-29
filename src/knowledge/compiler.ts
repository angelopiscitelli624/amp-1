import type { CompiledBinaryFactor } from "./binary-factor-types";
import type {
  ClaimFactor, CompiledBinaryConditioning, CompiledBinaryMeasurement, CompiledBinaryStructure, CompiledFactorGraph,
  CompiledGaussianExecution, CompiledLinearGaussian, CompiledMixedExecution, CompiledOrdinalExecution,
  CompiledStandaloneMeasurement, FactorVariable,
} from "./compiler-types";
import { ExecutionError } from "./execution-diagnostics";
import { validateIndependentMeasurementBinding } from "./gaussian-measurement";
import type { Entity } from "./graph-types";
import { equationVariableKey, linearGaussianMoments, structuralVariableKey, subgroupContributions } from "./linear-gaussian";
import type { BinaryProbabilities } from "./measurement-types";
import type { MeasurementModelRevision, ReleasedMeasurementModelPin } from "./measurement-model-types";
import type { EntityDefinitionReference } from "./ontology-types";
import type { CompiledPoisson } from "./poisson-types";
import type { ScientificRelease } from "./release-types";
import { KnowledgeWriteError } from "./write-input";

export function releasedVariable(releaseId: string, entity: Entity, index: number): FactorVariable {
  return {
    id: `definition:${entity.definition.id}:${entity.definition.revision}`,
    label: entity.definition.label,
    entityKind: entity.kind,
    states: ["inactive", "active"],
    source: definitionSource(releaseId, entity, index),
  };
}

function definitionSource(releaseId: string, entity: Entity, index: number): FactorVariable["source"] {
  return { artifact: "definition", releaseId, snapshotPointer: `/entities/${index}/definition`,
    entityId: entity.id, definitionId: entity.definition.id, revision: entity.definition.revision };
}

export function compiledReleaseReference(release: ScientificRelease): CompiledFactorGraph["release"] {
  const { id, title, version, frameworkId, frameworkRevision, snapshotFormat, snapshotSha256 } = release;
  return { id, title, version, frameworkId, frameworkRevision, snapshotFormat, snapshotSha256 };
}

function requireValidatedSnapshot(release: ScientificRelease) {
  if (release.snapshotFormat !== 1 || !release.validation.valid) {
    throw new ExecutionError({
      stage: "compile", code: "unsupported-release-snapshot",
      message: "Compiler v1 requires a validated format-1 release snapshot.",
    });
  }
}

export function compileScientificRelease(release: ScientificRelease): CompiledFactorGraph | CompiledLinearGaussian | CompiledPoisson["model"] {
  if (release.snapshot.poissonModel) return compilePoissonExecution(release).model;
  return release.snapshot.structuralModel ? compileLinearGaussian(release) : compileFactorGraph(release);
}

export function compilePoissonExecution(release: ScientificRelease): CompiledPoisson {
  requireValidatedSnapshot(release);
  const specification = release.snapshot.poissonModel;
  const source = { releaseId: release.id, snapshotPointer: "/poissonModel" };
  if (specification?.kind !== "poisson-log-linear" || specification.version !== 1) {
    throw new ExecutionError({ stage: "compile", source, code: "unsupported-poisson-model", message: "Use a supported Poisson release." });
  }
  const measurementSource = requireMeasurementSpecification(specification.measurement.measurementModel, release.id, "/poissonModel/measurement");
  const { measurement, exposure, covariate } = specification;
  const predictors = [{ ...measurement, role: "count" as const }, { ...exposure, role: "exposure" as const },
    ...(covariate ? [{ ...covariate, role: "covariate" as const }] : [])];
  const variables = predictors.map(({ role, target, unit }) => {
    const index = release.snapshot.entities.findIndex(({ id }) => id === target.entityId);
    const entity = release.snapshot.entities[index];
    if (entity?.kind !== "observed_variable" || entity.sourceFramework ||
        entity.definition.id !== target.definitionId || entity.definition.revision !== target.revision) {
      throw new ExecutionError({ stage: "compile", source, code: "invalid-poisson-definition", message: `The released ${role} must pin a local observed-variable definition.` });
    }
    return { role, label: entity.definition.label, unit, source: definitionSource(release.id, entity, index) };
  });
  const design = specification.rows.map((row) => ({ role: row.role, count: row.count.observation.value,
    offset: Math.log(row.exposure.observation.value),
    x: covariate && row.covariate ? (row.covariate.observation.value - covariate.center) / covariate.scale : 0 }));
  if (design.some(({ count, offset, x }) => !Number.isSafeInteger(count) || count < 0 || !Number.isFinite(offset) || !Number.isFinite(x))) {
    throw new ExecutionError({ stage: "compile", source, code: "invalid-poisson-design", message: "The Poisson release must compile to finite row inputs and integer counts." });
  }
  return { irVersion: 1, kind: specification.kind, model: { release: compiledReleaseReference(release),
    compiler: { version: 1, mode: specification.kind }, specification, variables, design, source, measurementSource } };
}

export function compileStandaloneMeasurement({ id, revision, domainId, specification }: MeasurementModelRevision): CompiledStandaloneMeasurement {
  if (specification.version !== 1) throw new KnowledgeWriteError(422, "Use a supported measurement model specification version.");
  const source = { measurementModel: { id, revision, specificationVersion: specification.version },
    specificationPointer: "/specification/channel" as const };
  if (specification.kind === "direct-count") {
    return { kind: specification.kind, irVersion: 1, model: { source, domainId, channel: specification.channel,
      error: { kind: "identity", variance: 0 } } };
  }
  if (specification.kind === "linear-gaussian") {
    const { variance, ...channel } = specification.channel;
    return { kind: specification.kind, irVersion: 1, model: { source, domainId,
      channel: { ...channel, observationTarget: channel.observationTarget ?? channel.target }, error: { kind: "normal", variance },
    } };
  }
  const { thresholds, categories, ...channel } = specification.channel;
  return { kind: specification.kind, irVersion: 1, model: { source, domainId,
    channel: { ...channel, observationTarget: channel.observationTarget ?? channel.target }, error: { kind: "normal", variance: 1 },
    categories: categories.map((category, index) => ({ ...category,
      lower: thresholds[index - 1] ?? null, upper: thresholds[index] ?? null,
    })),
  } };
}

export function compileBinaryConditioning(release: ScientificRelease): CompiledBinaryConditioning {
  const model = compileFactorGraph(release);
  if (!model.binaryFactorGraph) {
    throw new ExecutionError({
      stage: "compile", code: "missing-executable-factors", message: "The release has no executable factors.",
    });
  }
  return { kind: "binary-factor-graph", irVersion: 1, model: { ...model, binaryFactorGraph: model.binaryFactorGraph } };
}

export function compileGaussianExecution(release: ScientificRelease): CompiledGaussianExecution {
  if (release.snapshot.ordinalMeasurement || release.snapshot.ordinalMeasurements) {
    throw new KnowledgeWriteError(422, "This operation requires Gaussian measurements. Use ordinal conditioning for this release.");
  }
  return { kind: "linear-gaussian", irVersion: 1, model: compileLinearGaussian(release) };
}

export function compileOrdinalExecution(release: ScientificRelease): CompiledOrdinalExecution {
  const model = compileLinearGaussian(release);
  const ordinalMeasurements = model.ordinalMeasurements ?? (model.ordinalMeasurement ? [model.ordinalMeasurement] : []);
  if (!ordinalMeasurements.length) throw new KnowledgeWriteError(422, "The release has no ordinal measurement model.");
  return { kind: "ordinal-probit", irVersion: 1, model: { ...model, ordinalMeasurements } };
}

export function compileMixedExecution(release: ScientificRelease): CompiledMixedExecution {
  const model = compileLinearGaussian(release);
  const { gaussianMeasurements, ordinalMeasurements } = model;
  if (!gaussianMeasurements?.length || !ordinalMeasurements?.length) {
    throw new KnowledgeWriteError(422, "Mixed conditioning requires released Gaussian and ordinal measurement channels.");
  }
  return { kind: "mixed-gaussian-ordinal", irVersion: 1, model: { ...model, gaussianMeasurements, ordinalMeasurements } };
}

function requireMeasurementSpecification(pin: ReleasedMeasurementModelPin, releaseId: string, snapshotPointer: string) {
  if (pin.specificationVersion !== 1) {
    throw new ExecutionError({
      stage: "compile", code: "unsupported-measurement-model", source: { releaseId, snapshotPointer },
      message: "The released measurement model uses an unsupported specification version.",
    });
  }
  return { releaseId, snapshotPointer, measurementModel: pin };
}

export function compileLinearGaussian(release: ScientificRelease): CompiledLinearGaussian {
  const structuralModel = release.snapshot.structuralModel;
  if (!structuralModel) throw new KnowledgeWriteError(422, "The release has no linear-Gaussian structural model.");
  requireValidatedSnapshot(release);
  const { specification } = structuralModel;
  const { equations, timeIndexed, populationIndexed } = specification;
  const joint = linearGaussianMoments(equations, undefined, specification);
  const entities = new Map(release.snapshot.entities.map((entity, index) => [entity.id, { entity, index }]));
  function populationDefinition(reference: EntityDefinitionReference | undefined) {
    const entry = reference && entities.get(reference.entityId);
    if (!entry || entry.entity.kind !== "population" || entry.entity.sourceFramework ||
        entry.entity.definition.id !== reference.definitionId || entry.entity.definition.revision !== reference.revision) {
      throw new KnowledgeWriteError(422, "The released structural model has an invalid population definition reference.");
    }
    return { label: entry.entity.definition.label, source: definitionSource(release.id, entry.entity, entry.index) };
  }
  const byVariable = new Map(equations.map((equation) => [equationVariableKey(equation, specification), equation]));
  const variables = joint.entityIds.map((variableId) => {
    const { variable: reference, referencePeriod, contract } = byVariable.get(variableId)!;
    const entry = entities.get(reference.entityId);
    if (!entry || entry.entity.sourceFramework || entry.entity.definition.id !== reference.definitionId ||
        entry.entity.definition.revision !== reference.revision) {
      throw new KnowledgeWriteError(422, "The released structural model has an invalid variable definition reference.");
    }
    return { label: entry.entity.definition.label, source: definitionSource(release.id, entry.entity, entry.index),
      ...((timeIndexed || populationIndexed) && { variableId }),
      ...(timeIndexed && { referencePeriod }),
      ...(populationIndexed && { population: populationDefinition(contract?.population) }) };
  });
  const aggregations = equations.flatMap((equation, index) => equation.aggregation ? [{
    variableId: equationVariableKey(equation, specification),
    definition: equation.aggregation,
    source: { releaseId: release.id, snapshotPointer: `/structuralModel/specification/equations/${index}` },
    contributions: equation.parents.map((parent) => ({ variableId: structuralVariableKey(parent), weight: parent.coefficient })),
  }] : []);
  const compileOrdinalChannel = (measurement: NonNullable<ScientificRelease["snapshot"]["ordinalMeasurement"]>, pointer: string) => {
    const { measurementModel, ...channel } = measurement;
    const source = requireMeasurementSpecification(measurementModel, release.id, pointer);
    validateIndependentMeasurementBinding(release.snapshot, structuralModel, channel);
    return { ...channel, source };
  };
  return {
    compiler: { version: 1, mode: "linear-gaussian" },
    release: compiledReleaseReference(release),
    structuralModel,
    ...(populationIndexed && { population: populationDefinition(specification.population) }),
    ...(aggregations.length > 0 && { aggregations: subgroupContributions(aggregations, joint) }),
    ...(release.snapshot.structuralEvidence && { structuralEvidence: release.snapshot.structuralEvidence }),
    ...(release.snapshot.gaussianMeasurement && { gaussianMeasurement: {
      ...release.snapshot.gaussianMeasurement,
      source: { releaseId: release.id, snapshotPointer: "/gaussianMeasurement" },
    } }),
    ...(release.snapshot.gaussianMeasurements && {
      gaussianMeasurements: release.snapshot.gaussianMeasurements.map((measurement, index) => {
        const source = { releaseId: release.id, snapshotPointer: `/gaussianMeasurements/${index}` };
        if (!("measurementModel" in measurement)) return { ...measurement, source };
        const { measurementModel, ...channel } = measurement;
        const pinned = requireMeasurementSpecification(measurementModel, source.releaseId, source.snapshotPointer);
        validateIndependentMeasurementBinding(release.snapshot, structuralModel, channel);
        return { ...channel, source: pinned };
      }),
    }),
    ...(release.snapshot.ordinalMeasurement && {
      ordinalMeasurement: compileOrdinalChannel(release.snapshot.ordinalMeasurement, "/ordinalMeasurement"),
    }),
    ...(release.snapshot.ordinalMeasurements && {
      ordinalMeasurements: release.snapshot.ordinalMeasurements.map((channel, index) =>
        compileOrdinalChannel(channel, `/ordinalMeasurements/${index}`)),
    }),
    source: { releaseId: release.id, snapshotPointer: "/structuralModel" },
    variables,
    joint,
  };
}

export function compileFactorGraph(release: ScientificRelease): CompiledFactorGraph {
  requireValidatedSnapshot(release);
  if (release.snapshot.poissonModel) throw new KnowledgeWriteError(422, "Poisson releases do not compile to factor graphs.");
  if (release.snapshot.structuralModel || release.snapshot.composition) {
    throw new KnowledgeWriteError(422, "This release uses a linear-Gaussian structural model.");
  }

  const { snapshot } = release;
  const entities = new Map(snapshot.entities.map((entity, index) => [entity.id, { entity, index }]));
  const participation = new Map<string, { edge: typeof snapshot.claimEntities[number]; index: number }[]>();
  snapshot.claimEntities.forEach((edge, index) => {
    const entries = participation.get(edge.claimId) ?? [];
    entries.push({ edge, index });
    participation.set(edge.claimId, entries);
  });

  const variables = new Map<string, FactorVariable>();
  const factors: ClaimFactor[] = [];
  for (const [claimIndex, claim] of snapshot.claims.entries()) {
    if (claim.status !== "hypothesized" || (claim.membershipRole !== "adopts" && claim.membershipRole !== "proposes")) {
      continue;
    }
    const entries = participation.get(claim.id);
    if (!entries?.length) {
      throw new KnowledgeWriteError(422, "A compiled claim must have at least one participant.");
    }
    const participants: ClaimFactor["participants"] = [];
    const scopeEntities = new Set<string>();
    for (const { edge, index: edgeIndex } of entries) {
      const entry = entities.get(edge.entityId);
      if (!entry || entry.entity.kind !== edge.role || edge.claimRevision !== claim.revision ||
          scopeEntities.has(edge.entityId)) {
        throw new KnowledgeWriteError(422, "A compiled claim has an invalid participant reference.");
      }
      scopeEntities.add(edge.entityId);

      const { entity, index: entityIndex } = entry;
      const variableId = `definition:${entity.definition.id}:${entity.definition.revision}`;
      if (!variables.has(variableId)) {
        variables.set(variableId, releasedVariable(release.id, entity, entityIndex));
      }
      participants.push({
        variableId,
        role: edge.role,
        source: { artifact: "claim-participation", releaseId: release.id, snapshotPointer: `/claimEntities/${edgeIndex}`,
          claimId: claim.id, claimRevision: claim.revision, entityId: entity.id },
      });
    }
    factors.push({
      id: `claim:${claim.id}:${claim.revision}`,
      label: claim.proposition,
      scope: claim.scope,
      potential: { kind: "constant", value: 1 },
      source: { artifact: "claim", releaseId: release.id, snapshotPointer: `/claims/${claimIndex}`,
        claimId: claim.id, revision: claim.revision },
      participants,
    });
  }
  if (!factors.length) {
    throw new KnowledgeWriteError(422, "This release has no claims eligible for the structural compiler.");
  }

  function compileVariable(reference: EntityDefinitionReference) {
    const entry = entities.get(reference.entityId);
    if (!entry || entry.entity.sourceFramework || entry.entity.definition.id !== reference.definitionId ||
        entry.entity.definition.revision !== reference.revision) {
      throw new KnowledgeWriteError(422, "The released model has an invalid entity definition reference.");
    }
    const variable = releasedVariable(release.id, entry.entity, entry.index);
    variables.set(variable.id, variable);
    return variable.id;
  }

  let measurement: CompiledBinaryMeasurement | undefined;
  let structure: CompiledBinaryStructure | undefined;
  const executableFactors: CompiledBinaryFactor[] = [];
  if (snapshot.measurement) {
    const { construct, constructRef, operationalization, model } = snapshot.measurement;
    if (model.kind !== "binary") {
      throw new KnowledgeWriteError(422, "The released measurement has an unsupported model.");
    }
    if (constructRef && (constructRef.kind !== "construct" || entities.get(constructRef.entityId)?.entity.kind !== "construct")) {
      throw new KnowledgeWriteError(422, "The released measurement reference must identify a construct.");
    }
    // Releases published before construct typing retain their original measurement target.
    const variableId = compileVariable(constructRef ?? construct);
    let prior: BinaryProbabilities;
    if (snapshot.structure) {
      const { kind, parent, child, parentPriorActive, childActiveGivenParent } = snapshot.structure;
      const parentVariableId = compileVariable(parent);
      const childVariableId = compileVariable(child);
      if (kind !== "directed-binary" || childVariableId !== variableId || parentVariableId === childVariableId) {
        throw new KnowledgeWriteError(422, "The released structure must connect a distinct parent to the measured construct.");
      }
      const parentPrior = { active: parentPriorActive, inactive: 1 - parentPriorActive };
      const childGivenParent = {
        active: { active: childActiveGivenParent.active, inactive: 1 - childActiveGivenParent.active },
        inactive: { active: childActiveGivenParent.inactive, inactive: 1 - childActiveGivenParent.inactive },
      };
      structure = { parentVariableId, childVariableId, parentPrior, childGivenParent,
        source: { releaseId: release.id, snapshotPointer: "/structure" } };
      executableFactors.push(
        { kind: "potential", variableIds: [parentVariableId], weights: [parentPrior.inactive, parentPrior.active],
          source: { releaseId: release.id, snapshotPointer: "/structure/parentPriorActive" } },
        { kind: "potential", variableIds: [parentVariableId, childVariableId],
          weights: [childGivenParent.inactive.inactive, childGivenParent.inactive.active,
            childGivenParent.active.inactive, childGivenParent.active.active],
          source: { releaseId: release.id, snapshotPointer: "/structure/childActiveGivenParent" } },
      );
      prior = {
        active: parentPrior.active * childGivenParent.active.active + parentPrior.inactive * childGivenParent.inactive.active,
        inactive: parentPrior.active * childGivenParent.active.inactive + parentPrior.inactive * childGivenParent.inactive.inactive,
      };
    } else {
      if (model.priorActive === undefined) {
        throw new KnowledgeWriteError(422, "The released measurement requires a prior or a directed structure.");
      }
      prior = { active: model.priorActive, inactive: 1 - model.priorActive };
      executableFactors.push({ kind: "potential", variableIds: [variableId], weights: [prior.inactive, prior.active],
        source: { releaseId: release.id, snapshotPointer: "/measurement/model/priorActive" } });
    }

    const { positiveLikelihood } = model;
    measurement = {
      variableId,
      operationalizationId: operationalization.id,
      prior,
      likelihood: {
        positive: positiveLikelihood,
        negative: { active: 1 - positiveLikelihood.active, inactive: 1 - positiveLikelihood.inactive },
      },
      source: { releaseId: release.id, snapshotPointer: "/measurement/model" },
    };
    executableFactors.push({ kind: "observation", variableIds: [variableId], operationalizationId: operationalization.id,
      label: operationalization.label,
      weightsByOutcome: { positive: [positiveLikelihood.inactive, positiveLikelihood.active],
        negative: [measurement.likelihood.negative.inactive, measurement.likelihood.negative.active] },
      source: { releaseId: release.id, snapshotPointer: "/measurement/model/positiveLikelihood" } });
  }

  snapshot.binaryFactorGraph?.factors.forEach((factor, index) => {
    const variableIds = factor.scope.map(compileVariable);
    const source = { releaseId: release.id, snapshotPointer: `/binaryFactorGraph/factors/${index}` };
    if (factor.kind === "potential") {
      executableFactors.push({ kind: "potential", variableIds, source, weights: factor.weights });
    } else {
      executableFactors.push({ kind: "observation", variableIds, source, operationalizationId: factor.operationalization.id,
        label: factor.operationalization.label,
        weightsByOutcome: { positive: factor.positiveLikelihood, negative: factor.positiveLikelihood.map((weight) => 1 - weight) } });
    }
  });
  const binaryFactorGraph = executableFactors.length ? {
    variableIds: [...new Set(executableFactors.flatMap((factor) => factor.variableIds))], factors: executableFactors,
  } : undefined;
  const mode = snapshot.binaryFactorGraph ? "binary-factor-graph" : structure ? "directed-binary-and-measurement" :
    measurement ? "structural-and-measurement" : "structural-only";
  return {
    compiler: { version: 1, mode },
    release: compiledReleaseReference(release),
    variables: [...variables.values()],
    factors,
    ...(measurement && { measurement }),
    ...(structure && { structure }),
    ...(binaryFactorGraph && { binaryFactorGraph }),
  };
}
