import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

const baseUrl = process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://127.0.0.1:3000";
const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ??
  (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const author = process.env.KNOWLEDGE_TEST_EDITOR_NAME ?? "Local development editor";
const provenance = { source: "Write API integration test", rationale: "Exercise historical composition." };

async function send(path, fields, authorized = true) {
  const response = await fetch(new URL(`/api/knowledge/${path}`, baseUrl), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(authorized ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ ...provenance, ...fields }),
    signal: AbortSignal.timeout(20_000),
  });
  return { status: response.status, result: await response.json() };
}

async function post(path, fields, expected = 201, authorized = true) {
  const { status, result } = await send(path, fields, authorized);
  assert.equal(status, expected, JSON.stringify(result));
  return result;
}

async function getGraph(domain, framework, revision) {
  const url = new URL("/api/knowledge/graph", baseUrl);
  url.searchParams.set("domain", domain);
  url.searchParams.set("framework", framework);
  if (revision !== undefined) {
    url.searchParams.set("revision", revision);
  }
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  return result;
}

async function getJson(path) {
  const response = await fetch(new URL(`/api/knowledge/${path}`, baseUrl), { signal: AbortSignal.timeout(20_000) });
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  return result;
}

test("dataset ingestion pins Census source cells and derivations across immutable versions", async () => {
  const domain = await post("domains", { slug: `dataset-${randomUUID()}`, name: "Dataset ingestion test" });
  const example = JSON.parse(await readFile(new URL("../examples/acs-2024-rent-burden.json", import.meta.url), "utf8"));
  const input = { ...example, domain: domain.slug };
  await post("datasets", input, 401, false);
  await post("datasets", { ...input, sourceText: input.sourceText.replace("1064480", "unparseable") }, 422);
  const original = await post("datasets", input);
  assert.equal(original.version, 1);
  assert.equal(original.previousVersion, null);
  assert.equal(original.provenance.author, author);
  assert.equal(original.sourceSha256, createHash("sha256").update(input.sourceText).digest("hex"));
  assert.equal(original.sourceText, input.sourceText);
  assert.equal(original.metadata.sourceFormat, "pipe-delimited");
  assert.equal(original.rawObservations.length, 88);
  assert.equal(original.derivedObservations.length, 4);
  assert.deepEqual(original.transformations, input.transformations);
  const sourceLines = original.sourceText.split("\n");
  const raw = new Map(original.rawObservations.map((cell) => [`${cell.rowKey}/${cell.columnKey}`, cell]));
  const massachusetts = original.derivedObservations.find(({ rowKey }) => rowKey === "0400000US25");
  assert.equal(massachusetts.value, (525676 / 1003668) * 100);
  assert.equal(massachusetts.inputs.length, 6);
  for (const { rowKey, columnKey } of massachusetts.inputs) {
    const observation = raw.get(`${rowKey}/${columnKey}`);
    assert.equal(sourceLines[observation.sourceLine - 1].split("|")[observation.sourceColumn - 1], observation.rawValue);
  }
  assert.equal(raw.get("0400000US25/B25070_M010").value, 9071);

  const next = {
    ...input, expectedVersion: 1, transformations: [{
      ...input.transformations[0], slug: "rent-burden-50-plus", label: "Severe rent burden",
      numerator: ["B25070_E010"], rationale: "Use only the 50 percent or more category.",
    }],
  };
  const writes = await Promise.all([send("datasets", next), send("datasets", next)]);
  assert.deepEqual(writes.map(({ status }) => status).sort(), [201, 409]);
  const { result: updated } = writes.find(({ status }) => status === 201);
  assert.equal(updated.datasetId, original.datasetId);
  assert.equal(updated.previousVersion, 1);
  assert.equal(updated.version, 2);
  assert.equal(updated.sourceSha256, original.sourceSha256);
  assert.equal(updated.derivedObservations.find(({ rowKey }) => rowKey === "0400000US25").value, (260878 / 1003668) * 100);
  const path = `datasets?domain=${domain.slug}&slug=${input.slug}`;
  const archived = await getJson(`${path}&version=1`);
  assert.deepEqual(archived, original);
  assert.deepEqual(await getJson(path), updated);

  const { sourceText, metadata, transformations } = archived;
  const replayed = await post("datasets", {
    domain: domain.slug, slug: "replayed-census-source", label: archived.label,
    sourceText, metadata, transformations,
  });
  for (const key of ["sourceText", "sourceSha256", "metadata", "transformations", "rawObservations", "derivedObservations"]) {
    assert.deepEqual(replayed[key], archived[key], key);
  }

  const missing = await post("datasets", {
    ...input, slug: "synthetic-missingness", source: provenance.source,
    metadata: { ...input.metadata, sourceSelection: "Synthetic rows for missing and zero-denominator cases.",
      columns: input.metadata.columns.filter(({ key }) => ["B25070_E001", "B25070_E010", "B25070_E011"].includes(key)) },
    sourceText: "GEO_ID|B25070_E001|B25070_E010|B25070_E011\nmissing|10||0\nzero|10|0|10\n",
    transformations: next.transformations,
  });
  assert.equal(missing.rawObservations.find(({ rawValue }) => rawValue === "").value, null);
  assert.deepEqual(missing.derivedObservations.map(({ value, missingReason }) => [value, missingReason]),
    [[null, "missing-input"], [null, "zero-denominator"]]);
});

test("survey ingestion preserves source tokens, missingness, and evidence across a source revision", async () => {
  const domain = await post("domains", { slug: `survey-${randomUUID()}`, name: "Survey ingestion test" });
  const example = JSON.parse(await readFile(new URL("../examples/synthetic-housing-confidence-survey.json", import.meta.url), "utf8"));
  const input = { ...example, domain: domain.slug };
  const { entityId, definitionId, revision } = await post("definitions", {
    domainId: domain.id, entityKind: "observed_variable", label: "Housing confidence",
    description: "Percent of usable survey answers indicating confidence in paying next month's rent.",
  });
  const target = { entityId, definitionId, revision };
  await post("datasets", { ...input, sourceAdapter: "survey-jsonl" }, 400);
  for (const sourceText of [
    '["north",12,20]\n["north",6,20]\n',
    '["north",12]\n',
    '["north",1e400,20]\n',
    '["north",{"value":12,"rawValue":"12"},20]\n',
    '["north",oops,20]\n',
  ]) {
    await post("datasets", { ...input, sourceText }, 422);
  }

  const original = await post("datasets", input);
  assert.equal(original.metadata.sourceFormat, "survey-jsonl-v1");
  assert.equal(original.sourceSha256, createHash("sha256").update(input.sourceText).digest("hex"));
  assert.deepEqual(original.rawObservations.filter(({ columnKey }) => columnKey === "yes"), [
    { rowKey: "north", columnKey: "yes", sourceLine: 1, sourceColumn: 2, rawValue: "1.2e1", value: 12, unit: "responses" },
    { rowKey: "east", columnKey: "yes", sourceLine: 2, sourceColumn: 2, rawValue: "null", value: null, unit: "responses" },
    { rowKey: "west", columnKey: "yes", sourceLine: 3, sourceColumn: 2, rawValue: '"\\u004eR"', value: null, unit: "responses" },
  ]);
  assert.deepEqual(original.derivedObservations.map(({ rowKey, value, missingReason }) => [rowKey, value, missingReason]),
    [["north", 60, undefined], ["east", null, "missing-input"], ["west", null, "missing-input"]]);

  const promote = {
    datasetId: original.datasetId, datasetVersion: 1, transformationSlug: "confident-share", target,
  };
  await post("dataset-evidence", { ...promote, rowKeys: ["east"] }, 422);
  const { records: [evidence] } = await post("dataset-evidence", { ...promote, rowKeys: ["north"] });
  assert.deepEqual(evidence.target, target);
  assert.equal(evidence.observation.value, 60);
  assert.equal(evidence.dataset.sourceSha256, original.sourceSha256);
  assert.deepEqual(evidence.sourceCells, original.rawObservations.slice(0, 2));

  const updated = await post("datasets", {
    ...input, expectedVersion: 1, sourceText: input.sourceText.replace("1.2e1", "14"),
  });
  assert.equal(updated.previousVersion, 1);
  assert.notEqual(updated.sourceSha256, original.sourceSha256);
  assert.equal(updated.derivedObservations[0].value, 70);
  assert.deepEqual(await getJson(`dataset-evidence/${evidence.id}`), evidence);
  const archived = await getJson(`datasets?domain=${domain.slug}&slug=${input.slug}&version=1`);
  assert.deepEqual(archived, original);
  const { sourceText, metadata, transformations } = archived;
  const replayed = await post("datasets", {
    ...input, slug: "survey-replay", sourceAdapter: metadata.sourceFormat, sourceText, metadata, transformations,
  });
  for (const key of ["sourceText", "sourceSha256", "metadata", "transformations", "rawObservations", "derivedObservations"]) {
    assert.deepEqual(replayed[key], archived[key], key);
  }
});

test("definition lifecycles and both evidence record types are pinned to revisions", async () => {
  const domain = await post("domains", { slug: `lifecycle-${randomUUID()}`, name: "Lifecycle test" });
  const framework = await post("frameworks", { domainId: domain.id, slug: "lifecycle", name: "Lifecycle test" });
  const create = (entityKind, label, options) =>
    post("definitions", { domainId: domain.id, entityKind, label, description: label, ...options });
  const edit = (definition, options, expected = 201) => post("definitions", {
    domainId: domain.id, definitionId: definition.definitionId, expectedRevision: definition.revision,
    label: definition.label, description: definition.description, ...options,
  }, expected);
  const member = ({ entityId, definitionId, revision }) => ({ entityId, definitionId, revision, role: "adopts" });

  const problem = await create("problem", "Housing costs");
  const construct = await create("construct", "Financial pressure");
  const intervention = await create("intervention", "Rent relief");
  assert.equal(problem.scientificStatus, "identified");
  assert.equal(construct.scientificStatus, "candidate");
  assert.equal(intervention.scientificStatus, "proposed");
  assert.deepEqual(await getJson("definitions?entityKind=dataset"), { nextStatuses: ["collected"] });
  assert.deepEqual(await getJson("definitions?entityKind=construct&scientificStatus=proposed"), {
    nextStatuses: ["operationalized", "deprecated"],
  });
  await edit(construct, { scientificStatus: "implemented" }, 422);
  await edit(construct, { scientificStatus: "validated" }, 422);
  const proposed = await edit(construct, { scientificStatus: "proposed" });
  assert.equal((await edit(proposed, {})).scientificStatus, "proposed");
  const implemented = await edit(intervention, { scientificStatus: "implemented" });
  assert.equal((await edit(implemented, { scientificStatus: "evaluated" })).scientificStatus, "evaluated");
  const alternate = await post("definitions", {
    domainId: domain.id, entityId: construct.entityId, label: "Alternative financial pressure", description: "Alternative definition.",
  });
  assert.equal(alternate.scientificStatus, "candidate");

  const observation = await post("evidence", {
    domainId: domain.id, slug: "positive-signal", label: "Positive signal", observedValue: "positive",
    target: { entityId: problem.entityId, definitionId: problem.definitionId, revision: problem.revision },
    likelihood: { active: 0.8, inactive: 0.2 }, likelihoodRationale: "Illustrative likelihood.",
  });
  const operationalization = await post("measurement/operationalizations", {
    domainId: domain.id, label: "Reported rent burden", procedure: "Record whether rent burden exceeds the illustrative cutoff.",
  });
  const measurement = await post("measurement/observations", {
    operationalizationId: operationalization.id, observedValue: "negative",
  });
  const observationRecord = { kind: "observation_evidence", id: observation.id };
  const measurementRecord = { kind: "binary_measurement_observation", id: measurement.id };
  assert.deepEqual(await getJson(`evidence/${observation.id}`), observation);
  assert.deepEqual(await getJson(`measurement/observations/${measurement.id}`), measurement);

  const artifact = await create("evidence_artifact", "Reported housing cost observation");
  await edit(problem, { evidenceRecord: observationRecord }, 422);
  await edit(artifact, { scientificStatus: "reviewed" }, 422);
  await edit(artifact, { evidenceRecord: { ...measurementRecord, id: observation.id } }, 422);
  await edit(artifact, { evidenceRecord: { ...observationRecord, id: randomUUID() } }, 422);
  const linked = await edit(artifact, { evidenceRecord: observationRecord });
  const reviewed = await edit(linked, { scientificStatus: "reviewed" });
  assert.deepEqual(reviewed.evidenceRecord, observationRecord);
  await edit(reviewed, { evidenceRecord: null }, 422);

  const claim = await post("claims", {
    domainId: domain.id, proposition: "Housing cost pressure may be observed.",
    status: "hypothesized", scope: "Illustrative framework",
    participants: [{ entityId: problem.entityId, role: "problem" }],
  });
  const membership = {
    frameworkId: framework.id, expectedRevision: 1, definitions: [member(problem), member(reviewed)],
    claims: [{ claimId: claim.claimId, revision: claim.revision, role: "proposes" }], claimLinks: [],
  };
  await post("membership", membership);
  const release = await post("releases", {
    domain: domain.slug, framework: framework.slug, revision: 2, title: "Pinned evidence artifact",
  });
  const relinked = await edit(reviewed, { evidenceRecord: measurementRecord });
  await post("membership", { ...membership, expectedRevision: 2, definitions: [member(problem), member(relinked)] });
  const retired = await edit(relinked, { scientificStatus: "withdrawn", evidenceRecord: null });
  assert.equal(retired.evidenceRecord, undefined);
  await post("membership", { ...membership, expectedRevision: 3, definitions: [member(problem), member(retired)] });

  const definition = (graph) => graph.entities.find(({ kind }) => kind === "evidence_artifact").definition;
  const [first, second, third, stored] = await Promise.all([
    getGraph(domain.slug, framework.slug, 2), getGraph(domain.slug, framework.slug, 3),
    getGraph(domain.slug, framework.slug, 4), getJson(`releases/${release.id}`),
  ]);
  assert.equal(definition(first).scientificStatus, "reviewed");
  assert.deepEqual(definition(first).evidenceRecord, observationRecord);
  assert.deepEqual(definition(second).evidenceRecord, measurementRecord);
  assert.equal(definition(third).scientificStatus, "withdrawn");
  assert.equal(definition(third).evidenceRecord, undefined);
  assert.deepEqual(definition(stored.snapshot), definition(first));
});

test("a housing framework preserves semantic types and scoped cross-domain correspondence", async () => {
  const suffix = randomUUID();
  const housing = await post("domains", { slug: `ontology-housing-${suffix}`, name: "Housing ontology" });
  const finance = await post("domains", { slug: `ontology-finance-${suffix}`, name: "Household finance ontology" });
  const framework = await post("frameworks", { domainId: housing.id, slug: "rental-affordability", name: "Rental affordability" });
  const financeFramework = await post("frameworks", { domainId: finance.id, slug: "household-budget", name: "Household budget" });

  const define = (domainId, entityKind, label) =>
    post("definitions", { domainId, entityKind, label, description: label });
  const member = ({ entityId, definitionId, revision }) => ({ entityId, definitionId, revision, role: "adopts" });
  const counterpart = await define(finance.id, "construct", "Housing expenditure pressure");
  const financeMembership = {
    frameworkId: financeFramework.id, expectedRevision: 1, definitions: [member(counterpart)], claims: [], claimLinks: [],
  };
  await post("membership", financeMembership);

  const concepts = {
    problem: "Rental affordability",
    population: "Renting households",
    construct: "Rent burden",
    mechanism: "Limited rental supply",
    intervention: "Allow additional dwellings",
    outcome: "Change in rent-to-income ratio",
    evidence_artifact: "Illustrative rent and income source inventory",
  };
  const definitions = await Promise.all(Object.entries(concepts)
    .map(([kind, label]) => define(housing.id, kind, label)));
  const [problem, , construct, mechanism, intervention, outcome, artifact] = definitions;
  const claim = await post("claims", {
    domainId: housing.id, proposition: "Rental supply constraints may increase rent burden.",
    scope: "Illustrative rental-market framework", status: "hypothesized",
    participants: [{ entityId: problem.entityId, role: "problem" }, { entityId: mechanism.entityId, role: "mechanism" }],
  });
  const local = {
    fromEntityId: intervention.entityId, toEntityId: outcome.entityId,
    kind: "causes", scientificRole: "hypothesis", status: "proposed", scope: "Renting households in the policy area",
  };
  const correspondence = {
    fromEntityId: construct.entityId, toEntityId: counterpart.entityId,
    targetFramework: { domainId: finance.id, frameworkId: financeFramework.id, revision: 2 },
    kind: "corresponds_to", correspondence: "partially_overlapping",
    scientificRole: "conceptual", status: "contested", scope: "Both address housing costs relative to resources",
  };
  const association = {
    fromEntityId: artifact.entityId, toEntityId: construct.entityId,
    kind: "associated_with", scientificRole: "conceptual", status: "proposed", scope: "Source inventory for illustration",
  };
  const membership = {
    frameworkId: framework.id, expectedRevision: 1, definitions: definitions.map(member),
    claims: [{ claimId: claim.claimId, revision: claim.revision, role: "proposes" }], claimLinks: [],
  };
  await post("membership", { ...membership, entityRelationships: [{ ...local, scientificRole: "conceptual" }] }, 422);
  await post("membership", { ...membership, entityRelationships: [{ ...local, kind: "subtype_of" }] }, 422);
  await post("membership", {
    ...membership, entityRelationships: [{ ...correspondence, targetFramework: { ...correspondence.targetFramework, revision: 1 } }],
  }, 422);
  assert.equal((await getGraph(housing.slug, framework.slug)).framework.revision, 1);
  await post("membership", { ...membership, entityRelationships: [local, correspondence, association] });
  const graph = await getGraph(housing.slug, framework.slug);
  assert.deepEqual(Object.fromEntries(graph.entities.map(({ kind, definition }) => [kind, definition.label])), concepts);
  assert.equal(new Set(graph.entities.map(({ id }) => id)).size, 7);
  const reference = graph.entityRelationships.find(({ kind }) => kind === "corresponds_to");
  assert.equal(reference.correspondence, "partially_overlapping");
  assert.equal(reference.status, "contested");
  assert.equal(reference.target.domainSlug, finance.slug);
  assert.equal(reference.target.frameworkRevision, 2);
  assert.equal(reference.target.definitionId, counterpart.definitionId);
  assert.equal(reference.provenance.source, provenance.source);
  assert.equal(graph.entityRelationships.find(({ kind }) => kind === "associated_with").directed, false);

  const release = await post("releases", {
    domain: housing.slug, framework: framework.slug, revision: 2, title: "Illustrative housing ontology",
  });
  assert.deepEqual(release.snapshot.entityRelationships, graph.entityRelationships);
  const compiledResponse = await fetch(new URL(`/api/knowledge/releases/${release.id}/compile`, baseUrl), {
    signal: AbortSignal.timeout(20_000),
  });
  assert.equal(compiledResponse.status, 200);
  const compiled = await compiledResponse.json();
  assert.equal(compiled.factors.length, 1);
  assert.equal(compiled.variables.length, 2);
  assert.equal(compiled.binaryFactorGraph, undefined);

  const renamed = await post("definitions", {
    domainId: finance.id, definitionId: counterpart.definitionId, expectedRevision: 1,
    label: "Updated expenditure pressure", description: "Revised description",
  });
  await post("membership", { ...financeMembership, expectedRevision: 2, definitions: [member(renamed)] });
  await post("membership", { ...membership, expectedRevision: 2 });
  const carried = await getGraph(housing.slug, framework.slug);
  assert.deepEqual(carried.entityRelationships.find(({ kind }) => kind === "corresponds_to"), reference);
  assert.equal(carried.entityRelationships.find(({ kind }) => kind === "causes").target.frameworkRevision, 3);
  await post("membership", { ...membership, expectedRevision: 3, entityRelationships: [] });
  assert.equal((await getGraph(housing.slug, framework.slug)).entityRelationships, undefined);
  assert.deepEqual(await getGraph(housing.slug, framework.slug, 2), graph);
});

test("references cross-domain definitions by identity and preserves typed relationships and releases", async () => {
  const suffix = randomUUID();
  const owner = await post("domains", { slug: `entity-owner-${suffix}`, name: "Entity owner" });
  const user = await post("domains", { slug: `entity-reference-${suffix}`, name: "Entity reference" });
  const [origin, destination] = await Promise.all([
    post("frameworks", { domainId: owner.id, slug: "origin", name: "Origin framework" }),
    post("frameworks", { domainId: user.id, slug: "destination", name: "Destination framework" }),
  ]);
  const define = (domain, entityKind, label) => post("definitions", {
    domainId: domain.id, entityKind, label, description: label, source: `Defining ${label} in its owning domain`,
  });
  const [construct, population, problem, localConstruct] = await Promise.all([
    define(owner, "construct", "Shared housing cost construct"), define(owner, "population", "Shared renter population"),
    define(user, "problem", "Local affordability problem"), define(user, "construct", "Local rental affordability construct"),
  ]);
  const pin = ({ entityId, definitionId, revision }) => ({ entityId, definitionId, revision });
  const adopt = (definition) => ({ ...pin(definition), role: "adopts" });
  const originMembership = { frameworkId: origin.id, expectedRevision: 1, definitions: [construct, population].map(adopt),
    claims: [], claimLinks: [] };
  await post("membership", originMembership);
  const sourceFramework = { domainId: owner.id, frameworkId: origin.id, revision: 2 };
  const cite = (definition, source = sourceFramework) => ({ ...pin(definition), role: "references", sourceFramework: source });
  const claim = await post("claims", {
    domainId: user.id, proposition: "Rental affordability may vary by household resources.", status: "hypothesized",
    scope: "Local rental market", participants: [{ entityId: problem.entityId, role: "problem" }],
  });
  const subtype = { fromEntityId: localConstruct.entityId, toEntityId: construct.entityId,
    kind: "subtype_of", scientificRole: "conceptual", status: "proposed", scope: "Rental affordability is one form of housing cost pressure." };
  const reverse = { ...subtype, fromEntityId: construct.entityId, toEntityId: problem.entityId, kind: "depends_on",
    scope: "Interpret the shared construct in light of the local affordability problem." };
  const definitions = [adopt(problem), adopt(localConstruct), cite(construct), cite(population)];
  const membership = {
    frameworkId: destination.id, expectedRevision: 1, definitions, source: "Destination framework selection",
    claims: [{ claimId: claim.claimId, revision: claim.revision, role: "adopts" }], claimLinks: [],
    entityRelationships: [subtype, reverse],
    claimContexts: [{ claimId: claim.claimId, entityId: population.entityId, role: "applies_to", scope: "Use the shared renter population." }],
  };
  await post("membership", { ...membership, definitions: [...definitions.slice(0, 2), adopt(construct), cite(population)] }, 422);
  await post("membership", { ...membership, definitions: [...definitions.slice(0, 2),
    { ...cite(construct), role: "adopts" }, cite(population)] }, 422);
  await post("membership", { ...membership, definitions: [...definitions.slice(0, 2),
    cite(construct, { ...sourceFramework, revision: 1 }), cite(population)] }, 422);
  await post("membership", { ...membership, entityRelationships: [{ ...subtype, toEntityId: population.entityId }] }, 422);
  await post("membership", { ...membership, claimContexts: [{ ...membership.claimContexts[0], role: "tested_by" }] }, 422);
  await post("membership", membership);

  const original = await getGraph(owner.slug, origin.slug, 2);
  const graph = await getGraph(user.slug, destination.slug, 2);
  const select = (snapshot, definition) => snapshot.entities.find(({ id }) => id === definition.entityId);
  const referenced = select(graph, construct);
  const source = { ...sourceFramework, domainSlug: owner.slug, frameworkSlug: origin.slug };
  assert.deepEqual(referenced, { ...select(original, construct), membershipRole: "references", sourceFramework: source });
  const relationship = graph.entityRelationships.find(({ kind }) => kind === "subtype_of");
  assert.equal(relationship.target.kind, "construct");
  assert.equal(relationship.target.definitionId, construct.definitionId);
  assert.deepEqual(relationship.target.sourceFramework, source);
  assert.equal(relationship.provenance.source, membership.source);
  assert.equal(graph.entityRelationships.find(({ kind }) => kind === "depends_on").fromEntityId, construct.entityId);
  assert.deepEqual(graph.claimContexts[0].target, { ...pin(population), kind: "population" });

  const candidate = { domain: user.slug, framework: destination.slug, revision: 2 };
  await post("releases/validate", { ...candidate, binaryFactorGraph: {
    factors: [{ kind: "potential", scope: [pin(construct)], weights: [0.4, 0.6] }],
  } }, 422);
  const specification = { kind: "linear-gaussian", assumptions: "Illustrative model.", population: pin(population),
    equations: [{ variable: pin(localConstruct), intercept: 0, noiseVariance: 1, parents: [] }] };
  await post("structural-models", { ...candidate, label: "External variable", specification: {
    ...specification, equations: [{ ...specification.equations[0], variable: pin(construct) }],
  } }, 422);
  const model = await post("structural-models", { ...candidate, label: "Local model scoped to a shared population", specification });
  const release = await post("releases", { ...candidate, title: "Pinned shared entities",
    structuralModel: { id: model.id, revision: model.revision } });
  const compiled = await getJson(`releases/${release.id}/compile`);
  assert.deepEqual(compiled.joint.entityIds, [localConstruct.entityId]);

  const revised = await post("definitions", { domainId: owner.id, definitionId: construct.definitionId, expectedRevision: 1,
    label: "Revised shared cost construct", description: "A newer definition in the owning domain." });
  await post("membership", { ...originMembership, expectedRevision: 2, definitions: [revised, population].map(adopt) });
  const carry = { ...membership, entityRelationships: undefined, claimContexts: undefined };
  await post("membership", { ...carry, expectedRevision: 2, definitions: [
    ...definitions.slice(0, 2), { ...pin(construct), role: "references" }, cite(population),
  ] });
  assert.deepEqual(select(await getGraph(user.slug, destination.slug, 3), construct), referenced);
  await post("membership", { ...carry, expectedRevision: 3, definitions: [
    ...definitions.slice(0, 2), cite(revised, { ...sourceFramework, revision: 3 }), cite(population),
  ] });
  const latest = await getGraph(user.slug, destination.slug);
  assert.equal(select(latest, construct).definition.revision, 2);
  const repinned = latest.entityRelationships.find(({ kind }) => kind === "subtype_of");
  assert.equal(repinned.target.sourceFramework.revision, 3);
  assert.deepEqual(repinned.provenance, relationship.provenance);
  assert.deepEqual(latest.claimContexts, graph.claimContexts);
  assert.deepEqual(await getGraph(user.slug, destination.slug, 2), graph);
  assert.deepEqual(await getJson(`releases/${release.id}`), release);
  assert.deepEqual(await getJson(`releases/${release.id}/compile`), compiled);
});

test("shares exact claim revisions across frameworks and records framework-specific scientific contexts", async () => {
  const suffix = randomUUID();
  const origin = await post("domains", { slug: `claim-origin-${suffix}`, name: "Claim origin" });
  const foreign = await post("domains", { slug: `claim-reference-${suffix}`, name: "Claim reference" });
  const framework = (domain, slug) => post("frameworks", { domainId: domain.id, slug, name: slug });
  const [source, competing, destination] = await Promise.all([
    framework(origin, "original-account"), framework(origin, "competing-account"), framework(foreign, "local-account"),
  ]);
  const define = (domain, entityKind, label) => post("definitions", { domainId: domain.id, entityKind, label, description: label });
  const [problem, population, context, localProblem, study] = await Promise.all([
    define(origin, "problem", "Housing cost pressure"),
    define(origin, "population", "Tenant households"),
    define(origin, "context", "A constrained rental market"),
    define(foreign, "problem", "Household finances"),
    define(foreign, "study", "Household budget study"),
  ]);
  const member = ({ entityId, definitionId, revision }) => ({ entityId, definitionId, revision, role: "adopts" });
  const writeClaim = (domain, participant, fields = {}) => post("claims", {
    domainId: domain.id, proposition: "Supply constraints can increase housing costs.",
    scope: "Illustrative account", status: "hypothesized",
    participants: [{ entityId: participant.entityId, role: "problem" }], ...fields,
  });
  const shared = await writeClaim(origin, problem, { source: "Original claim authoring source" });
  const local = await writeClaim(foreign, localProblem, { proposition: "Housing spending can affect household finances." });
  const pin = ({ claimId, revision }, role) => ({ claimId, revision, role });
  const use = (claim, target, role, scope) => ({ claimId: claim.claimId, entityId: target.entityId, role, scope });
  const originMembership = {
    frameworkId: source.id, expectedRevision: 1, definitions: [problem, population].map(member),
    claims: [pin(shared, "adopts")], claimLinks: [],
    claimContexts: [use(shared, population, "applies_to", "Tenant households under the original account.")],
    source: "Original framework context",
  };
  await post("membership", originMembership);
  await post("membership", {
    ...originMembership, frameworkId: competing.id, definitions: [problem, context].map(member),
    claims: [pin(shared, "alternative")], claimContexts: [use(shared, context, "applies_to", "Alternative under constrained supply.")],
  });
  const originalGraph = await getGraph(origin.slug, source.slug, 2);
  const competingGraph = await getGraph(origin.slug, competing.slug, 2);
  assert.deepEqual(competingGraph.claims[0], { ...originalGraph.claims[0], membershipRole: "alternative" });
  assert.equal(competingGraph.claimContexts[0].target.entityId, context.entityId);

  const sourceFramework = { domainId: origin.id, frameworkId: source.id, revision: 2 };
  const imported = { ...pin(shared, "references"), sourceFramework };
  const useInStudy = use(shared, study, "tested_by", "Assess the claim against household budget data.");
  const destinationMembership = {
    frameworkId: destination.id, expectedRevision: 1, definitions: [localProblem, study].map(member),
    claims: [pin(local, "adopts"), imported], claimLinks: [], claimContexts: [useInStudy], source: "Local study registration",
  };
  await post("membership", { ...destinationMembership, claims: [pin(local, "adopts"), { ...imported, role: "adopts" }] }, 422);
  await post("membership", { ...destinationMembership, claims: [pin(local, "adopts"),
    { ...imported, sourceFramework: { ...sourceFramework, revision: 1 } }] }, 422);
  await post("membership", { ...destinationMembership, claimContexts: [{ ...useInStudy, role: "applies_to" }] }, 422);
  await post("membership", { ...destinationMembership, definitions: [member(localProblem)] }, 422);
  await post("membership", destinationMembership);

  const foreignGraph = await getGraph(foreign.slug, destination.slug, 2);
  const externalClaim = foreignGraph.claims.find(({ id }) => id === shared.claimId);
  assert.deepEqual(externalClaim, { ...originalGraph.claims[0], membershipRole: "references",
    sourceFramework: { ...sourceFramework, domainSlug: origin.slug, frameworkSlug: source.slug } });
  assert.deepEqual(foreignGraph.claimEntities.map(({ claimId }) => claimId), [local.claimId]);
  const [linkedContext] = foreignGraph.claimContexts;
  assert.equal(linkedContext.claimRevision, shared.revision);
  assert.deepEqual(linkedContext.target, {
    entityId: study.entityId, definitionId: study.definitionId, revision: study.revision, kind: "study",
  });
  assert.equal(linkedContext.provenance.source, destinationMembership.source);
  const release = await post("releases", { domain: foreign.slug, framework: destination.slug, revision: 2, title: "Applied claim context" });
  const compiled = await getJson(`releases/${release.id}/compile`);
  assert.deepEqual(compiled.factors.map(({ source: factor }) => factor.claimId), [local.claimId]);

  const revised = await writeClaim(origin, problem, {
    claimId: shared.claimId, expectedRevision: shared.revision, proposition: "Supply limits may contribute to rising housing costs.",
    source: "Revised claim authoring source",
  });
  await post("membership", { ...originMembership, expectedRevision: 2, claims: [pin(revised, "adopts")] });
  const carryForward = { ...destinationMembership, claimContexts: undefined };
  await post("membership", { ...carryForward, expectedRevision: 2, claims: [pin(local, "adopts"), pin(shared, "references")] });
  const carried = await getGraph(foreign.slug, destination.slug, 3);
  assert.deepEqual(carried.claims.find(({ id }) => id === shared.claimId), externalClaim);
  assert.deepEqual(carried.claimContexts, [linkedContext]);

  await post("membership", { ...carryForward, expectedRevision: 3, claims: [pin(local, "adopts"),
    { ...pin(revised, "references"), sourceFramework: { ...sourceFramework, revision: 3 } }] });
  const latest = await getGraph(foreign.slug, destination.slug);
  const latestClaim = latest.claims.find(({ id }) => id === shared.claimId);
  assert.equal(latestClaim.revision, revised.revision);
  assert.equal(latestClaim.provenance.source, revised.provenance.source);
  assert.equal(latest.claimContexts, undefined);
  assert.deepEqual(await getGraph(foreign.slug, destination.slug, 2), foreignGraph);
  assert.deepEqual((await getJson(`releases/${release.id}`)).snapshot, foreignGraph);
});

test("write API preserves exact historical compositions and rejects invalid or competing writes", async () => {
  const slug = `write-test-${randomUUID()}`;
  await post("domains", { slug, name: "Write API test" }, 401, false);
  await post("domains", { slug, name: "Write API test", author: "Untrusted name" }, 400);
  const domain = await post("domains", { slug, name: "Write API test" });
  assert.equal(domain.provenance.author, author);
  await post("domains", { slug, name: "Duplicate" }, 409);

  const domainId = domain.id;
  const framework = await post("frameworks", { domainId, slug: "test-framework", name: "Test framework" });
  const empty = await getGraph(slug, framework.slug);
  assert.equal(empty.framework.revision, 1);
  assert.equal(empty.domain.provenance.author, author);
  assert.deepEqual(empty.entities, []);
  assert.deepEqual(empty.claims, []);

  const problem = await post("definitions", { domainId, entityKind: "problem", label: "Housing costs",
    description: "Housing costs relative to income." });
  const alternate = await post("definitions", { domainId, entityId: problem.entityId, label: "Rent burden",
    description: "Rent relative to income." });
  assert.equal(alternate.entityId, problem.entityId);
  assert.notEqual(alternate.definitionId, problem.definitionId);

  const mechanism = await post("definitions", { domainId, entityKind: "mechanism", label: "Housing supply",
    description: "Change in available housing." });
  const draftClaim = {
    domainId, status: "hypothesized", proposition: "Housing supply affects affordability.",
    scope: "Hypothetical regional market",
    participants: [
      { entityId: problem.entityId, role: "problem" },
      { entityId: mechanism.entityId, role: "mechanism" },
    ],
  };
  const claim = await post("claims", draftClaim);
  const alternativeClaim = await post("claims", {
    ...draftClaim, proposition: "Housing supply does not affect affordability.",
  });
  const membership = {
    frameworkId: framework.id,
    expectedRevision: 1,
    definitions: [problem, mechanism].map((definition) => ({
      entityId: definition.entityId, definitionId: definition.definitionId,
      revision: definition.revision, role: "adopts",
    })),
    claims: [claim, alternativeClaim].map((entry, index) => ({
      claimId: entry.claimId, revision: entry.revision, role: index === 0 ? "proposes" : "alternative",
    })),
    claimLinks: [{ fromClaimId: claim.claimId, toClaimId: alternativeClaim.claimId, kind: "contradicts" }],
  };

  await post("membership", { ...membership, definitions: [membership.definitions[0]] }, 422);
  assert.deepEqual(await getGraph(slug, framework.slug), empty);
  const composition = await post("membership", membership);
  assert.equal(composition.revision, 2);
  const before = await getGraph(slug, framework.slug);
  assert.equal(before.claimLinks.length, 1);
  assert.equal(before.claimLinks[0].directed, false);
  assert.ok(before.claimLinks[0].fromClaimId < before.claimLinks[0].toClaimId);
  await post("membership", membership, 409);

  const carried = await post("membership", { ...membership, expectedRevision: 2, rationale: "Carry membership forward." });
  assert.equal(carried.revision, 3);
  const carriedGraph = await getGraph(slug, framework.slug);
  assert.deepEqual(carriedGraph.claimLinks, before.claimLinks);
  assert.equal(carriedGraph.framework.provenance.rationale, "Carry membership forward.");

  const definitionEdit = {
    domainId, definitionId: problem.definitionId, expectedRevision: 1,
    label: problem.label, description: "Updated definition.",
  };
  const racingWrites = await Promise.all([
    send("definitions", definitionEdit),
    send("definitions", { ...definitionEdit, description: "Another definition edit." }),
  ]);
  assert.deepEqual(racingWrites.map((write) => write.status).sort(), [201, 409]);
  const newDefinition = racingWrites.find((write) => write.status === 201).result;
  assert.equal(newDefinition.revision, 2);
  assert.equal(newDefinition.entityId, problem.entityId);

  const claimEdit = { ...draftClaim, claimId: claim.claimId, expectedRevision: 1, scope: "Hypothetical city market" };
  await post("claims", {
    ...claimEdit, participants: [{ entityId: problem.entityId, role: "mechanism" }],
  }, 422);
  const newClaim = await post("claims", claimEdit);
  assert.equal(newClaim.revision, 2);
  await post("claims", claimEdit, 409);
  assert.deepEqual(await getGraph(slug, framework.slug), carriedGraph);

  const updated = {
    ...membership, expectedRevision: 3, rationale: "Select newer definition and claim.",
    definitions: [{ ...membership.definitions[0], revision: newDefinition.revision }, membership.definitions[1]],
    claims: [{ ...membership.claims[0], revision: newClaim.revision }, membership.claims[1]],
  };
  await post("membership", {
    ...updated, definitions: [{ ...updated.definitions[0], definitionId: randomUUID() }, updated.definitions[1]],
  }, 422);
  assert.deepEqual(await getGraph(slug, framework.slug), carriedGraph);
  await post("membership", updated);
  const after = await getGraph(slug, framework.slug);
  assert.equal(after.framework.revision, 4);
  assert.equal(after.entities.find((entity) => entity.id === problem.entityId).definition.revision, newDefinition.revision);
  assert.equal(after.claims.find((entry) => entry.id === claim.claimId).scope, newClaim.scope);
  assert.equal(after.claimLinks[0].provenance.rationale, updated.rationale);
  assert.deepEqual(await getGraph(slug, framework.slug, 2), before);
  assert.deepEqual(await getGraph(slug, framework.slug, 1), empty);

  await post("membership", {
    frameworkId: framework.id, expectedRevision: 4, definitions: [], claims: [], claimLinks: [],
  });
  assert.deepEqual((await getGraph(slug, framework.slug)).entities, []);
  assert.deepEqual(await getGraph(slug, framework.slug, 4), after);
});
