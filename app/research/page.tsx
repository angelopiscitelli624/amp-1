import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { knowledgeReader } from "@/src/knowledge/graph";
import { listResearchQuestions, readResearchQuestion } from "@/src/knowledge/research";
import { readResearchRevision } from "@/src/knowledge/research-revisions";
import { KnowledgeWriteError, slug, uuid } from "@/src/knowledge/write-input";
import { massachusettsAduCasePath, massachusettsAduResearchSlug, massachusettsAduWorkspacePath, researchQuestionPath } from "../knowledge/locations";
import { SiteHeader } from "../site-navigation";
import { AttributionName } from "./attribution-name";
import site from "../site.module.css";
import { evidenceQualityPath, evidenceRecordPath } from "./evidence-links";
import styles from "./research.module.css";
import { StudyFindings } from "./study-findings";

export const metadata: Metadata = {
  title: "Research World · Cognition Architecture",
  description: "Explore questions, hypotheses, and study registrations alongside their model and evidence records.",
};

const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });

async function readPage(selected: string | undefined, reviewId: string | undefined) {
  await connection();
  const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
  if (!databaseUrl) return null;
  try {
    const reader = knowledgeReader(databaseUrl);
    if (reviewId !== undefined) return { review: await readResearchRevision(reader, uuid({ reviewId }, "reviewId")) };
    const questions = await listResearchQuestions(reader);
    const detail = selected ? await readResearchQuestion(reader, slug({ selected }, "selected")) : null;
    return { questions, detail };
  } catch (error) {
    if (error instanceof KnowledgeWriteError && (error.status === 400 || error.status === 404)) notFound();
    console.error("Research World read failed.", error instanceof Error && "code" in error ? error.code : undefined);
    return null;
  }
}

function QuestionDetail({ detail }: { detail: Awaited<ReturnType<typeof readResearchQuestion>> }) {
  const { question, hypotheses, studies, modelReleases, evidenceQuality } = detail;
  const models = new Map(modelReleases.map((release) => [release.id, release]));
  const hypothesesById = new Map(hypotheses.map((hypothesis) => [hypothesis.id, hypothesis]));
  const qualityVersions = new Map(evidenceQuality.map(({ studyId, evidence, version }) =>
    [`${studyId}/${evidence.kind}/${evidence.id}`, version]));
  return <section className={styles.detail} aria-labelledby="research-question">
    <h2 id="research-question">{question.question}</h2>
    <p>{question.scope}</p>
    {question.slug === massachusettsAduResearchSlug && <p>
      <Link href={massachusettsAduWorkspacePath}>Open the Massachusetts ADU research workspace</Link>
      {" · "}<Link href={massachusettsAduCasePath}>View the Massachusetts ADU policy case</Link>
    </p>}
    <section className={styles.records} aria-labelledby="research-hypotheses">
      <h3 id="research-hypotheses">Hypotheses</h3>
      {hypotheses.length === 0 && <p>No hypotheses have been linked to this question.</p>}
      {hypotheses.map(({ id, slug, label, hypothesis, definition }) => <article key={id} id={`hypothesis-${slug}`} className={styles.card}>
        <h4>{label}</h4>
        <dl>
          <dt>Prediction</dt><dd>{hypothesis.prediction}</dd>
          <dt>Falsification criterion</dt><dd>{hypothesis.falsificationCriterion}</dd>
          <dt>Definition revision</dt><dd>{definition.revision}</dd>
        </dl>
      </article>)}
    </section>
    <StudyFindings detail={detail} />
    <section className={styles.records} aria-labelledby="research-studies">
      <h3 id="research-studies">Study registrations</h3>
      {studies.length === 0 && <p>No studies have been registered for this question.</p>}
      {studies.map((study) => <article key={study.id} id={`study-${study.slug}`} className={styles.card}>
        <h4>{study.title}</h4>
        <p className={styles.registration}><span>{study.timing} study</span> · Recorded <time dateTime={study.provenance.createdAt}>
          {date.format(new Date(study.provenance.createdAt))}
        </time></p>
        <dl>
          <dt>Registered by</dt><dd><AttributionName provenance={study.provenance} /></dd>
          <dt>Design</dt><dd>{study.design}</dd>
          <dt>Population</dt><dd>{study.population.description}</dd>
          <dt>Geography</dt><dd>{study.population.geography}</dd>
          <dt>Period</dt><dd>{study.population.period}</dd>
          <dt>Evidence collection</dt><dd>{study.evidenceCollection}</dd>
          <dt>Analysis plan</dt><dd>{study.analysisPlan}</dd>
          <dt>Limitations</dt><dd>{study.limitations}</dd>
        </dl>
        {study.hypothesisIds.length > 0 && <><h5>Hypotheses investigated</h5><ul>
          {study.hypothesisIds.map((id) => {
            const hypothesis = hypothesesById.get(id)!;
            return <li key={id}><a href={`#hypothesis-${hypothesis.slug}`}>{hypothesis.label}</a></li>;
          })}
        </ul></>}
        {study.releases.length > 0 && <><h5>Published model releases</h5><ul>
          {study.releases.map(({ id }) => {
            const release = models.get(id)!;
            return <li key={id}><a href={`/api/knowledge/releases/${id}`}>{release.title} · v{release.version}</a>
              {" · Published by "}<AttributionName provenance={release.provenance} /></li>;
          })}
        </ul></>}
        {study.operationalizations.length > 0 && <><h5>Operationalizations</h5><ul>
          {study.operationalizations.map((pin) => pin.kind === "binary"
            ? <li key={pin.id}>Binary operationalization <code>{pin.id}</code></li>
            : <li key={`${pin.releaseId}/${pin.index}`}><a href={`/api/knowledge/releases/${pin.releaseId}`}>
              {models.get(pin.releaseId)!.title} · Gaussian measurement {pin.index}
            </a></li>)}
        </ul></>}
        {study.evidence.length > 0 && <details className={styles.evidenceDisclosure} open={study.evidence.length <= 10}>
          <summary>Evidence records ({study.evidence.length})</summary><ul>
          {study.evidence.map((evidence) => {
            const { id, kind, role, label } = evidence;
            const version = qualityVersions.get(`${study.id}/${kind}/${id}`);
            return <li key={`${kind}/${id}`}>
              <a href={evidenceRecordPath(evidence)}>{label}</a> <span className={styles.role}>· {role}</span>
              {version !== undefined && <div>
                <Link href={evidenceQualityPath(study.id, evidence, version)}
                  aria-label={`Quality assessment v${version} for ${label}`}>Quality assessment · v{version}</Link>
              </div>}
            </li>;
          })}
        </ul></details>}
        {study.evaluationSlug && <p><a href={`/api/knowledge/structural-intervention-evaluations?slug=${study.evaluationSlug}`}>
          Original retrospective evaluation
        </a></p>}
      </article>)}
    </section>
  </section>;
}

export default async function ResearchPage({ searchParams }: {
  searchParams: Promise<{ question?: string | string[]; review?: string | string[] }>;
}) {
  const { question, review } = await searchParams;
  if (Array.isArray(question) || Array.isArray(review)) notFound();
  const data = await readPage(question, review);
  if (data?.review) redirect(researchQuestionPath(data.review.questionSlug, `revision-${data.review.id}`));
  return <div className={site.site}>
    <SiteHeader research />
    <main className={`${site.container} ${styles.page}`}>
      <header className={styles.intro}>
        <h1>Research World</h1>
        <p>Follow a research question through its hypotheses, study designs, model releases, and evidence.</p>
      </header>
      {!data ? <p>Research records are temporarily unavailable.</p> : data.questions.length === 0
        ? <p>No research questions have been registered. <Link href={massachusettsAduCasePath}>Explore the Massachusetts ADU policy case.</Link></p>
        : <div className={styles.workspace}>
          <nav className={styles.questions} aria-label="Research questions">
            <h2>Research questions</h2>
            <ul>{data.questions.map(({ slug, question: title }) => <li key={slug}>
              <Link href={{ pathname: "/research", query: { question: slug } }}
                aria-current={slug === question ? "page" : undefined}>{title}</Link>
            </li>)}</ul>
          </nav>
          {data.detail ? <QuestionDetail detail={data.detail} /> : <p>Select a question to see its hypotheses and studies.</p>}
        </div>}
    </main>
  </div>;
}
