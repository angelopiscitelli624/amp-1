import { readReleasePin } from "./comparison-inputs";
import { compileLinearGaussian } from "./compiler";
import { CompositionCompatibilityError, withCompositionDiagnostic } from "./composition-diagnostics";
import { gaussianMeasurementVariableId } from "./inference-engine";
import { completeMeasurementCoverageIssue, findGaussianMeasurement } from "./gaussian-observations";
import { equationVariableKey, structuralVariableKey, linearGaussianMoments, linearGaussianVariableLimit } from "./linear-gaussian";
import type { CheckedCompositionManifest, CompositionEvidenceCoverageVersion, CompositionManifest, PublishedGaussianComposition } from "./model-composition-types";
import { resolveMixedMeasurement } from "./mixed-measurements";
import type { ScientificRelease } from "./release-types";
import { readReferencePeriod, readMappingContract, readScopedMappingContract, validateMappingContract } from "./variable-contract";
import { KnowledgeWriteError, checkFields, choice, finiteNumber, list, object, revision, string, uuid } from "./write-input";

function periodVariable(input: Record<string, unknown>, releaseId: string) {
  const entityId = uuid(input, "entityId");
  const label = `Reference period for ${releaseId}/${entityId}`;
  if (!input.referencePeriod) throw new KnowledgeWriteError(400, `${label} is required.`);
  return { entityId, referencePeriod: readReferencePeriod(input.referencePeriod, label) };
}

function readPeriodEndpoint(value: unknown) {
  const input = object(value);
  checkFields(input, ["releaseId", "entityId", "referencePeriod"], "Indexed endpoint");
  const releaseId = uuid(input, "releaseId");
  return { releaseId, ...periodVariable(input, releaseId) };
}

export function readCompositionVariable(value: unknown, indexed = false) {
  if (indexed) return readPeriodEndpoint(value);
  const input = object(value);
  checkFields(input, ["releaseId", "entityId"], "Composition variable");
  return { releaseId: uuid(input, "releaseId"), entityId: uuid(input, "entityId") };
}

function readMapping<Contract, Endpoint>(input: Record<string, unknown>, readContract: (input: Record<string, unknown>) => Contract,
  readEndpoint: (value: unknown) => Endpoint) {
  checkFields(input, ["source", "target", "transformation", "compatibility", "calibration", "coefficientUncertainty"], "Composition mapping");
  const transform = object(input.transformation);
  checkFields(transform, ["scale", "offset", "noiseVariance"], "Affine transformation");
  const scale = finiteNumber(transform, "scale");
  const noiseVariance = finiteNumber(transform, "noiseVariance");
  if (scale === 0 || noiseVariance < 0) {
    throw new KnowledgeWriteError(400, "A mapping requires nonzero scale and nonnegative noise variance.");
  }
  const compatibility = object(input.compatibility);
  const calibration = input.calibration === undefined ? undefined : object(input.calibration);
  if (calibration) checkFields(calibration, ["id", "version"], "Mapping calibration pin");
  return {
    source: readEndpoint(input.source),
    target: readEndpoint(input.target),
    transformation: { scale, offset: finiteNumber(transform, "offset"), noiseVariance },
    ...(calibration && { calibration: { id: uuid(calibration, "id"), version: revision(calibration, "version") } }),
    ...(input.coefficientUncertainty !== undefined && {
      coefficientUncertainty: choice(input, "coefficientUncertainty", ["gaussian-quadrature-v1"] as const),
    }),
    compatibility: {
      semanticCorrespondence: string(compatibility, "semanticCorrespondence"),
      ...readContract(compatibility),
      interpretation: string(compatibility, "interpretation"),
    },
  };
}

export function readCompositionManifest(value: unknown): CheckedCompositionManifest {
  return withCompositionDiagnostic({ category: "manifest", code: "invalid-manifest", path: "/composition" },
    () => parseCompositionManifest(value));
}

function parseCompositionManifest(value: unknown): CheckedCompositionManifest {
  const input = object(value);
  checkFields(input, ["version", "components", "mappings", "assumptions"], "Composition");
  if (input.version !== 2 && input.version !== 3 && input.version !== 4) {
    throw new KnowledgeWriteError(400, "New compositions require manifest version 2, 3 or 4 and pinned variable contracts.");
  }
  function readComponents<T>(field: string, readSelection: (entry: Record<string, unknown>, pin: ReturnType<typeof readReleasePin>) => T) {
    const components = list(input, "components", (entry) => {
      checkFields(entry, ["release", field], "Composition component");
      const release = object(entry.release);
      checkFields(release, ["id", "snapshotSha256"], "Release pin");
      const pin = readReleasePin(release);
      return { release: pin, ...readSelection(entry, pin) };
    });
    if (components.length < 2 || components.length > 8 || new Set(components.map(({ release }) => release.id)).size !== components.length) {
      throw new KnowledgeWriteError(400, "Pin two to eight distinct component releases.");
    }
    return components;
  }
  if (!Array.isArray(input.mappings) || !input.mappings.length || input.mappings.length > linearGaussianVariableLimit) {
    throw new KnowledgeWriteError(400, "Supply one to 64 explicit variable mappings.");
  }
  const assumptions = string(input, "assumptions");
  if (input.version === 4) {
    const components = readComponents("variables", (entry, release) => {
      const variables = list(entry, "variables", (variable) => {
        checkFields(variable, ["entityId", "referencePeriod"], "Time-indexed variable");
        return periodVariable(variable, release.id);
      });
      if (!variables.length || variables.length > linearGaussianVariableLimit ||
          new Set(variables.map(structuralVariableKey)).size !== variables.length) {
        throw new KnowledgeWriteError(400, "Select one to 64 distinct period-specific variables per component.");
      }
      return { variables };
    });
    return { version: 4, components, assumptions, mappings: list(input, "mappings", (entry) =>
      readMapping(entry, readMappingContract, readPeriodEndpoint)) };
  }
  const components = readComponents("variableIds", (entry) => {
    if (!Array.isArray(entry.variableIds) || !entry.variableIds.length || entry.variableIds.length > linearGaussianVariableLimit) {
      throw new KnowledgeWriteError(400, "Select the component's variable IDs.");
    }
    const variableIds = entry.variableIds.map((id) => uuid({ id }, "id"));
    if (new Set(variableIds).size !== variableIds.length) {
      throw new KnowledgeWriteError(400, "Select each component variable once.");
    }
    return { variableIds };
  });
  return input.version === 2
    ? { version: 2, components, assumptions, mappings: list(input, "mappings", (entry) => readMapping(entry, readMappingContract, readCompositionVariable)) }
    : { version: 3, components, assumptions, mappings: list(input, "mappings", (entry) => readMapping(entry, readScopedMappingContract, readCompositionVariable)) };
}

function constituentFamily(snapshot: ScientificRelease["snapshot"]) {
  if (snapshot.composition) return snapshot.composition.version === 5 ? "gaussian-poisson-prediction" : "composed-linear-gaussian";
  if (snapshot.poissonModel) return snapshot.poissonModel.kind;
  if (snapshot.structuralModel) return snapshot.structuralModel.specification.kind;
  if (snapshot.binaryFactorGraph) return "binary-factor-graph";
  return snapshot.structure?.kind ?? "no declared structural model";
}

export function assembleComposition(manifest: CompositionManifest, releases: ScientificRelease[], evidenceCoverageVersion?: CompositionEvidenceCoverageVersion) {
  const constituents = manifest.components.map((component, index) => {
    const release = releases[index];
    if (release?.id !== component.release.id || release.snapshotSha256 !== component.release.snapshotSha256) {
      throw new CompositionCompatibilityError({ category: "pin", code: "fingerprint-mismatch", path: `/composition/components/${index}/release` },
        "A constituent release does not match its pinned fingerprint.");
    }
    return { component, release, family: constituentFamily(release.snapshot) };
  });
  if (constituents.some(({ family }) => family !== "linear-gaussian")) {
    const families = constituents.map(({ release, family }) => `${release.id} (${family})`);
    throw new CompositionCompatibilityError({ category: "mathematical", code: "unsupported-joint-family", path: "/composition/components" },
      "Mathematical incompatibility: joint execution requires linear-gaussian structural models for all constituents. " +
      `Pinned releases: ${families.join(", ")}.`);
  }
  const indexing = manifest.version === 4 ? { timeIndexed: true as const } : {};
  const components = constituents.map(({ component, release }, index) => {
    const path = `/composition/components/${index}`;
    const compiled = compileLinearGaussian(release);
    const specification = compiled.structuralModel.specification;
    if (manifest.version === 4) {
      if (specification.populationIndexed || !specification.timeIndexed) {
        throw new CompositionCompatibilityError({ category: "scope", code: "unsupported-component-index", path },
          `Scope mismatch for ${release.id}: version 4 requires time-indexed variables without population indexing.`);
      }
    } else if (specification.timeIndexed || specification.populationIndexed) {
      throw new CompositionCompatibilityError({ category: "scope", code: "unsupported-component-index", path },
        "Composition mappings require constituent releases with entity-only variable IDs.");
    }
    const selected = new Set("variables" in component ? component.variables.map(structuralVariableKey) : component.variableIds);
    const factors = compiled.structuralModel.specification.equations.flatMap((equation, position) =>
      selected.has(equationVariableKey(equation, indexing)) ? [{ equation, source: {
        releaseId: release.id, snapshotPointer: `/structuralModel/specification/equations/${position}`,
      } }] : []);
    if (manifest.version === 4) {
      const resolved = new Set(factors.map(({ equation }) => equationVariableKey(equation, indexing)));
      for (const key of selected) {
        if (!resolved.has(key)) throw new CompositionCompatibilityError({ category: "scope", code: "source-equation-required", path: `${path}/variables` },
          `Scope mismatch: ${release.id}/${key} has no released equation.`);
      }
    }
    if (factors.length !== selected.size || factors.some(({ equation }) =>
      equation.parents.some((parent) => !selected.has(structuralVariableKey(parent))))) {
      throw new CompositionCompatibilityError({ category: "mathematical", code: "incomplete-equation-selection", path },
        "Each component must select released equations and all their parent variables.");
    }
    const gaussianMeasurements = (compiled.gaussianMeasurements ?? (compiled.gaussianMeasurement ? [compiled.gaussianMeasurement] : []))
      .filter((channel) => selected.has(gaussianMeasurementVariableId(channel)));
    const scopedVariables = new Set(factors.filter(({ equation }) => equation.contract).map(({ equation }) => equationVariableKey(equation, indexing)));
    const evidenceMeasurements = gaussianMeasurements.filter((channel) =>
      evidenceCoverageVersion === undefined || Boolean(channel.coverage) || !scopedVariables.has(gaussianMeasurementVariableId(channel)));
    const ordinalMeasurements = (compiled.ordinalMeasurements ?? (compiled.ordinalMeasurement ? [compiled.ordinalMeasurement] : []))
      .filter((channel) => selected.has(gaussianMeasurementVariableId(channel)) && (Boolean(channel.coverage) || !scopedVariables.has(gaussianMeasurementVariableId(channel))));
    const evidence = (compiled.structuralEvidence ?? []).filter((record) => {
      if (evidenceCoverageVersion === 2) {
        const match = resolveMixedMeasurement(gaussianMeasurements, ordinalMeasurements, record);
        return Boolean(match.kind && match.channel.source.measurementModel && !completeMeasurementCoverageIssue(match.channel, record));
      }
      return ordinalMeasurements.length ? resolveMixedMeasurement(evidenceMeasurements, ordinalMeasurements, record).kind :
        findGaussianMeasurement({ gaussianMeasurements: evidenceMeasurements }, record);
    });
    return {
      release: compiled.release,
      domainId: release.domainId,
      model: { id: compiled.structuralModel.id, revision: compiled.structuralModel.revision, source: compiled.source },
      variables: compiled.variables.filter(({ variableId, source }) => selected.has(variableId ?? source.entityId)),
      factors, gaussianMeasurements, evidence,
      ...(ordinalMeasurements.length > 0 && { ordinalMeasurements }),
    };
  });
  const domainCount = new Set(components.map(({ domainId }) => domainId)).size;
  if (domainCount !== components.length) throw new CompositionCompatibilityError({
    category: "mathematical", code: "same-domain", path: "/composition/components",
  }, "Select one component per scientific domain.");
  const variables = components.flatMap((component) => component.variables);
  const byVariable = new Map(variables.map((variable) => [variable.variableId ?? variable.source.entityId, variable.source]));
  if (byVariable.size !== variables.length) throw new CompositionCompatibilityError({
    category: "mathematical", code: "duplicate-variable", path: "/composition/components",
  }, "Each composed variable must have a distinct identity.");
  const contracts = new Map(components.flatMap(({ factors }) =>
    factors.map(({ equation }) => [equationVariableKey(equation, indexing), equation.contract] as const)));
  const mappings = new Map<string, { mapping: CompositionManifest["mappings"][number]; index: number }>();
  for (const [index, mapping] of manifest.mappings.entries()) {
    const path = `/composition/mappings/${index}`;
    const { source, target } = mapping;
    const sourceKey = structuralVariableKey(source);
    const targetKey = structuralVariableKey(target);
    if (manifest.version === 4) {
      for (const [side, endpoint] of Object.entries({ source, target })) {
        const key = structuralVariableKey(endpoint);
        if (byVariable.get(key)?.releaseId !== endpoint.releaseId) {
          throw new CompositionCompatibilityError({ category: "scope", code: "unselected-endpoint", path: `${path}/${side}` },
            `Scope mismatch: mapping ${index + 1} endpoint ${endpoint.releaseId}/${key} is not selected.`);
        }
      }
      if (source.referencePeriod?.start !== target.referencePeriod?.start || source.referencePeriod?.end !== target.referencePeriod?.end) {
        throw new CompositionCompatibilityError({ category: "scope", code: "period-mismatch", path },
          `Scope mismatch: mapping ${index + 1} must connect the same reference period (${sourceKey} to ${targetKey}).`);
      }
      if (mapping.calibration) throw new CompositionCompatibilityError({
        category: "calibration", code: "indexed-calibration-required", path: `${path}/calibration`,
      }, "Indexed mappings require period-specific calibration pins; entity-only fits are unsupported.");
    }
    if (source.releaseId === target.releaseId || byVariable.get(sourceKey)?.releaseId !== source.releaseId ||
        byVariable.get(targetKey)?.releaseId !== target.releaseId) {
      throw new CompositionCompatibilityError({ category: "mathematical", code: "incompatible-mapping-endpoints", path },
        "Each mapping must connect selected variables from two different constituent releases.");
    }
    if (mappings.has(targetKey)) throw new CompositionCompatibilityError({
      category: "mathematical", code: "duplicate-target", path: `${path}/target`,
    }, "Each mapped input may have only one source.");
    if (manifest.version !== 1) {
      validateMappingContract(manifest.mappings[index].compatibility, contracts.get(sourceKey), contracts.get(targetKey),
        mapping.transformation, index + 1);
    }
    mappings.set(targetKey, { mapping, index });
  }
  const factors = components.flatMap(({ factors }) => factors.map((factor) => {
    const linked = mappings.get(equationVariableKey(factor.equation, indexing));
    if (!linked) return { ...factor, mappingIndex: undefined };
    if (factor.equation.parents.length) throw new CompositionCompatibilityError({
      category: "mathematical", code: "target-requires-root", path: `/composition/mappings/${linked.index}/target`,
    }, "A mapped input must be a root equation in its release.");
    const { scale, offset, noiseVariance } = linked.mapping.transformation;
    return { ...factor, mappingIndex: linked.index, equation: {
      variable: factor.equation.variable, intercept: offset, noiseVariance,
      parents: [{ entityId: linked.mapping.source.entityId, coefficient: scale,
        ...(linked.mapping.source.referencePeriod && { referencePeriod: linked.mapping.source.referencePeriod }) }],
      ...(factor.equation.contract && { contract: factor.equation.contract }),
      ...(factor.equation.referencePeriod && { referencePeriod: factor.equation.referencePeriod }),
    } };
  }));
  const joint = withCompositionDiagnostic({ category: "mathematical", code: "invalid-joint-equations", path: "/composition/mappings" },
    () => linearGaussianMoments(factors.map(({ equation }) => equation), undefined, indexing));
  const evidence = components.flatMap((component) => component.evidence);
  const validation: PublishedGaussianComposition["validation"] = {
    version: manifest.version, domainCount, variableCount: variables.length, mappingCount: mappings.size, evidenceCount: evidence.length,
  };
  return { components, variables, factors, joint, evidence, validation };
}
