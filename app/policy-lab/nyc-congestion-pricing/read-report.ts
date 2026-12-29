import "server-only";

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { connection } from "next/server";
import provenance from "../../../public/evidence/nyc-congestion-pricing/mta-january-2025-provenance.json";
import { listCausalPanelEvaluations } from "@/src/knowledge/causal-panel-assessment";
import { knowledgeReader } from "@/src/knowledge/graph";
import { readInterventionForecast } from "@/src/knowledge/intervention-forecast-protocol";
import { listPolicyFindingLinks } from "@/src/knowledge/research-findings";
import { listInterventionEvaluations, readInterventionEvaluation } from "@/src/knowledge/intervention-outcome-evaluation";
import type { PolicyReport } from "@/src/knowledge/policy-lifecycle-report";
import { replayNycCongestionObservations } from "@/src/knowledge/nyc-congestion-pricing-observations";
import { KnowledgeWriteError } from "@/src/knowledge/write-input";

export const caseId = "nyc-congestion-pricing";
const evidencePath = "/evidence/nyc-congestion-pricing";
const count = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 2 });
const forecastSlug = "nyc-crz-february-2027-phase-one";

async function readFebruaryForecast() {
  await connection();
  const url = process.env.KNOWLEDGE_DATABASE_URL;
  if (!url) return null;
  try {
    const reader = knowledgeReader(url);
    const forecast = await readInterventionForecast(reader, forecastSlug);
    const scope = await reader.query<{ id: string }>("select id from scientific_knowledge.domains where slug = $1", [caseId]);
    if (forecast.domainId !== scope.rows[0]?.id || forecast.protocol.version !== 2 || forecast.protocol.outcomes[0].feed.kind !== "observed") {
      throw new Error("The registered forecast does not belong to this live policy case.");
    }
    const { evaluations } = await listInterventionEvaluations(reader, { domain: caseId, forecastSlug });
    const evaluation = evaluations[0] ? await readInterventionEvaluation(reader, forecastSlug, evaluations[0].slug) : null;
    return { forecast, evaluation };
  } catch (error) {
    if (!(error instanceof KnowledgeWriteError && error.status === 404)) console.error("NYC continuation forecast read failed.");
    return null;
  }
}

async function readCausalAssessments() {
  const url = process.env.KNOWLEDGE_DATABASE_URL;
  if (!url) return [];
  try {
    return (await listCausalPanelEvaluations(knowledgeReader(url), caseId)).evaluations;
  } catch {
    console.error("NYC causal assessment index read failed.");
    return [];
  }
}

export async function readNycPolicyReport(): Promise<PolicyReport> {
  const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
  const [csv, live, causal, findings] = await Promise.all([
    readFile(join(process.cwd(), "public/evidence/nyc-congestion-pricing/mta-january-2025.csv")),
    readFebruaryForecast(), readCausalAssessments(),
    databaseUrl ? listPolicyFindingLinks(knowledgeReader(databaseUrl), caseId).catch(() => []) : [],
  ]);
  const findingLinks = (kind: typeof findings[number]["kind"]) => findings.filter((finding) => finding.kind === kind)
    .map(({ id, questionSlug }) => ({ caseId, label: "Research finding and review",
      href: `/research?question=${encodeURIComponent(questionSlug)}#finding-${id}` }));
  const prediction = live?.forecast.predictions[0].forecasts[0];
  const result = live?.evaluation?.snapshot.outcomes[0];
  const outcomeDescription = result?.status === "scored"
    ? `The February 2027 observed mean was ${count.format(result.evidence.observation.value)} entries per day.`
    : result?.status === "missing" ? `February 2027 was unscored. ${result.detail}`
      : "The February 2027 forecast awaits an eligible post-window observation and implementation report.";
  const { daily, average, intervals, sourceRows } = replayNycCongestionObservations(csv);
  const benchmark = provenance.benchmark.averageDailyCrzEntries;
  const difference = benchmark - average;

  return { caseId, stages: {
    authorization: { status: "recorded",
      description: "The MTA Bridges and Tunnels Board adopted the phased toll schedule on November 18, 2024. FHWA approved the reevaluation and conferred tolling authority on November 21.",
      references: [{ caseId, label: "MTA authorization disclosure", href: "https://www.mta.info/document/165871#page=3" }],
    },
    forecast: { status: "recorded",
      description: prediction
        ? `The registered February 2027 forecast under continued Phase 1 is ${count.format(prediction.forecastMean)} entries per day, with a nominal 95% predictive interval of ${count.format(prediction.predictiveInterval95.lower)} to ${count.format(prediction.predictiveInterval95.upper)}. The prior-year February benchmark is ${count.format(prediction.referenceMean)} entries per day.`
        : "The November 2024 external planning projection estimated 13.4% fewer daily Manhattan CBD vehicle entries for the $9 peak-auto toll phase, against a modeled 2023 no-action baseline.",
      references: [
        ...(prediction ? [
          { caseId, label: "February 2027 forecast registration (JSON)", href: `/api/knowledge/intervention-forecasts?slug=${forecastSlug}` },
          { caseId, label: "Pinned NYC scientific release", href: `/api/knowledge/releases/${prediction.release.id}`,
            identifier: prediction.release.snapshotSha256 },
        ] : []),
        { caseId, label: "Archived MTA projection · Table 2.2", href: "https://www.mta.info/document/158191#page=15",
          detail: prediction ? "External pre-launch projection of a 13.4% reduction in daily CBD vehicle entries against a modeled 2023 no-action baseline." : undefined },
      ],
    },
    implementation: { status: "recorded",
      description: "Tolling began January 5, 2025. The launch schedule varied by vehicle class and time of day, with credits and exemptions. The entry feed measures crossings and lacks the exemption and payment details needed to measure toll revenue.",
      references: [{ caseId, label: "MTA launch and operations report", href: provenance.benchmark.sourceUrl }],
    },
    observation: { status: "recorded",
      description: `${result?.status === "scored" ? `${outcomeDescription} ` : ""}The pinned MTA extract averages ${count.format(average)} Congestion Relief Zone entries per day from January 5 through 31, 2025. It covers ${count.format(intervals)} ten-minute intervals and ${count.format(sourceRows)} source rows. The February 2025 board report gives ${count.format(benchmark)} per day, ${count.format(difference)} more per day (${percent.format(difference / benchmark)} of the reported average). The public feed was retrieved in December 2026 and the report does not identify its input snapshot. The discrepancy is unresolved.`,
      references: [
        ...(result?.status === "scored" ? [{ caseId, label: "Pinned February 2027 outcome evidence",
          href: `/api/knowledge/dataset-evidence/${result.evidence.id}` }] : []),
        { caseId, label: "Pinned MTA extract (CSV)", href: `${evidencePath}/mta-january-2025.csv`, identifier: provenance.sha256 },
        { caseId, label: "Extract query, field definitions, and transformation (JSON)", href: `${evidencePath}/mta-january-2025-provenance.json`,
          detail: `${provenance.transformation.id} v${provenance.transformation.version} · Retrieved ${provenance.retrievedAt}` },
        { caseId, label: "New York Open Data series", href: provenance.sourceUrl },
        { caseId, label: "MTA February 2025 benchmark", href: provenance.benchmark.sourceUrl },
      ],
      dailySeries: { columns: ["Zone entries", "Excluded-roadway entries"], rows: daily },
    },
    prediction: { status: result?.status === "scored" ? "recorded" : live && !result ? "pending" : "unavailable",
      description: live ? `Predictive evaluation under continued Phase 1. ${outcomeDescription}`
        : "The planning projection is a relative change in modeled CBD entries. The launch series measures absolute zone entries for a specific period. A comparable geographic scope, period, and baseline are required for scoring.",
      references: [...(live?.evaluation ? [{
        caseId, label: "February 2027 outcome evaluation", href: `/policy-lab/evaluations?forecast=${forecastSlug}&evaluation=${live.evaluation.slug}`,
      }] : []), ...findingLinks("predictive-outcome")],
    },
    causality: { status: causal.length ? "recorded" : "pending",
      description: causal.length ? "The road-speed assessments compare monitored roads in the zone with a weighted panel of donor metros."
        : "The road-speed assessment is pending an authorized NPMRDS panel and verified coverage for the monitored roads and donor metros.",
      references: [...(causal.length ? causal.map(({ slug, identification }) => ({
        caseId, label: "Road-speed causal assessment", href: `/policy-lab/causal-evaluations?caseSlug=${caseId}&slug=${slug}`,
        detail: identification === "conditional" ? "Identification conditional on design assumptions" : "Causal identification uncertain",
      })) : [{ caseId, label: "NYC causal evaluations", href: `/policy-lab/causal-evaluations?caseSlug=${caseId}` },
        { caseId, label: "RITIS data access requirements", href: "https://ritis.org/access" }]), ...findingLinks("causal-panel")],
    },
  } };
}
