import "server-only";

import { aduCitationKey, type AduCitation } from "@/src/knowledge/adu-deliberation-types";
import { readAduDiscussion } from "@/src/knowledge/adu-deliberation";
import type { DatasetEvidence } from "@/src/knowledge/dataset-evidence-types";
import { knowledgeReader } from "@/src/knowledge/graph";
import { readMassachusettsAduCase } from "@/src/knowledge/massachusetts-adu-case";
import { KnowledgeWriteError } from "@/src/knowledge/write-input";
import { loadCaseComparisons } from "../load-evidence-visualization";
import { loadCaseScenarioArchive, readRegistration, type ScenarioArchive } from "../load-workspace";

type Case = Extract<Awaited<ReturnType<typeof readMassachusettsAduCase>>, { status: "ready" }>;
type Research = Awaited<ReturnType<typeof readRegistration>>;
type Reader = ReturnType<typeof knowledgeReader>;

async function citationCatalog(reader: Reader, data: Case, research: Research, archive: ScenarioArchive | null) {
  const { anchorEvidence, outcome } = data.evaluation.snapshot;
  const studies = new Map(research?.studies.map((study) => [study.id, study]));
  const catalog = new Map<string, AduCitation>();
  function add(citation: AduCitation) {
    const key = aduCitationKey(citation);
    if (!catalog.has(key)) catalog.set(key, citation);
  }
  function addDataset(record: DatasetEvidence, geography?: string) {
    add({ type: "evidence", record: { id: record.id, kind: record.kind },
      label: `${record.dataset.sourceRelease} · ${record.transformation.label}${geography ? ` · ${geography}` : ""}` });
  }
  for (const record of [outcome, ...anchorEvidence]) addDataset(record, "Massachusetts");
  for (const { snapshot } of await loadCaseComparisons(reader, data)) {
    const controls = new Map(snapshot.controls.map(({ rowKey, label }) => [rowKey, label]));
    for (const { treated, controls: records } of snapshot.panel) {
      addDataset(treated.evidence, "Massachusetts");
      for (const { evidence } of records) addDataset(evidence, controls.get(evidence.observation.rowKey) ?? evidence.observation.rowKey);
    }
  }
  for (const finding of research?.findings ?? []) {
    const study = studies.get(finding.studyId);
    add({ type: "finding", id: finding.id, label: `${study?.title ?? "Study finding"} · ${finding.result}` });
  }
  for (const study of studies.values()) {
    for (const { kind, id, label } of study.evidence) add({ type: "evidence", record: { kind, id }, label });
  }
  for (const { release, scenarios } of archive?.groups ?? []) {
    for (const { id, version, label } of scenarios) add({ type: "scenario", id, version, releaseId: release.id,
      label: `${label} · v${version} · ${release.title}` });
  }
  return [...catalog.values()];
}

export async function loadDeliberation(data: Case, research: Research, archive: ScenarioArchive | null) {
  const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
  if (!databaseUrl) return null;
  const reader = knowledgeReader(databaseUrl);
  try {
    const [discussion, catalog] = await Promise.all([readAduDiscussion(reader), citationCatalog(reader, data, research, archive)]);
    return { discussion, catalog, postingEnabled: Boolean(process.env.KNOWLEDGE_WRITE_DATABASE_URL) };
  } catch {
    console.error("ADU deliberation could not be loaded.");
    return null;
  }
}

export async function readPublishedAduCitationCatalog(databaseUrl: string) {
  const data = await readMassachusettsAduCase();
  if (data.status !== "ready") throw new KnowledgeWriteError(503, "The case’s published sources are unavailable.");
  const reader = knowledgeReader(databaseUrl);
  const research = await readRegistration(reader);
  const archive = await loadCaseScenarioArchive(reader, data.evaluation, research, {});
  return citationCatalog(reader, data, research, archive);
}
