export const policyLifecycleStages = {
  authorization: "Policy authorization",
  forecast: "Forecast",
  implementation: "Implementation",
  observation: "Observed outcomes",
  prediction: "Predictive evaluation",
  causality: "Causal evaluation",
} as const;

type Stage = keyof typeof policyLifecycleStages;
export type PolicyReportReference = {
  caseId: string;
  label: string;
  href: string;
  detail?: string;
  identifier?: string;
};

type ReportStage = {
  status: "recorded" | "unavailable" | "pending";
  description: string;
  references?: PolicyReportReference[];
  dailySeries?: { columns: string[]; rows: { date: string; values: number[] }[] };
};

export type PolicyReport = {
  caseId: string;
  stages: Record<Stage, ReportStage>;
};

export async function loadPolicyLifecycleReport(caseId: string, read: () => Promise<PolicyReport>): Promise<PolicyReport> {
  const report = await read();
  if (report.caseId !== caseId || Object.values(report.stages).some(({ references }) =>
    references?.some((reference) => reference.caseId !== caseId))) {
    throw new Error("Policy report contains a record from another case.");
  }
  return report;
}
