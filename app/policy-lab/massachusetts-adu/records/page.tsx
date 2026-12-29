import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { loadPolicyLifecycleReport } from "@/src/knowledge/policy-lifecycle-report";
import { KnowledgeWriteError } from "@/src/knowledge/write-input";
import {
  massachusettsAduCasePath, massachusettsAduReportPath, massachusettsAduResearchPath,
  massachusettsAduResearchSlug, massachusettsAduWorkspacePath, nycCongestionPricingPath, researchQuestionPath,
} from "../../../knowledge/locations";
import { LifecycleReport } from "../../lifecycle-report";
import { loadAduReport } from "../workspace/report/load-report";
import workspace from "../workspace/workspace.module.css";
import { caseId, readAduPolicyReport } from "./read-report";
import styles from "./records.module.css";

export const metadata: Metadata = {
  title: "Published records · Massachusetts ADU reform",
  description: "Inspect the exact public evidence records, model releases, scenario versions, and review decisions for the Massachusetts ADU case.",
};

const researchPath = (anchor: string) => researchQuestionPath(massachusettsAduResearchSlug, anchor);
const releasePath = (id: string) => `/api/knowledge/releases/${id}`;

export default async function MassachusettsAduRecordsPage({ searchParams }: {
  searchParams: Promise<{ forecast?: string | string[] }>;
}) {
  const [records, { forecast }] = await Promise.all([loadAduReport({}), searchParams]);
  if (Array.isArray(forecast)) notFound();
  const report = await loadPolicyLifecycleReport(caseId, () => readAduPolicyReport(records, forecast)).catch((error: unknown) => {
    if (error instanceof KnowledgeWriteError && error.status === 404) notFound();
    throw error;
  });
  const snapshot = records?.evaluation.snapshot;
  const research = records?.research;
  const publishedReviews = research?.revisions.filter(({ candidate }) => candidate !== null) ?? [];
  const releases = new Map(snapshot?.forecasts.map(({ release }) => [release.id, release]));
  const archivedScenarios = records?.archive?.groups ?? [];
  const studyTitles = new Map(research?.studies.map(({ id, title }) => [id, title]));

  return <LifecycleReport title="Massachusetts ADU published records"
    description="Inspect published evidence, models, and decisions without signing in. Posting comments and changing scientific records require an authorized contributor credential."
    report={report} breadcrumb={{ href: massachusettsAduCasePath, label: "Massachusetts ADU case" }}
    navigation={<>
      <Link href={massachusettsAduWorkspacePath}>Research workspace</Link>
      {records && <Link href={massachusettsAduReportPath}>Scientific report</Link>}
      {research && <Link href={massachusettsAduResearchPath}>Research question</Link>}
      <Link href={nycCongestionPricingPath}>NYC congestion pricing published records</Link>
    </>}>
      {records && snapshot && <div className={styles.grid}>
        <section className={workspace.section} aria-labelledby="public-model-releases">
          <h2 id="public-model-releases">Model releases</h2>
          <ul className={styles.records}>
            {[...releases.values()].map((release) => <li key={release.id}>
              <a href={releasePath(release.id)}>{release.title} · v{release.version}</a>
              <span>Snapshot SHA-256 <code>{release.snapshotSha256}</code></span>
            </li>)}
            {publishedReviews.flatMap(({ candidate }) => candidate && !releases.has(candidate.release.id) ? [<li key={candidate.release.id}>
              <a href={releasePath(candidate.release.id)}>{candidate.release.title} · v{candidate.release.version}</a>
              <span>Published candidate · Snapshot SHA-256 <code>{candidate.release.snapshotSha256}</code></span>
            </li>] : [])}
          </ul>
        </section>
        <section className={workspace.section} aria-labelledby="public-scenarios">
          <h2 id="public-scenarios">Scenario versions</h2>
          {archivedScenarios.length ? archivedScenarios.map(({ release, scenarios }) => <details key={release.id}>
            <summary>{release.title} · Model v{release.version}</summary>
            <p className={styles.groupLink}><a href={releasePath(release.id)}>Model release for these scenarios</a></p>
            <ul className={styles.records}>{scenarios.map(({ id, version, label }) => <li key={`${id}:${version}`}>
              <a href={`/api/knowledge/structural-scenarios/${id}?version=${version}`}>{label} · v{version}</a>
            </li>)}</ul>
          </details>) : <p>No scenario versions are available for this case.</p>}
        </section>
        <section className={workspace.section} aria-labelledby="public-research">
          <h2 id="public-research">Studies, findings, and reviews</h2>
          {research ? <ul className={styles.records}>
            {research.studies.map(({ id, slug, title }) => <li key={id}><Link href={researchPath(`study-${slug}`)}>{title}</Link></li>)}
            {research.findings.map(({ id, result, studyId }) => <li key={id}>
              <Link href={researchPath(`finding-${id}`)}>{result}</Link><span>{studyTitles.get(studyId)}</span>
            </li>)}
            {publishedReviews.map(({ id, decision }) => <li key={id}>
              <Link href={researchPath(`revision-${id}`)}>Scientific revision review</Link>
              <span>{decision?.decision === "retain-parent" ? "Retain parent" :
                decision?.decision === "adopt-successor" ? "Adopt successor" : "Published candidate awaiting decision"}</span>
              <a href={`/api/knowledge/research/revisions?reviewId=${id}`}>Review and decision record (JSON)</a>
            </li>)}
          </ul> : <p>The research registry is currently unavailable.</p>}
        </section>
      </div>}
  </LifecycleReport>;
}
