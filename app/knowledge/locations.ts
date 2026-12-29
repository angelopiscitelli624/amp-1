export const housingDomain = "housing-affordability";
export const starterFramework = "supply-constraints";
export const policyLabPath = "/policy-lab";
export const massachusettsAduCasePath = `${policyLabPath}/massachusetts-adu`;
export const massachusettsAduWorkspacePath = `${massachusettsAduCasePath}/workspace`;
export const massachusettsAduReportPath = `${massachusettsAduWorkspacePath}/report`;
export const massachusettsAduRecordsPath = `${massachusettsAduCasePath}/records`;
export const nycCongestionPricingPath = `${policyLabPath}/nyc-congestion-pricing`;
export const massachusettsAduResearchSlug = "massachusetts-adu-rent-burden";
export const massachusettsAduResearchStudy = "2025-retrospective-replay";
export const massachusettsAduResearchPath = `/research?question=${massachusettsAduResearchSlug}`;

export function researchQuestionPath(question: string, section: string) {
  return `/research?${new URLSearchParams({ question })}#${encodeURIComponent(section)}`;
}

export function holdoutComparisonReportPath(holdoutId: string) {
  return `/knowledge/comparison-reports?${new URLSearchParams({ holdoutId })}`;
}

export function domainPath(domain: string) {
  return `/domains/${encodeURIComponent(domain)}`;
}

export function domainWorkspacePath(domain: string) {
  return `/knowledge?${new URLSearchParams({ domain })}`;
}

export function frameworkPath(domain: string, framework: string, view?: "inference" | "releases" | "history", revision?: string) {
  const query = new URLSearchParams({ domain, framework });
  if (view) query.set("view", view);
  if (revision) query.set("revision", revision);
  return `/knowledge?${query}`;
}

export function successorPath(finalEvidenceId: string, decisionEvidenceId?: string) {
  const query = new URLSearchParams({ finalEvidenceId });
  if (decisionEvidenceId) query.set("decisionEvidenceId", decisionEvidenceId);
  return `/knowledge/successor?${query}`;
}

export function interventionStudyPath(pin: { domain: string; framework: string } | { releaseId: string } | { studyId: string } | { comparisonSourceStudyId: string } | { requestedByStudyId: string }) {
  return `/knowledge/interventions?${new URLSearchParams(pin)}`;
}

export function interventionSuccessorPath(studyId: string) {
  return `/knowledge/interventions/successor?${new URLSearchParams({ studyId })}`;
}
import type { HousingInformationGain } from "@/src/knowledge/information-gain-types";


export function informationGainTracePath({ baseline, evidence, version }: HousingInformationGain) {
  const [supply, financing, financingFollowUp, supplyFollowUp] = evidence;
  const query = new URLSearchParams({
    version: String(version), supplyReleaseId: baseline.supply.release.id, demandReleaseId: baseline.demand.release.id,
    supplyEvidenceId: supply.id, financingEvidenceId: financing.id,
  });
  if (financingFollowUp) query.set("followUpEvidenceId", financingFollowUp.id);
  if (supplyFollowUp) query.set("supplyFollowUpEvidenceId", supplyFollowUp.id);
  const path = supplyFollowUp ? "/follow-up/supply" : financingFollowUp ? "/follow-up" : "";
  return `/api/knowledge/inference/information-gain${path}?${query}`;
}
