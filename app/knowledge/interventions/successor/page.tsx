import Link from "next/link";
import { loadInterventionSuccessor } from "@/src/knowledge/binary-intervention-successor";
import { knowledgeReader } from "@/src/knowledge/graph";
import { KnowledgeWriteError, uuid } from "@/src/knowledge/write-input";
import { frameworkPath, interventionStudyPath } from "../../locations";
import styles from "../../workspace.module.css";
import { StudySuccessorEditor } from "./study-successor-editor";

const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 2 });
const points = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2, signDisplay: "exceptZero" });
const arms = [["comparison", "Comparison"], ["intervention", "Intervention"]] as const;

async function load(value: string | string[] | undefined) {
  try {
    const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
    if (!databaseUrl) throw new KnowledgeWriteError(503, "The knowledge database is unavailable.");
    return { data: await loadInterventionSuccessor(knowledgeReader(databaseUrl), uuid({ studyId: value }, "studyId")) };
  } catch (error) {
    return { error: error instanceof KnowledgeWriteError ? error.message : "The study successor workspace could not be loaded." };
  }
}

export default async function StudySuccessorPage({ searchParams }: {
  searchParams: Promise<{ studyId?: string | string[] }>;
}) {
  const { data, error } = await load((await searchParams).studyId);
  const comparison = data?.comparison;
  return <div className={styles.workspace}><main className={styles.main}>
    <div className={styles.heading}><p>Scientific releases</p><h1>{data?.review.proposal.title ?? "Study successor"}</h1></div>
    {data ? <div className={styles.releaseWorkspace}>
      <div className={styles.formActions}>
        <Link className={styles.secondaryButton} href={interventionStudyPath({ studyId: data.study.id })}>Back to study review</Link>
        <Link className={styles.secondaryButton} href={frameworkPath(data.release.domain, data.release.framework, "releases")}>Scientific releases</Link>
      </div>
      <p className={styles.reviewText}>{data.review.proposal.change}</p>
      {data.successor && comparison ? <section className={styles.graphPanel} aria-labelledby="study-successor-forecast-heading">
        <div className={styles.panelHeading}>
          <h2 id="study-successor-forecast-heading">Study arm forecast comparison</h2>
          <div className={styles.formActions}>
            <Link className={styles.primaryButton} href={interventionStudyPath({ comparisonSourceStudyId: data.study.id })}>Start fresh comparison study</Link>
            <a className={styles.secondaryButton} href={`/api/knowledge/intervention-studies/successor?studyId=${data.study.id}`}>Arm forecast JSON</a>
          </div>
        </div>
        <div className={styles.inferenceBody}>
          <p>Positive outcome · {data.outcome.label} · By assigned arm</p>
          <div className={styles.inferenceTable} role="region" tabIndex={0} aria-label="Pinned parent and successor forecasts">
            <table>
              <thead><tr>
                <th scope="col">Arm</th>
                <th scope="col">Pinned parent
                  <small><a href={`/api/knowledge/releases/${data.parent.id}`}>Release {data.parent.version} · {data.parent.title}</a></small>
                </th>
                <th scope="col">Successor
                  <small><a href={`/api/knowledge/releases/${data.successor.id}`}>Release {data.successor.version} · {data.successor.title}</a></small>
                </th>
                <th scope="col">Change</th>
              </tr></thead>
              <tbody>{arms.map(([arm, label]) => {
                const parent = comparison.parent.positiveProbability[arm];
                const successor = comparison.successor.positiveProbability[arm];
                return <tr key={arm}><th scope="row">{label}</th>
                  <td>{percent.format(parent)}</td><td>{percent.format(successor)}</td>
                  <td>{points.format((successor - parent) * 100)} pp</td></tr>;
              })}</tbody>
            </table>
          </div>
        </div>
      </section> : <StudySuccessorEditor studyId={data.study.id} title={data.review.proposal.title}
        parentTitle={data.parent.title} parentVersion={data.parent.version} receiptLabel={data.model.receipt?.entity.definition.label}
        receiptProbabilities={data.model.receipt?.conditional.weights}
        transferProbabilities={data.model.conditional.weights} />}
    </div> : <p className={styles.error} role="alert">{error}</p>}
  </main></div>;
}
