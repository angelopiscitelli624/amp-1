import type { Metadata } from "next";
import Link from "next/link";
import { loadPolicyLifecycleReport } from "@/src/knowledge/policy-lifecycle-report";
import { massachusettsAduRecordsPath } from "../../knowledge/locations";
import { LifecycleReport } from "../lifecycle-report";
import { caseId, readNycPolicyReport } from "./read-report";

export const metadata: Metadata = {
  title: "Published records · NYC congestion pricing",
  description: "Inspect the authorization, forecast, rollout, and observed entries for the launch of NYC congestion pricing.",
};

export default async function NycCongestionPricingPage() {
  const report = await loadPolicyLifecycleReport(caseId, readNycPolicyReport);
  return <LifecycleReport title="NYC congestion pricing published records"
    description="The January 2025 launch of the Central Business District Tolling Program in Manhattan."
    report={report} navigation={<Link href={massachusettsAduRecordsPath}>Massachusetts ADU published records</Link>} />;
}
