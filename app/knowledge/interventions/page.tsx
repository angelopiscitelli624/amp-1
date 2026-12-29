import Link from "next/link";
import { studyModel } from "@/src/knowledge/binary-intervention-model";
import { interventionStudyParticipantLimit, listInterventionStudies, loadRequestedInterventionStudy, readInterventionStudy } from "@/src/knowledge/binary-intervention-study";
import { loadInterventionSuccessor } from "@/src/knowledge/binary-intervention-successor";
import { knowledgeReader } from "@/src/knowledge/graph";
import { listReleasesWithActive } from "@/src/knowledge/release-activation";
import { getRelease, releaseScope } from "@/src/knowledge/releases";
import { KnowledgeWriteError, uuid } from "@/src/knowledge/write-input";
import { frameworkPath, interventionStudyPath, interventionSuccessorPath } from "../locations";
import styles from "../workspace.module.css";
import { FreezeStudy, StudyWorkspace } from "./study-workspace";

type Query = { releaseId?: string | string[]; studyId?: string | string[]; comparisonSourceStudyId?: string | string[]; requestedByStudyId?: string | string[];
  domain?: string | string[]; framework?: string | string[] };

async function setupRelease(client: ReturnType<typeof knowledgeReader>, query: Query) {
  if (query.releaseId !== undefined) return getRelease(client, uuid(query, "releaseId"));
  const { active } = await listReleasesWithActive(client, releaseScope(query));
  if (!active) throw new KnowledgeWriteError(404, "This framework has no active scientific release.");
  return getRelease(client, active.releaseId);
}

async function load(query: Query) {
  try {
    const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
    if (!databaseUrl) throw new KnowledgeWriteError(503, "The knowledge database is unavailable.");
    const client = knowledgeReader(databaseUrl);
    if (query.studyId !== undefined) return { study: await readInterventionStudy(client, uuid(query, "studyId")) };
    if (query.requestedByStudyId !== undefined) {
      return { requested: await loadRequestedInterventionStudy(client, uuid(query, "requestedByStudyId")) };
    }
    if (query.comparisonSourceStudyId !== undefined) {
      const source = await loadInterventionSuccessor(client, uuid(query, "comparisonSourceStudyId"));
      if (!source.successor) throw new KnowledgeWriteError(422, "Publish the study’s successor before starting a comparison.");
      return { comparison: { ...source, successor: source.successor } };
    }
    const release = await setupRelease(client, query);
    const model = studyModel(release);
    const studies = await listInterventionStudies(client, release.frameworkId);
    return { setup: { release, studies, outcomes: model?.outcomes.map(({ operationalization }) => operationalization) ?? [] } };
  } catch (error) {
    return { error: error instanceof KnowledgeWriteError ? error.message : "Intervention studies could not be loaded." };
  }
}

export default async function InterventionStudiesPage({ searchParams }: {
  searchParams: Promise<Query>;
}) {
  const { study, setup, comparison, requested, error } = await load(await searchParams);
  if (study) return <div className={styles.workspace}><main className={styles.main}>
    <div className={styles.heading}><p>Intervention study</p><h1>{study.study.title}</h1></div>
    <StudyWorkspace key={study.study.id} initial={study} />
  </main></div>;
  if (requested) return <div className={styles.workspace}><main className={styles.main}>
    <div className={styles.heading}><h1>Requested comparison study</h1></div>
    <div className={styles.releaseWorkspace}>
      <div><Link className={styles.secondaryButton} href={interventionStudyPath({ studyId: requested.study.id })}>Back to evidence request</Link></div>
      <p className={styles.reviewText}>{requested.request.provenance.rationale}</p>
      {requested.comparison.requestedStudyId
        ? <div><Link className={styles.primaryButton} href={interventionStudyPath({ studyId: requested.comparison.requestedStudyId })}>Open requested study</Link></div>
        : requested.comparison.canExpandCohort
          ? <FreezeStudy releaseId={requested.release.id} releaseTitle={requested.release.title} version={requested.release.version}
              outcomes={[requested.outcome]} comparison={{
                sourceStudyId: requested.comparison.sourceStudyId, parentVersion: requested.comparison.parent.version,
                parentTitle: requested.comparison.parent.title,
              }} requested={{ studyId: requested.study.id, previousCount: requested.study.participantCount,
                limit: interventionStudyParticipantLimit }} />
          : <p className={styles.feedback}>This study is already at the simulated enrollment limit.</p>}
    </div>
  </main></div>;
  if (comparison) return <div className={styles.workspace}><main className={styles.main}>
    <div className={styles.heading}><h1>Fresh comparison study</h1></div>
    <div className={styles.releaseWorkspace}>
      <div><Link className={styles.secondaryButton} href={interventionSuccessorPath(comparison.study.id)}>Back to successor forecasts</Link></div>
      <FreezeStudy releaseId={comparison.successor.id} releaseTitle={comparison.successor.title}
        version={comparison.successor.version} outcomes={[comparison.outcome]} comparison={{
          sourceStudyId: comparison.study.id, parentVersion: comparison.parent.version, parentTitle: comparison.parent.title,
        }} />
    </div>
  </main></div>;
  return <div className={styles.workspace}><main className={styles.main}>
    <div className={styles.heading}><h1>Intervention studies</h1></div>
    {setup ? <div className={styles.releaseWorkspace}>
      <div><Link className={styles.secondaryButton}
        href={frameworkPath(setup.release.snapshot.domain.slug, setup.release.snapshot.framework.slug, "releases")}>Scientific releases</Link></div>
      {setup.outcomes.length ? <FreezeStudy releaseId={setup.release.id} releaseTitle={setup.release.title}
        version={setup.release.version} outcomes={setup.outcomes} /> :
        <p className={styles.feedback}>This release needs a balanced binary intervention root, a directed outcome table, and an outcome scoring procedure to start a study.</p>}
      <section className={styles.graphPanel} aria-labelledby="frozen-studies-heading">
        <div className={styles.panelHeading}><h2 id="frozen-studies-heading">Frozen studies</h2></div>
        <div className={styles.inferenceBody}>
          {setup.studies.length ? <ul className={styles.connections}>
            {setup.studies.map(({ id, title, releaseVersion }) => <li key={id}>
              <Link className={styles.acquisitionLink} href={interventionStudyPath({ studyId: id })}>{title} · Release {releaseVersion}</Link>
            </li>)}
          </ul> : <p>No studies have been frozen in this framework.</p>}
        </div>
      </section>
    </div> : <p className={styles.error} role="alert">{error}</p>}
  </main></div>;
}
