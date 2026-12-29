import "server-only";

import { knowledgeReader } from "@/src/knowledge/graph";
import { readMassachusettsAduCase } from "@/src/knowledge/massachusetts-adu-case";
import { loadCaseComparisons } from "../load-evidence-visualization";
import { loadCaseScenarioArchive, readRegistration, type ScenarioSelection } from "../load-workspace";

export async function loadAduReport(selection: ScenarioSelection) {
  const data = await readMassachusettsAduCase();
  const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
  if (data.status !== "ready" || !databaseUrl) return null;

  const reader = knowledgeReader(databaseUrl);
  const [research, comparisons] = await Promise.all([readRegistration(reader), loadCaseComparisons(reader, data)]);
  const archive = await loadCaseScenarioArchive(reader, data.evaluation, research, selection).catch(() => {
    console.error("ADU report scenario archive read failed.");
    return null;
  });
  const { evaluation } = data;
  const { outcome, anchorEvidence } = evaluation.snapshot;
  const anchor = anchorEvidence.find(({ target, observation }) => target.entityId === outcome.target.entityId &&
    target.definitionId === outcome.target.definitionId && target.revision === outcome.target.revision &&
    observation.rowKey === outcome.observation.rowKey && observation.unit === outcome.observation.unit);
  return { evaluation, anchor, comparisons, research, archive };
}

export type AduReport = NonNullable<Awaited<ReturnType<typeof loadAduReport>>>;
