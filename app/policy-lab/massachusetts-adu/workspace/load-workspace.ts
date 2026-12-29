import "server-only";

import { knowledgeReader } from "@/src/knowledge/graph";
import { readMassachusettsAduCase } from "@/src/knowledge/massachusetts-adu-case";
import { getPinnedRelease, getRelease, listReleases } from "@/src/knowledge/releases";
import type { ReleaseSummary, ScientificRelease } from "@/src/knowledge/release-types";
import { readResearchQuestion } from "@/src/knowledge/research";
import { compareStructuralScenarios, listStructuralScenarios } from "@/src/knowledge/structural-scenarios";
import { prepareStructuralConditioning } from "@/src/knowledge/structural-inference";
import type { StructuralInterventionEvaluation } from "@/src/knowledge/structural-intervention-evaluation";
import { KnowledgeWriteError } from "@/src/knowledge/write-input";
import { massachusettsAduResearchSlug } from "../../../knowledge/locations";
import { loadEvidenceVisualization } from "./load-evidence-visualization";
import { loadLaborExploration } from "./load-labor-exploration";

export type ScenarioSelection = { reference?: string | string[]; alternative?: string | string[] };
export type ScenarioArchive = Awaited<ReturnType<typeof loadScenarioArchive>>;
export type ExplanationKey = "supply-led" | "financing-led";
export type Explanation = {
  key: ExplanationKey;
  forecast: StructuralInterventionEvaluation["snapshot"]["forecasts"][number];
  publication: { provenance: ScientificRelease["provenance"]; claims: ScientificRelease["snapshot"]["claims"] };
  conditioning?: ReturnType<typeof prepareStructuralConditioning>["execution"]["request"];
};
export const scenarioKey = ({ id, version }: { id: string; version: number }) => `${id}:${version}`;

export async function readRegistration(reader: ReturnType<typeof knowledgeReader>) {
  try {
    return await readResearchQuestion(reader, massachusettsAduResearchSlug);
  } catch (error) {
    if (!(error instanceof KnowledgeWriteError && error.status === 404)) console.error("ADU research registration read failed.");
    return null;
  }
}

async function readExplanations(reader: ReturnType<typeof knowledgeReader>, evaluation: StructuralInterventionEvaluation) {
  const evidenceIds = evaluation.snapshot.anchorEvidence.map(({ id }) => id);
  const explanations = await Promise.all(evaluation.snapshot.forecasts.map(async (forecast): Promise<Explanation | null> => {
    try {
      const release = await getPinnedRelease(reader, forecast.release);
      const framework = release.snapshot.framework.slug;
      const key = framework === "acs-supply-led" ? "supply-led" : framework === "acs-financing-led" ? "financing-led" : null;
      if (!key) return null;
      const publication = { provenance: release.provenance, claims: release.snapshot.claims };
      if (evidenceIds.length < 2 || evidenceIds.includes(evaluation.snapshot.outcome.id)) {
        return { key, forecast, publication };
      }
      try {
        const { execution } = prepareStructuralConditioning(release, evidenceIds);
        return { key, forecast, publication, conditioning: execution.request };
      } catch {
        return { key, forecast, publication };
      }
    } catch {
      console.error("ADU explanation release read failed.");
      return null;
    }
  }));
  return explanations.filter((entry) => entry !== null);
}

async function loadScenarioArchive(
  reader: ReturnType<typeof knowledgeReader>,
  releases: { id: string; title: string; version: number }[],
  selection: ScenarioSelection,
  example: Awaited<ReturnType<typeof getRelease>> | undefined,
) {
  const groups = (await Promise.all(releases.map(async (release) => ({
    release, ...(await listStructuralScenarios(reader, release.id)),
  })))).filter(({ scenarios }) => scenarios.length > 0);
  const entries = groups.flatMap(({ release, scenarios }) => scenarios.map((scenario) => ({
    scenario, releaseId: release.id, key: scenarioKey(scenario),
  })));
  const exampleEntries = entries.filter(({ releaseId, scenario }) =>
    releaseId === example?.id && scenario.provenance.source === "Illustrative Massachusetts ADU scenario comparison");
  const neutral = exampleEntries.find(({ scenario }) => scenario.label === "No ADU policy · neutral financing" && scenario.version === 1);
  const policy = exampleEntries.find(({ scenario }) => scenario.label === "Covered ADU policy · neutral financing" && scenario.version === 1);
  const market = exampleEntries.find(({ scenario }) => scenario.label === "Covered ADU policy · tighter financing" &&
    scenario.version === 2 && scenario.id === policy?.scenario.id);
  const mixedMarket = exampleEntries.find(({ scenario }) => scenario.label === "Covered ADU policy · mixed financing" &&
    scenario.version === 3 && scenario.id === policy?.scenario.id);
  const shortcuts = [
    ...(neutral && policy ? [{ label: "Compare policy exposure", reference: neutral.key, alternative: policy.key }] : []),
    ...(policy && market ? [{ label: "Compare financing conditions", reference: policy.key, alternative: market.key }] : []),
    ...(policy && mixedMarket ? [{ label: "Compare mixed financing", reference: policy.key, alternative: mixedMarket.key }] : []),
  ];
  const explicit = selection.reference !== undefined || selection.alternative !== undefined;
  const reference = explicit ? entries.find(({ key }) => key === selection.reference) : neutral;
  const alternative = explicit ? entries.find(({ key }) => key === selection.alternative) : policy;
  const pair = { reference: reference?.key, alternative: alternative?.key };
  if (!explicit && (!reference || !alternative)) return { groups, pair, shortcuts };
  if (!reference || !alternative || reference.releaseId !== alternative.releaseId || reference.key === alternative.key) {
    return { groups, pair, shortcuts, error: "Choose two different versions from the same model release linked to this case." };
  }
  try {
    const [comparison, release] = await Promise.all([
      compareStructuralScenarios(reader, reference.scenario, alternative.scenario),
      example?.id === reference.releaseId ? example : getRelease(reader, reference.releaseId),
    ]);
    const specification = release.snapshot.structuralModel?.specification;
    const statewidePopulation = release.snapshotSha256 === comparison.release.snapshotSha256 && specification?.populationIndexed
      ? specification.population : undefined;
    return { groups, pair, shortcuts, comparison, statewidePopulation, causalAssumptions: specification?.causalAssumptions,
      illustrative: comparison.release.id === example?.id };
  } catch (error) {
    if (error instanceof KnowledgeWriteError) return { groups, pair, shortcuts, error: error.message };
    throw error;
  }
}

export async function loadCaseScenarioArchive(
  reader: ReturnType<typeof knowledgeReader>, evaluation: StructuralInterventionEvaluation,
  research: Awaited<ReturnType<typeof readRegistration>>, selection: ScenarioSelection,
) {
  const { outcome, forecasts } = evaluation.snapshot;
  const releases = new Map<string, Pick<ReleaseSummary, "id" | "title" | "version">>(
    (research?.modelReleases ?? []).map((release) => [release.id, release]));
  for (const { release } of forecasts) releases.set(release.id, release);
  const versions = await listReleases(reader, { domain: outcome.dataset.domain, framework: "adu-temporal-scenarios" });
  const first = versions.find(({ version }) => version === 1);
  let example;
  if (first) {
    const release = await getRelease(reader, first.id);
    const specification = release.snapshot.structuralModel?.specification;
    if (specification?.timeIndexed && specification.populationIndexed && forecasts.every(({ release: origin }) =>
      release.snapshot.entities.some(({ kind, definition }) => kind === "scientific_release" && definition.artifactRecord.id === origin.id))) {
      example = release;
      releases.set(release.id, release);
    }
  }
  return loadScenarioArchive(reader, [...releases.values()], selection, example);
}

export async function loadAduWorkspace(selection: ScenarioSelection) {
  const data = await readMassachusettsAduCase();
  const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
  if (data.status !== "ready" || !databaseUrl) return { data, research: null, archive: null, explanations: [], labor: null, evidenceChart: null };
  const reader = knowledgeReader(databaseUrl);
  const [research, explanations, labor, evidenceChart] = await Promise.all([
    readRegistration(reader), readExplanations(reader, data.evaluation),
    loadLaborExploration(reader, data.evaluation).catch((error: unknown) => {
      console.error("ADU labor exploration read failed.", error instanceof Error ? error.message : undefined);
      return null;
    }),
    loadEvidenceVisualization(reader, data),
  ]);
  const archive = await loadCaseScenarioArchive(reader, data.evaluation, research, selection).catch(() => {
    console.error("ADU scenario archive read failed.");
    return null;
  });
  return { data, research, archive, explanations, labor, evidenceChart };
}
