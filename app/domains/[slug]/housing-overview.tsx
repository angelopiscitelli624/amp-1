import Link from "next/link";
import type { getHousingOverview } from "@/src/knowledge/housing-overview";
import { housingToyFixtures } from "@/src/knowledge/inference-types";
import { frameworkPath, housingDomain, informationGainTracePath } from "../../knowledge/locations";
import styles from "./housing.module.css";

type Overview = NonNullable<Awaited<ReturnType<typeof getHousingOverview>>>;
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 2 });

function FrameworkCard({ kind, entry }: { kind: "supply" | "demand"; entry: Overview["supply"] }) {
  if (!entry) return <article className={styles.framework} data-framework={kind}>
    <h3>{kind === "supply" ? "Supply constraints" : "Demand and financing"}</h3>
    <p>This framework is unavailable.</p>
  </article>;
  const { framework, claims, release } = entry;
  return <article className={styles.framework} data-framework={kind} aria-labelledby={`${kind}-framework`}>
    <header>
      <h3 id={`${kind}-framework`}>{framework.name}</h3>
      <p>{release ? `Published release ${release.version} · ` : "Sealed "}Framework revision {framework.revision}</p>
    </header>
    <div className={styles.claims}>
      <h4>Key hypotheses</h4>
      {claims.length ? <ul>{claims.map(({ id, proposition, scope }) => <li key={id}>
        <p>{proposition}</p>
        <p className={styles.scope}>{scope}</p>
      </li>)}</ul> : <p>No proposed or adopted hypotheses in this revision.</p>}
    </div>
    <footer className={styles.cardLinks}>
      <Link href={frameworkPath(housingDomain, framework.slug)} className={styles.openFramework}>
        Open framework <span aria-hidden="true">→</span><span className={styles.srOnly}> · {framework.name}</span>
      </Link>
      {release && <a href={`/api/knowledge/releases/${release.id}`}>
        Published release JSON <span aria-hidden="true">↗</span><span className={styles.srOnly}> · {framework.name}</span>
      </a>}
    </footer>
  </article>;
}

export function HousingOverview({ overview }: { overview: Overview | null }) {
  if (!overview) return <p className={styles.unavailable}>The housing comparison is temporarily unavailable.</p>;
  const { run, evidence } = overview;
  const linkedEvidence = new URLSearchParams(run?.baseline.evidenceIds.map((id) => ["evidenceId", id]));
  return <div className={styles.overview}>
    <section aria-labelledby="framework-heading">
      <h2 id="framework-heading" className={styles.sectionHeading}>Compare frameworks</h2>
      <div className={styles.frameworkGrid}>
        <FrameworkCard kind="supply" entry={overview.supply} />
        <FrameworkCard kind="demand" entry={overview.demand} />
      </div>
    </section>

    <section id="inference" aria-labelledby="latest-inference-heading" className={styles.inference}>
      <div className={styles.inferenceIntro}>
        <h2 id="latest-inference-heading">Latest inference comparison</h2>
        {run ? <>
          <p>Updated support after {run.evidence.length} stored, simulated observations.</p>
          <div className={styles.inferenceLinks}>
            <Link className={styles.openInference} href={`${frameworkPath(housingDomain, housingToyFixtures.supply.framework, "inference")}&${linkedEvidence}`}>
              Open inference comparison <span aria-hidden="true">→</span>
            </Link>
            <a href={informationGainTracePath(run)}>Pinned run JSON <span aria-hidden="true">↗</span></a>
          </div>
        </> : <p>A joint comparison is available once both toy model revisions are published and the initial evidence is stored.</p>}
      </div>
      {run && <div className={styles.posterior}>
        <dl className={styles.posteriorValues}>
          <div><dt>Supply constraints</dt><dd>{percent.format(run.baseline.supply.posterior)}</dd></div>
          <div><dt>Demand and financing</dt><dd>{percent.format(run.baseline.demand.posterior)}</dd></div>
        </dl>
        <div className={styles.posteriorBar} aria-hidden="true"><span style={{ width: `${run.baseline.supply.posterior * 100}%` }} /></div>
        <p>Run uses <a href={`/api/knowledge/releases/${run.baseline.supply.release.id}`}>supply release {run.baseline.supply.release.version}</a>
          {" and "}<a href={`/api/knowledge/releases/${run.baseline.demand.release.id}`}>demand release {run.baseline.demand.release.version}</a>.</p>
      </div>}
    </section>

    <section id="evidence" aria-labelledby="stored-evidence-heading">
      <h2 id="stored-evidence-heading" className={styles.sectionHeading}>Stored evidence</h2>
      {evidence.length ? <ul className={styles.evidenceGrid}>
        {evidence.map((record) => <li key={record.id}>
          <a href={`/api/knowledge/evidence/${record.id}`} className={styles.evidenceLink}>
            <div><strong>{record.label}</strong>
              <p>Likelihood when target is active {percent.format(record.likelihood.active)} · Inactive {percent.format(record.likelihood.inactive)}</p>
            </div>
            <span aria-hidden="true">↗</span>
          </a>
        </li>)}
      </ul> : <p>No simulated observations are available yet.</p>}
    </section>
  </div>;
}
