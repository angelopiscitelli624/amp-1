import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { knowledgeReader } from "@/src/knowledge/graph";
import {
  evidenceQualityDimensions, evidenceQualityStatuses, readEvidenceQuality, readEvidenceQualitySelector,
} from "@/src/knowledge/evidence-quality";
import { KnowledgeWriteError } from "@/src/knowledge/write-input";
import { SiteHeader } from "../../site-navigation";
import site from "../../site.module.css";
import { evidenceQualityPath, evidenceRecordPath } from "../evidence-links";
import styles from "../research.module.css";

export const metadata: Metadata = {
  title: "Evidence quality · Research World",
  description: "Inspect the individual findings and version history of an evidence-quality assessment.",
};

const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const dimensions = Object.keys(evidenceQualityDimensions) as (keyof typeof evidenceQualityDimensions)[];

async function readPage(query: Record<string, string | string[] | undefined>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (Array.isArray(value)) notFound();
    if (value !== undefined) params.set(key, value);
  }
  try {
    const { version, ...pin } = readEvidenceQualitySelector(params);
    const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
    return databaseUrl ? await readEvidenceQuality(knowledgeReader(databaseUrl), pin, version) : null;
  } catch (error) {
    if (error instanceof KnowledgeWriteError && (error.status === 400 || error.status === 404)) notFound();
    console.error("Evidence-quality assessment read failed.", error instanceof Error && "code" in error ? error.code : undefined);
    return null;
  }
}

function AssessmentDetail({ data }: { data: NonNullable<Awaited<ReturnType<typeof readPage>>> }) {
  const { assessment, history, sourceVersion, study } = data;
  const { evidence, studyId, version, provenance } = assessment;
  return <>
    <header className={styles.intro}>
      <Link href={{ pathname: "/research", query: { question: study.questionSlug }, hash: `study-${study.slug}` }}>
        {study.title}
      </Link>
      <h1>Evidence quality</h1>
      <p>{study.label} · {study.role}</p>
    </header>
    <div className={styles.workspace}>
      <aside className={styles.questions}>
        <h2>Evidence reviewed</h2>
        <p><a href={evidenceRecordPath(evidence)}>Open exact evidence record</a></p>
        {sourceVersion && <dl className={styles.evidenceVersion}>
          <dt>Dataset version</dt><dd>{sourceVersion.datasetSlug} · v{sourceVersion.datasetVersion}</dd>
          <dt>Source row</dt><dd>{sourceVersion.rowKey}</dd>
          <dt>Transformation</dt><dd>{sourceVersion.transformationSlug} · v{sourceVersion.transformationVersion}</dd>
        </dl>}
        <nav className={styles.versionHistory} aria-label="Assessment versions">
          <h2>Assessment history</h2>
          <ul>{history.map((entry) => <li key={entry.version}>
            <Link href={evidenceQualityPath(studyId, evidence, entry.version)}
              aria-current={entry.version === version ? "page" : undefined}>
              Version {entry.version} · {date.format(new Date(entry.provenance.createdAt))}
            </Link>
          </li>)}</ul>
        </nav>
      </aside>
      <section className={styles.detail} aria-labelledby="assessment-version">
        <h2 id="assessment-version">Assessment v{version}</h2>
        <p>Recorded by {provenance.author} · <time dateTime={provenance.createdAt}>{date.format(new Date(provenance.createdAt))}</time></p>
        <p><strong>Source</strong> {provenance.source}</p>
        <p><strong>Rationale</strong> {provenance.rationale}</p>
        <div className={styles.dimensionGrid}>
          {dimensions.map((key) => {
            const { status, finding } = assessment.dimensions[key];
            return <section key={key} id={key} className={styles.card} aria-labelledby={`${key}-heading`}>
              <h3 id={`${key}-heading`}><a href={`#${key}`}>{evidenceQualityDimensions[key]}</a></h3>
              <p className={styles.dimensionStatus}>{evidenceQualityStatuses[status]}</p>
              <p>{finding}</p>
            </section>;
          })}
        </div>
      </section>
    </div>
  </>;
}

export default async function EvidenceQualityPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const data = await readPage(await searchParams);
  return <div className={site.site}>
    <SiteHeader research />
    <main className={`${site.container} ${styles.page}`}>
      {data ? <AssessmentDetail data={data} /> : <>
        <header className={styles.intro}><h1>Evidence quality</h1></header>
        <p>Evidence-quality assessments are temporarily unavailable.</p>
      </>}
    </main>
  </div>;
}
