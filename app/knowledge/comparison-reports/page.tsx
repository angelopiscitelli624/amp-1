import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { readCompositionComparison } from "@/src/knowledge/composition-comparison";
import { datasetMetricScope } from "@/src/knowledge/comparison-metrics";
import { knowledgeReader } from "@/src/knowledge/graph";
import { affineCalibrationReplayInputs } from "@/src/knowledge/mapping-calibration";
import { getMappingCalibration, type CalibrationPair } from "@/src/knowledge/mapping-calibration-store";
import { getSavedHeldOutComparison } from "@/src/knowledge/saved-held-out-comparison";
import { KnowledgeWriteError, revision, slug, uuid } from "@/src/knowledge/write-input";
import { SiteHeader } from "../../site-navigation";
import site from "../../site.module.css";
import { ArchivedComparisonReplay } from "../archived-comparison-replay";
import { ComparisonReportDetails } from "../comparison-report-details";
import { HoldoutResults } from "../held-out-results";
import styles from "../workspace.module.css";

export const metadata: Metadata = { title: "Archived scientific comparison" };
export const dynamic = "force-dynamic";

const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 8 });
type Reader = ReturnType<typeof knowledgeReader>;

function pairedScope(pairs: CalibrationPair[]) {
  return pairs.map(({ source, target }) => ({ source: datasetMetricScope(source), target: datasetMetricScope(target) }));
}

async function CalibrationReport({ reader, id, version }: { reader: Reader; id: string; version: number }) {
  const { snapshot } = await getMappingCalibration(reader, { id, version });
  const { estimates, diagnostics, method } = snapshot;
  const href = `/api/knowledge/mapping-calibrations/${id}?version=${version}`;
  const intervals = "validationPrediction95" in diagnostics ? diagnostics.validationPrediction95 : undefined;
  return <>
    <h1>Affine calibration</h1>
    <p>Calibration v{version} · {method.kind} v{method.version}</p>
    <dl>
      <dt>Training RMSE</dt><dd>{number.format(diagnostics.trainingRmse)}</dd>
      <dt>Held-out RMSE</dt><dd>{number.format(diagnostics.validationRmse)}</dd>
      <dt>Held-out mean error</dt><dd>{number.format(diagnostics.validationMeanError)}</dd>
      <dt>Offset standard error</dt><dd>{number.format(estimates.standardErrors.offset)}</dd>
      <dt>Scale standard error</dt><dd>{number.format(estimates.standardErrors.scale)}</dd>
      {intervals && <><dt>Held-out interval membership</dt><dd>{intervals.coveredCount} of {intervals.totalCount}</dd></>}
    </dl>
    <ComparisonReportDetails context={snapshot.metricContext}
      scope={{ training: pairedScope(snapshot.training), validation: pairedScope(snapshot.validation) }}
      limit="Training error describes the fitted pairs. Held-out error and interval membership describe the recorded validation pairs."
      uncertainty={[{ report: snapshot.uncertaintyReport, href }]} />
    <a href={href}>Calibration record JSON</a>
    <ArchivedComparisonReplay key={`${id}/${version}`} inputs={affineCalibrationReplayInputs({ id, version })} />
  </>;
}

async function CompositionReport({ reader, name }: { reader: Reader; name: string }) {
  const { snapshot } = await readCompositionComparison(reader, name);
  const href = `/api/knowledge/composition-comparisons?${new URLSearchParams({ slug: name })}`;
  const candidates = [{ label: "Baseline release", scores: snapshot.baseline }, { label: "Successor release", scores: snapshot.successor }];
  return <>
    <h1>Composed release holdout</h1>
    <p>{name}</p>
    {candidates.map(({ label, scores }) => <section key={label}>
      <h2><a href={`/api/knowledge/releases/${scores.releaseId}`}>{label}</a></h2>
      <p>RMSE {number.format(scores.rmse)} · Mean log predictive density {number.format(scores.meanLogPredictiveDensity)}
        {" · "}{scores.coveredCount} of {scores.totalCount} outcomes inside their intervals</p>
    </section>)}
    <ComparisonReportDetails context={snapshot.inputs.metricContext} scope={{ validation: snapshot.inputs.observations }}
      limit="Both releases use the same held-out targets at fixed source values. Scores and interval membership describe this panel."
      uncertainty={candidates.map(({ label, scores }) => ({
        label, report: "uncertaintyReport" in scores ? scores.uncertaintyReport : undefined, href,
      }))} />
    <a href={href}>Composition comparison JSON</a>
  </>;
}

async function HoldoutReport({ reader, id }: { reader: Reader; id: string }) {
  const { releaseTitles, ...saved } = await getSavedHeldOutComparison(reader, id);
  return <div className={site.site}>
    <SiteHeader />
    <main className={styles.main}>
      <HoldoutResults result={saved.snapshot} first={releaseTitles.numerator} second={releaseTitles.denominator}
        saved={saved} heading="h1" />
      <ArchivedComparisonReplay key={saved.id} holdoutId={saved.id} />
    </main>
  </div>;
}

export default async function ComparisonReportPage({ searchParams }: {
  searchParams: Promise<{
    calibrationId?: string | string[]; version?: string | string[]; slug?: string | string[]; holdoutId?: string | string[];
  }>;
}) {
  const { calibrationId, version, slug: name, holdoutId } = await searchParams;
  const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
  if (!databaseUrl) notFound();
  const reader = knowledgeReader(databaseUrl);
  let report;
  try {
    if (holdoutId !== undefined) {
      if (typeof holdoutId !== "string" || calibrationId !== undefined || version !== undefined || name !== undefined) notFound();
      return await HoldoutReport({ reader, id: uuid({ holdoutId }, "holdoutId") });
    }
    if (typeof name === "string" && calibrationId === undefined && version === undefined) {
      report = await CompositionReport({ reader, name: slug({ slug: name }) });
    } else if (name === undefined && typeof version === "string" && typeof calibrationId === "string") {
      report = await CalibrationReport({ reader, id: uuid({ id: calibrationId }, "id"), version: revision({ version: Number(version) }, "version") });
    } else {
      notFound();
    }
  } catch (error) {
    if (error instanceof KnowledgeWriteError && (error.status === 400 || error.status === 404)) notFound();
    throw error;
  }
  return <><SiteHeader /><main className={site.main}>{report}</main></>;
}
