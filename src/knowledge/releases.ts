import "server-only";

import type { PoolClient } from "pg";
import { prepareBinaryFactorGraph } from "./binary-factor-release";
import { compiledReleaseReference } from "./compiler";
import { compileCompositionJoint } from "./composition-joint";
import { CompositionCompatibilityError, withCompositionDiagnostic } from "./composition-diagnostics";
import { prepareStructuralEvidence } from "./dataset-evidence";
import { prepareGaussianPoisson, readGaussianPoisson } from "./gaussian-poisson-composition";
import { getMappingCalibration, type CalibrationEndpoint } from "./mapping-calibration-store";
import { queryKnowledgeGraph } from "./graph";
import type { Graph } from "./graph-types";
import { readHoldoutRegistration } from "./holdout-registration";
import { prepareReleasedMeasurement } from "./measurement-records";
import { prepareReleaseEvidence, prepareReleaseMeasurements } from "./measurement-models";
import { assembleComposition, readCompositionManifest } from "./model-composition";
import { compositionEvidenceCoverageVersion, type CompositionEvidenceCoverageVersion, type CompositionManifest,
  type PublishedComposition } from "./model-composition-types";
import { preparePoissonRelease } from "./poisson-release";
import type { ReleasePin, ReleaseSummary, ReleaseValidation, ScientificRelease } from "./release-types";
import { prepareStructuralRelease } from "./structural-models";
import type { Provenance } from "./write-handler";
import { KnowledgeWriteError, object, revision, slug, string } from "./write-input";

type Reader = Pick<PoolClient, "query">;

export function releaseScope(input: Record<string, unknown>) {
  return { domain: slug(input, "domain"), framework: slug(input, "framework") };
}

export function releaseCandidate(input: Record<string, unknown>) {
  return { ...releaseScope(input), revision: revision(input, "revision") };
}

export async function candidateGraph(client: Reader, candidate: ReturnType<typeof releaseCandidate>) {
  const graph = await queryKnowledgeGraph(client, candidate.domain, candidate.framework, candidate.revision);
  if (!graph) throw new KnowledgeWriteError(404, "Sealed framework revision was not found.");
  return graph;
}

export async function validateRelease(client: Reader, graph: Graph): Promise<ReleaseValidation> {
  const issues: string[] = [];
  const entities = new Map(graph.entities.map((entity) => [entity.id, entity]));
  const claims = new Map(graph.claims.map((claim) => [claim.id, claim]));
  const participants = new Set(graph.claimEntities.map((edge) => edge.claimId));
  if (!graph.entities.some(({ kind }) => kind === "problem")) {
    issues.push("Select at least one definition of a problem.");
  }
  if (!graph.claims.some(({ status, membershipRole }) => status === "hypothesized" &&
      (membershipRole === "proposes" || membershipRole === "adopts"))) {
    issues.push("Select at least one hypothesized claim that the framework proposes or adopts.");
  }
  if (graph.claims.some(({ id, sourceFramework }) => !sourceFramework && !participants.has(id))) {
    issues.push("Every selected claim must identify at least one participant.");
  }
  if (graph.claimEntities.some((edge) => claims.get(edge.claimId)?.revision !== edge.claimRevision ||
      entities.get(edge.entityId)?.kind !== edge.role)) {
    issues.push("A claim participant cannot be resolved to the selected revisions.");
  }
  if (graph.claimLinks.some((edge) => claims.get(edge.fromClaimId)?.revision !== edge.fromClaimRevision ||
      claims.get(edge.toClaimId)?.revision !== edge.toClaimRevision)) {
    issues.push("A claim link cannot be resolved to the selected revisions.");
  }
  const retired = await client.query<{ label: string }>(
    "select label from scientific_knowledge.retired_artifact_adoptions($1, $2, $3)",
    [graph.domain.id, graph.framework.id, graph.framework.revision],
  );
  for (const { label } of retired.rows) {
    issues.push(`Retired artifact "${label}" can only be included as a reference.`);
  }
  return {
    rulesVersion: 2,
    valid: issues.length === 0,
    issues,
    counts: { entities: graph.entities.length, claims: graph.claims.length,
      relationships: graph.claimEntities.length + graph.claimLinks.length + (graph.entityRelationships?.length ?? 0) },
  };
}

const summaryColumns = `
  id, domain_id as "domainId", framework_id as "frameworkId", framework_revision as "frameworkRevision",
  version, previous_release_id as "previousReleaseId", title, published_at as "publishedAt",
  (jsonb_build_object('author', author, 'source', source, 'rationale', rationale)
    || jsonb_strip_nulls(jsonb_build_object('contributorId', contributor_id))) as provenance,
  snapshot_format as "snapshotFormat", snapshot_sha256 as "snapshotSha256"
`;

export async function resolveComposition(client: Reader, manifest: CompositionManifest, evidenceCoverageVersion?: CompositionEvidenceCoverageVersion) {
  if (manifest.mappings.filter(({ coefficientUncertainty }) => coefficientUncertainty).length > 1) {
    throw new CompositionCompatibilityError({ category: "mathematical", code: "coefficient-uncertainty-limit", path: "/composition/mappings" },
      "Enable coefficient uncertainty for at most one calibrated mapping per composition.");
  }
  const releases = await Promise.all(manifest.components.map(({ release }, index) =>
    getCompositionConstituent(client, release.id, `/composition/components/${index}/release`)));
  const compiled = assembleComposition(manifest, releases, evidenceCoverageVersion);
  const pins = new Map(manifest.components.map(({ release }) => [release.id, release]));
  const matchesEndpoint = ({ release, entityId }: CalibrationEndpoint, endpoint: { releaseId: string; entityId: string }) =>
    release.id === endpoint.releaseId && release.snapshotSha256 === pins.get(endpoint.releaseId)?.snapshotSha256 &&
      entityId === endpoint.entityId;
  const calibrations = await Promise.all(manifest.mappings.map(async (mapping, index) => {
    function reject(code: string, message: string, status = 422): never {
      throw new CompositionCompatibilityError({ category: "calibration", code, path: `/composition/mappings/${index}/calibration` },
        message, status);
    }
    if (!mapping.calibration) {
      if (mapping.coefficientUncertainty) {
        reject("missing-calibration", "Coefficient uncertainty requires a pinned method-version-2 affine fit.");
      }
      return undefined;
    }
    if (!("unitMapping" in mapping.compatibility) || mapping.compatibility.unitMapping !== "affine") {
      reject("calibration-requires-affine", "A fitted calibration requires an affine mapping.");
    }
    const { id, version, snapshot } = await getMappingCalibration(client, mapping.calibration).catch((error: unknown) => {
      if (error instanceof KnowledgeWriteError && error.status === 404) reject("calibration-not-found", error.message, error.status);
      throw error;
    });
    const { estimates, diagnostics, method } = snapshot;
    const { offset, scale, noiseVariance } = mapping.transformation;
    if (!matchesEndpoint(snapshot.source, mapping.source) || !matchesEndpoint(snapshot.target, mapping.target) ||
        offset !== estimates.offset || scale !== estimates.scale || noiseVariance !== estimates.noiseVariance) {
      reject("calibration-mismatch", "The mapping endpoints and transformation must match the pinned calibration version.");
    }
    const calibration = { id, version, method, standardErrors: estimates.standardErrors,
      residualDegreesOfFreedom: estimates.residualDegreesOfFreedom, diagnostics };
    if (!mapping.coefficientUncertainty) return { calibration };
    if (method.version !== 2 || !("offsetScaleCovariance" in estimates)) {
      reject("unsupported-calibration-method", "Coefficient uncertainty requires a pinned method-version-2 affine fit.");
    }
    const size = snapshot.training.length;
    const trainingSourceMean = snapshot.training.reduce((sum, { source }) => sum + source.observation.value / size, 0);
    // Centering at the training mean diagonalizes the OLS offset/slope covariance.
    return { calibration, coefficientUncertainty: {
      trainingSourceMean, centeredOffsetVariance: noiseVariance / size, slopeSd: estimates.standardErrors.scale,
    } };
  }));
  const factors = compiled.factors.map((factor) => {
    const resolved = factor.mappingIndex === undefined ? undefined : calibrations[factor.mappingIndex];
    return { ...factor, calibration: resolved?.calibration, coefficientUncertainty: resolved?.coefficientUncertainty };
  });
  const joint = withCompositionDiagnostic({ category: "mathematical", code: "invalid-coefficient-mixture", path: "/composition/mappings" },
    () => compileCompositionJoint(factors, { plugInJoint: compiled.joint }));
  return { ...compiled, factors, ...joint };
}

export async function prepareReleaseComposition(client: Reader, input: Record<string, unknown>): Promise<PublishedComposition | undefined> {
  if (input.composition === undefined) return undefined;
  if (["structuralModel", "poissonModel", "gaussianMeasurement", "gaussianMeasurements", "measurementModels", "structuralEvidenceIds", "trainingEvidenceIds",
    "binaryFactorGraph", "measurement", "structure"].some((key) => input[key] !== undefined)) {
    throw new CompositionCompatibilityError({ category: "manifest", code: "conflicting-model-inputs", path: "/composition" },
      "Publish a composition with its constituent models and their pinned measurements and evidence.", 400);
  }
  const composition = withCompositionDiagnostic({ category: "manifest", code: "invalid-manifest", path: "/composition" },
    () => object(input.composition));
  if (composition.version === 5) {
    const manifest = withCompositionDiagnostic({ category: "manifest", code: "invalid-manifest", path: "/composition" },
      () => readGaussianPoisson(composition));
    return prepareGaussianPoisson(client, manifest);
  }
  const manifest = readCompositionManifest(composition);
  const evidenceCoverageVersion = compositionEvidenceCoverageVersion;
  const { validation } = await resolveComposition(client, manifest, evidenceCoverageVersion);
  return { ...manifest, evidenceCoverageVersion, validation };
}

export async function compilePublishedComposition(client: Reader, release: ScientificRelease) {
  const manifest = release.snapshot.composition;
  if (!manifest || (manifest.version !== 1 && manifest.version !== 2 && manifest.version !== 3 && manifest.version !== 4) ||
      !release.validation.valid || release.snapshotFormat !== 1) {
    throw new KnowledgeWriteError(422, "Use a validated release with a supported composition manifest.");
  }
  const { components, variables, factors, joint, evidence, mixture } = await resolveComposition(client, manifest, manifest.evidenceCoverageVersion);
  const model = {
    compiler: { mode: "composed-linear-gaussian", version: 1 } as const,
    release: compiledReleaseReference(release),
    composition: manifest,
    components: components.map(({ release, domainId, model, gaussianMeasurements, ordinalMeasurements }) => ({
      release, domainId, model, gaussianMeasurements, ...(ordinalMeasurements && { ordinalMeasurements }),
    })),
    variables,
    factors: factors.map(({ mappingIndex, ...factor }) => ({
      ...factor,
      ...(mappingIndex !== undefined && { mappingSource: {
        releaseId: release.id, snapshotPointer: `/composition/mappings/${mappingIndex}`,
      } }),
    })),
    joint,
    evidence,
  };
  return { model, mixture };
}

export async function prepareBinaryRelease(
  client: Reader, graph: Graph, input: Record<string, unknown>,
): Promise<Pick<ScientificRelease["snapshot"], "binaryFactorGraph" | "measurement" | "structure">> {
  if (input.structure !== undefined && input.measurement === undefined) {
    throw new KnowledgeWriteError(400, "A directed binary structure requires a measurement on its child construct.");
  }
  if (input.binaryFactorGraph !== undefined && input.measurement !== undefined) {
    throw new KnowledgeWriteError(400, "Choose either a binary factor graph or measurement shorthand for the release.");
  }
  if (input.binaryFactorGraph !== undefined) {
    return { binaryFactorGraph: await prepareBinaryFactorGraph(client, graph, input.binaryFactorGraph) };
  }
  if (input.measurement !== undefined) {
    return prepareReleasedMeasurement(client, graph, input.measurement, input.structure);
  }
  return {};
}

export async function publishRelease(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  const graph = await candidateGraph(client, releaseCandidate(input));
  const title = string(input, "title", 250);
  const validation = await validateRelease(client, graph);
  if (!validation.valid) {
    throw new KnowledgeWriteError(422, validation.issues.join(" "));
  }
  const composition = await prepareReleaseComposition(client, input);
  const poissonModel = await preparePoissonRelease(client, graph, input);
  const structuralModel = await prepareStructuralRelease(client, graph, input);
  const measurements = await prepareReleaseMeasurements(client, graph, structuralModel, input);
  const structuralEvidence = await prepareReleaseEvidence(client, structuralModel, input.structuralEvidenceIds, measurements);
  // Model-fitting evidence is provenance. It is never passed to the structural conditioning backend as likelihood evidence.
  const trainingEvidence = await prepareStructuralEvidence(client, structuralModel, input.trainingEvidenceIds);
  const binary = await prepareBinaryRelease(client, graph, input);
  const snapshot: ScientificRelease["snapshot"] = { ...graph, ...measurements, ...binary };
  if (input.holdoutRegistration !== undefined) {
    if (!structuralModel || composition || poissonModel || measurements.ordinalMeasurement || measurements.ordinalMeasurements ||
        (!measurements.gaussianMeasurement && !measurements.gaussianMeasurements?.length)) {
      throw new KnowledgeWriteError(422, "A holdout registration requires a standalone linear-Gaussian release with Gaussian measurements.");
    }
    const registration = readHoldoutRegistration(input.holdoutRegistration);
    const cutoff = registration.forecastCutoff;
    if (structuralEvidence?.some(({ observation: { coverage, collectionPeriod } }) =>
      !coverage || coverage.referencePeriod.end > cutoff || (collectionPeriod?.end ?? cutoff) > cutoff)) {
      throw new KnowledgeWriteError(422, "Only conditioning evidence available by the registered cutoff may be included in the frozen release.");
    }
    snapshot.holdoutRegistration = registration;
  }
  if (composition) snapshot.composition = composition;
  if (structuralModel) snapshot.structuralModel = structuralModel;
  if (poissonModel) snapshot.poissonModel = poissonModel;
  if (structuralEvidence) snapshot.structuralEvidence = structuralEvidence;
  if (trainingEvidence) snapshot.trainingEvidence = trainingEvidence;

  const { id: domainId } = graph.domain;
  const { id: frameworkId, revision: frameworkRevision } = graph.framework;
  // Serialize publications in this framework. The database also enforces unique
  // release numbers, exact composition references, and same-framework lineage.
  await lockReleasePublications(client, frameworkId);
  const history = await client.query<{ id: string; version: number; frameworkRevision: number }>(
    `select id, version, framework_revision as "frameworkRevision"
     from scientific_knowledge.releases
     where (domain_id, framework_id) = ($1, $2) order by version desc limit 1`,
    [domainId, frameworkId],
  );
  const previous = history.rows[0];
  if (previous && frameworkRevision <= previous.frameworkRevision) {
    throw new KnowledgeWriteError(409, "Choose a framework revision newer than the latest published release.");
  }

  const result = await client.query<ScientificRelease>(
    `insert into scientific_knowledge.releases
       (domain_id, framework_id, framework_revision, version, previous_release_id, title, published_at,
        author, source, rationale, snapshot, validation, contributor_id)
     values ($1, $2, $3, $4, $5, $6, clock_timestamp(), $7, $8, $9, $10::jsonb, $11::jsonb, $12)
     returning ${summaryColumns}, snapshot, validation`,
    [domainId, frameworkId, frameworkRevision, (previous?.version ?? 0) + 1, previous?.id ?? null, title,
      provenance.author, provenance.source, provenance.rationale, JSON.stringify(snapshot), JSON.stringify(validation),
      provenance.contributorId ?? null],
  );
  return result.rows[0];
}

export function lockReleasePublications(client: Reader, frameworkId: string) {
  return client.query("select pg_advisory_xact_lock(hashtextextended('knowledge-release:' || $1, 0))", [frameworkId]);
}

export async function listReleases(client: Reader, scope: ReturnType<typeof releaseScope>) {
  const result = await client.query<ReleaseSummary>(
    `select ${summaryColumns} from scientific_knowledge.releases
     where framework_id = (
       select frameworks.id from scientific_knowledge.frameworks as frameworks
       join scientific_knowledge.domains as domains on domains.id = frameworks.domain_id
       where domains.slug = $1 and frameworks.slug = $2
     ) order by version desc`,
    [scope.domain, scope.framework],
  );
  return result.rows;
}

export async function getRelease(client: Reader, id: string) {
  const result = await client.query<ScientificRelease>(
    `select ${summaryColumns}, snapshot, validation from scientific_knowledge.releases where id = $1`,
    [id],
  );
  if (!result.rows[0]) throw new KnowledgeWriteError(404, "Scientific release was not found.");
  return result.rows[0];
}

export async function getPinnedRelease(client: Reader, pin: ReleasePin) {
  const release = await getRelease(client, pin.id);
  if (release.snapshotSha256 !== pin.snapshotSha256) {
    throw new KnowledgeWriteError(422, "The pinned release snapshot fingerprint does not match.");
  }
  return release;
}

export async function getCompositionConstituent(client: Reader, id: string, path: string) {
  try {
    return await getRelease(client, id);
  } catch (error) {
    if (error instanceof KnowledgeWriteError && error.status === 404) {
      throw new CompositionCompatibilityError({ category: "pin", code: "release-not-found", path }, error.message, error.status);
    }
    throw error;
  }
}

export async function readReleaseSummaries(client: Reader, ids: string[]) {
  if (!ids.length) return [];
  const { rows } = await client.query<ReleaseSummary>(
    `select ${summaryColumns} from scientific_knowledge.releases where id = any($1::uuid[]) order by id`, [ids]);
  return rows;
}
