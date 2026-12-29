import { readEntityDefinitionReference } from "./definition-reference";
import { CompositionCompatibilityError, type CompositionDiagnostic } from "./composition-diagnostics";
import type { EntityDefinitionReference } from "./ontology-types";
import { KnowledgeWriteError, checkFields, choice, object, slug, string } from "./write-input";

const units = {
  percent: { dimension: "ratio", factor: 0.01 },
  fraction: { dimension: "ratio", factor: 1 },
  index: { dimension: "index", factor: 1 },
  count: { dimension: "count", factor: 1 },
  usd: { dimension: "currency", factor: 1 },
} as const;
type VariableUnit = keyof typeof units;
const unitCodes = Object.keys(units) as VariableUnit[];
const temporalResolutions = ["annual", "quarterly", "monthly", "weekly", "daily"] as const;

type GeographicTemporalScope = {
  geography: { namespace: string; code: string };
  temporalResolution: typeof temporalResolutions[number];
};

type VariableScope = GeographicTemporalScope & { population: EntityDefinitionReference };
export type VariableContract = VariableScope & { unit: VariableUnit };
export type ReferencePeriod = { start: string; end: string };
export type ObservationCoverage = VariableScope & { referencePeriod: ReferencePeriod };
export type CoverageProvenance = { source: string; rationale: string };
export type MeasurementCoverage = {
  version: 1;
  target: ObservationCoverage;
  mapping?: CoverageProvenance & { sourceCoverage: ObservationCoverage };
  unverified?: CoverageProvenance & { evidenceIds: string[] };
};
type MappingUnits = {
  sourceUnit: VariableUnit;
  targetUnit: VariableUnit;
  unitMapping: "conversion" | "affine";
};
export type MappingContract = VariableScope & MappingUnits;
export type ScopedMappingContract = MappingUnits & Pick<VariableScope, "population"> & {
  sourceScope: GeographicTemporalScope;
  targetScope: GeographicTemporalScope;
  geographyMapping?: CoverageProvenance;
  temporalMapping?: CoverageProvenance;
};

export function readPopulation(value: unknown) {
  const population = object(value);
  checkFields(population, ["entityId", "definitionId", "revision"], "Population pin");
  return readEntityDefinitionReference(population);
}

function readGeographicTemporalScope(input: Record<string, unknown>): GeographicTemporalScope {
  const geography = object(input.geography);
  checkFields(geography, ["namespace", "code"], "Geographic identifier");
  const code = string(geography, "code", 100);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(code)) {
    throw new KnowledgeWriteError(400, "Use an identifier code for the geography.");
  }
  return {
    geography: { namespace: slug(geography, "namespace"), code },
    temporalResolution: choice(input, "temporalResolution", temporalResolutions),
  };
}

export function readVariableContract(value: unknown): VariableContract {
  const input = object(value);
  checkFields(input, ["unit", "population", "geography", "temporalResolution"], "Variable contract");
  return { unit: choice(input, "unit", unitCodes), population: readPopulation(input.population), ...readGeographicTemporalScope(input) };
}

export function readReferencePeriod(value: unknown, label = "Reference period"): ReferencePeriod {
  const input = object(value);
  checkFields(input, ["start", "end"], label);
  const start = string(input, "start", 10);
  const end = string(input, "end", 10);
  if ([start, end].some((date) => !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) || start > end) {
    throw new KnowledgeWriteError(400, `${label} must have ordered, valid YYYY-MM-DD dates.`);
  }
  return { start, end };
}

export function readObservationCoverage(value: unknown): ObservationCoverage {
  const input = object(value);
  checkFields(input, ["population", "geography", "temporalResolution", "referencePeriod"], "Observation coverage");
  return { population: readPopulation(input.population), ...readGeographicTemporalScope(input),
    referencePeriod: readReferencePeriod(input.referencePeriod) };
}

function readMappingUnits(input: Record<string, unknown>): MappingUnits {
  return {
    sourceUnit: choice(input, "sourceUnit", unitCodes),
    targetUnit: choice(input, "targetUnit", unitCodes),
    unitMapping: choice(input, "unitMapping", ["conversion", "affine"]),
  };
}

export function readMappingContract(input: Record<string, unknown>): MappingContract {
  checkFields(input, ["semanticCorrespondence", "interpretation", "sourceUnit", "targetUnit", "unitMapping", "population",
    "geography", "temporalResolution"], "Mapping compatibility");
  return { ...readMappingUnits(input), population: readPopulation(input.population), ...readGeographicTemporalScope(input) };
}

export function readScopedMappingContract(input: Record<string, unknown>): ScopedMappingContract {
  checkFields(input, ["semanticCorrespondence", "interpretation", "sourceUnit", "targetUnit", "unitMapping", "population",
    "sourceScope", "targetScope", "geographyMapping", "temporalMapping"], "Mapping compatibility");
  function readEndpointScope(value: unknown) {
    const endpoint = object(value);
    checkFields(endpoint, ["geography", "temporalResolution"], "Mapping endpoint scope");
    return readGeographicTemporalScope(endpoint);
  }
  function readProvenance(value: unknown) {
    const provenance = object(value);
    checkFields(provenance, ["source", "rationale"], "Scope mapping provenance");
    return { source: string(provenance, "source", 2000), rationale: string(provenance, "rationale") };
  }
  return {
    ...readMappingUnits(input), population: readPopulation(input.population),
    sourceScope: readEndpointScope(input.sourceScope), targetScope: readEndpointScope(input.targetScope),
    ...(input.geographyMapping !== undefined && { geographyMapping: readProvenance(input.geographyMapping) }),
    ...(input.temporalMapping !== undefined && { temporalMapping: readProvenance(input.temporalMapping) }),
  };
}

function sameGeography(left: GeographicTemporalScope, right: GeographicTemporalScope) {
  return left.geography.namespace === right.geography.namespace && left.geography.code === right.geography.code;
}

export function samePopulation(left: EntityDefinitionReference, right: EntityDefinitionReference) {
  return left.entityId === right.entityId && left.definitionId === right.definitionId && left.revision === right.revision;
}

export function observationCoverageIssue(expected: ObservationCoverage, actual: ObservationCoverage | undefined) {
  return observationCoverageMismatch(expected, actual)?.message;
}

export function observationCoverageMismatch(expected: ObservationCoverage, actual: ObservationCoverage | undefined) {
  if (!actual) return { code: "missing-coverage", message: "has unverified coverage. Supply structured coverage or explicitly authorize this evidence as unverified." };
  if (!samePopulation(actual.population, expected.population)) {
    return { code: "population-mismatch", message: "must match the expected population definition and revision." };
  }
  if (!sameGeography(actual, expected)) return { code: "geography-mismatch", message: "must match the expected geographic scope." };
  if (actual.temporalResolution !== expected.temporalResolution) {
    return { code: "resolution-mismatch", message: "must match the expected temporal resolution." };
  }
  if (actual.referencePeriod.start !== expected.referencePeriod.start || actual.referencePeriod.end !== expected.referencePeriod.end) {
    return { code: "period-mismatch", message: "must match the expected reference period." };
  }
}

export function validateMappingContract(
  declared: MappingContract | ScopedMappingContract, source: VariableContract | undefined, target: VariableContract | undefined,
  { scale, offset, noiseVariance }: { scale: number; offset: number; noiseVariance: number }, mappingNumber: number,
) {
  function reject(category: CompositionDiagnostic["category"], code: string, reason: string): never {
    throw new CompositionCompatibilityError({ category, code, path: `/composition/mappings/${mappingNumber - 1}/compatibility` },
      `Mapping ${mappingNumber} ${reason}`);
  }
  if (!source || !target) reject("semantic", "missing-variable-contract", "requires a variable contract in both pinned releases.");
  if (source.unit !== declared.sourceUnit || target.unit !== declared.targetUnit) {
    reject("semantic", "unit-mismatch", "units must match the pinned source and target units.");
  }
  for (const endpoint of [source, target]) {
    if (!samePopulation(endpoint.population, declared.population)) {
      reject("scope", "population-mismatch", "requires the same exact population definition in both releases.");
    }
  }
  if ("sourceScope" in declared) {
    if (!sameGeography(source, declared.sourceScope) || !sameGeography(target, declared.targetScope)) {
      reject("scope", "geography-mismatch", "geography must match the pinned source and target scopes.");
    }
    if (source.temporalResolution !== declared.sourceScope.temporalResolution ||
        target.temporalResolution !== declared.targetScope.temporalResolution) {
      reject("scope", "resolution-mismatch", "temporal resolution must match the pinned source and target scopes.");
    }
    const geographicChange = !sameGeography(source, target);
    const temporalChange = source.temporalResolution !== target.temporalResolution;
    if (geographicChange !== Boolean(declared.geographyMapping)) {
      reject("scope", "geography-provenance", "requires geography mapping provenance exactly when geography differs.");
    }
    if (temporalChange !== Boolean(declared.temporalMapping)) {
      reject("scope", "resolution-provenance", "requires temporal mapping provenance exactly when temporal resolution differs.");
    }
    if ((geographicChange || temporalChange) && declared.unitMapping !== "affine") {
      reject("mathematical", "scope-transfer-requires-affine", "requires an affine mapping when the geographic or temporal scope changes.");
    }
  } else {
    if (!sameGeography(source, declared) || !sameGeography(target, declared)) {
      reject("scope", "geography-mismatch", "requires the same geography identifier in both releases.");
    }
    if (source.temporalResolution !== declared.temporalResolution || target.temporalResolution !== declared.temporalResolution) {
      reject("scope", "resolution-mismatch", "requires the same temporal resolution in both releases.");
    }
  }
  if (declared.unitMapping === "conversion") {
    const from = units[declared.sourceUnit];
    const to = units[declared.targetUnit];
    if (from.dimension !== to.dimension || scale !== from.factor / to.factor || offset !== 0 || noiseVariance !== 0) {
      reject("mathematical", "invalid-unit-conversion", "requires an exact unit conversion with compatible dimensions, canonical scale, and zero offset and noise.");
    }
  }
}
