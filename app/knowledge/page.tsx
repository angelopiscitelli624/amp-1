import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { readKnowledgeCatalog } from "@/src/knowledge/catalog";
import { knowledgeReader } from "@/src/knowledge/graph";
import { readInterventionReleaseDecision } from "@/src/knowledge/release-activation";
import { uuid } from "@/src/knowledge/write-input";
import { AcquisitionHistory } from "./acquisition-history";
import { domainPath, housingDomain, starterFramework } from "./locations";
import { KnowledgeWorkspace } from "./workspace";

export const metadata: Metadata = {
  title: "Knowledge Workspace · Cognition Architecture",
  description: "Explore scientific claims and compare framework revisions.",
};

function slug(value: string | string[] | undefined) {
  return typeof value === "string" && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(value) && value.length <= 100 ? value : undefined;
}

async function interventionDecision(studyId: string | string[] | undefined) {
  const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
  if (!databaseUrl || typeof studyId !== "string") return undefined;
  try {
    return await readInterventionReleaseDecision(knowledgeReader(databaseUrl), uuid({ studyId }, "studyId")) ?? undefined;
  } catch {
    return undefined;
  }
}

export default async function KnowledgePage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const selectedDomain = slug(query.domain);
  const selectedFramework = slug(query.framework);
  if (!selectedDomain && !selectedFramework && !query.revision && !query.view) {
    redirect("/#domains");
  }
  const domain = selectedDomain ?? housingDomain;
  const historyView = query.view === "history";
  const catalog = historyView ? null : await readKnowledgeCatalog(domain);
  const entry = catalog?.[0];
  const preferred = domain === housingDomain && entry?.frameworks.some((item) => item.slug === starterFramework)
    ? starterFramework : entry?.frameworks[0]?.slug;
  const framework = selectedFramework ?? preferred;
  if (!framework && catalog) redirect(entry ? domainPath(domain) : "/#domains");

  const initialFramework = framework ?? starterFramework;
  const choices = entry?.frameworks ?? [];
  const frameworks = choices.some((item) => item.slug === initialFramework)
    ? choices : [...choices, { slug: initialFramework, name: initialFramework.replaceAll("-", " ") }];
  const revision = query.revision;
  const initialRevision = typeof revision === "string" &&
    /^[1-9][0-9]*$/.test(revision) && Number(revision) <= 2_147_483_647 ? revision : "";
  const initialView = query.view === "history" || query.view === "releases" ||
    (query.view === "inference" && domain === housingDomain) ? query.view : "graph";
  const evidenceIds = typeof query.evidenceId === "string" ? [query.evidenceId] : query.evidenceId ?? [];
  const finalEvidenceId = typeof query.finalEvidenceId === "string" ? query.finalEvidenceId.trim() : "";
  const numeratorReleaseId = typeof query.numeratorReleaseId === "string" ? query.numeratorReleaseId.trim() : "";
  const denominatorReleaseId = typeof query.denominatorReleaseId === "string" ? query.denominatorReleaseId.trim() : "";
  const studyDecision = initialView === "releases" ? await interventionDecision(query.interventionStudyId) : undefined;

  return <KnowledgeWorkspace key={`${domain}/${initialFramework}/${initialRevision}/${initialView}/${evidenceIds.join(",")}/${studyDecision?.interventionStudyId ?? ""}`} domain={domain}
    frameworks={frameworks} initialFramework={initialFramework} initialRevision={initialRevision}
    initialView={initialView} initialEvidenceIds={evidenceIds} studyDecision={studyDecision}
    acquisitionHistory={historyView ? <AcquisitionHistory domain={domain} framework={initialFramework} revision={initialRevision}
      finalEvidenceId={finalEvidenceId} numeratorReleaseId={numeratorReleaseId} denominatorReleaseId={denominatorReleaseId}
      evidenceIds={evidenceIds} numeratorModelPrior={query.numeratorModelPrior} modelPriorRationale={query.modelPriorRationale} /> : undefined} />;
}
