import Form from "next/form";
import { Suspense } from "react";
import { readBinaryAcquisitionReview } from "@/src/knowledge/binary-acquisition-review";
import { getReviewSuccessorId } from "@/src/knowledge/binary-review-successor";
import { readCompletedSuccessorTest } from "@/src/knowledge/binary-successor-decision";
import { binaryGraphLimits } from "@/src/knowledge/binary-factor-types";
import { rankPinnedBinaryObservations, readBinaryAcquisitionHistory, readBinaryFollowUpSuccessor, readRequestedSuccessorEvidence } from "@/src/knowledge/binary-follow-up";
import { getBinaryComparisonInputs } from "@/src/knowledge/binary-model-comparison";
import { knowledgeReader } from "@/src/knowledge/graph";
import { listReleasesWithActive } from "@/src/knowledge/release-activation";
import { readModelPrior } from "@/src/knowledge/model-prior";
import { getRelease } from "@/src/knowledge/releases";
import { KnowledgeWriteError, uuid } from "@/src/knowledge/write-input";
import { AcquisitionControls } from "./acquisition-controls";
import { BinaryRunPanel } from "./binary-run-panel";
import { frameworkPath } from "./locations";
import { ModelPriorFields } from "./model-prior-fields";
import { ResearchReview } from "./research-review";
import { SuccessorDecision } from "./successor-decision";
import styles from "./workspace.module.css";

const percent = new Intl.NumberFormat("en-US", { style: "percent", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const bits = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 4 });
const stopMessages = {
  "no-positive-information-gain": "No remaining candidate has positive expected information gain.",
  "no-remaining-candidates": "All available candidates have been acquired.",
  "evidence-limit-reached": "The run has reached the pinned evidence limit.",
};

async function DecisionResult({ history, historyPath }: {
  history: Awaited<ReturnType<typeof readBinaryAcquisitionHistory>>; historyPath: string;
}) {
  const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
  let test;
  let request;
  try {
    if (!databaseUrl) throw new Error("Knowledge database is unavailable.");
    const client = knowledgeReader(databaseUrl);
    test = await readCompletedSuccessorTest(client, history);
    if (test?.decision?.decision === "request-more-evidence") request = await readRequestedSuccessorEvidence(client, history);
  } catch {
    return <p className={styles.error} role="alert">The successor decision could not be loaded.</p>;
  }
  const previous = history.rounds.at(-1)?.requestedEvidence;
  return test && <>
    <SuccessorDecision key={history.finalEvidenceId} test={test} finalEvidenceId={history.finalEvidenceId}
      releases={[history.releases.numerator, history.releases.denominator]}
      previousDecisionPath={previous && `${historyPath}&finalEvidenceId=${previous.requestEvidenceId}`} />
    {request && <AcquisitionControls key={`request-${history.finalEvidenceId}`} candidate={request.candidate}
      releases={history.releases} evidenceIds={history.finalEvidenceIds} historyPath={historyPath}
      successorId={request.observationId} requestEvidenceId={history.finalEvidenceId} />}
  </>;
}

async function ReviewResult({ history }: { history: Awaited<ReturnType<typeof readBinaryAcquisitionHistory>> }) {
  const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
  let data;
  let successorId;
  try {
    if (!databaseUrl) throw new Error("Knowledge database is unavailable.");
    const client = knowledgeReader(databaseUrl);
    [data, successorId] = await Promise.all([
      readBinaryAcquisitionReview(client, history), getReviewSuccessorId(client, history.finalEvidenceId),
    ]);
  } catch {
    return <p className={styles.error} role="alert">Research review could not be loaded.</p>;
  }
  return <ResearchReview {...data} finalEvidenceId={history.finalEvidenceId} successorId={successorId}
    releases={[history.releases.numerator, history.releases.denominator]} />;
}

async function loadHistory(finalEvidenceId: string) {
  try {
    const id = uuid({ finalEvidenceId }, "finalEvidenceId");
    const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
    if (!databaseUrl) throw new KnowledgeWriteError(503, "The knowledge database is unavailable.");
    const client = knowledgeReader(databaseUrl);
    const history = await readBinaryAcquisitionHistory(client, id);
    const successorId = history.nextCandidate ? await readBinaryFollowUpSuccessor(client, {
      numeratorReleaseId: history.releases.numerator.id,
      denominatorReleaseId: history.releases.denominator.id,
      evidenceIds: history.finalEvidenceIds,
    }) : undefined;
    return { history, successorId };
  } catch (error) {
    const message = error instanceof KnowledgeWriteError
      ? error.status === 404 ? "No acquisition history was found for that final evidence ID." : error.message
      : "Acquisition history could not be loaded.";
    return { error: message };
  }
}

async function HistoryResult({ finalEvidenceId, historyPath }: { finalEvidenceId: string; historyPath: string }) {
  const { history, successorId, error } = await loadHistory(finalEvidenceId);
  if (history) {
    const { releases, rounds, stopping } = history;
    const modelReleases = [releases.numerator, releases.denominator];
    return (
      <>
      <section className={styles.graphPanel} aria-labelledby="history-rounds-heading">
        <div className={styles.panelHeading}>
          <h2 id="history-rounds-heading">Model support after each round</h2>
          <a className={styles.secondaryButton}
            href={`/api/knowledge/inference/binary-information-gain/follow-up/history?finalEvidenceId=${history.finalEvidenceId}`}>History JSON</a>
        </div>
        <div className={styles.inferenceBody}>
          <div className={styles.historyStatus}>
            <h3>{stopping.stopped ? "Acquisition stopped" : "Acquisition can continue"}</h3>
            <p>{stopping.reason ? stopMessages[stopping.reason] : "At least one candidate has positive expected information gain."}</p>
            {stopping.remainingCandidates.length > 0 && <details open={stopping.stopped}>
              <summary>Remaining candidates</summary>
              <ul>
                {stopping.remainingCandidates.map(({ operationalizationId, label, informationGainBits }) =>
                  <li key={operationalizationId}>{label} · {bits.format(informationGainBits)} bits</li>)}
              </ul>
            </details>}
          </div>
          <div className={`${styles.inferenceTable} ${styles.historyTable}`} tabIndex={0} role="region" aria-label="Acquisition rounds">
            <table aria-labelledby="history-rounds-heading">
              <thead>
                <tr>
                  <th scope="col">Round</th>
                  <th scope="col">Follow-up</th>
                  <th scope="col">Outcome</th>
                  {modelReleases.map((release) => <th scope="col" key={release.id}>
                    {release.title}<small><a href={`/api/knowledge/releases/${release.id}`}>Release {release.version}</a></small>
                  </th>)}
                </tr>
              </thead>
              <tbody>
                {rounds.map(({ round, candidate, evidence, modelSupportAfter, requestedEvidence, modelPriors, modelPriorRationale }) => <tr key={evidence.id}>
                  <th scope="row">{round}</th>
                  <td>{candidate.label}<small>
                    <a href={`/api/knowledge/inference/binary-information-gain/follow-up?followUpEvidenceId=${evidence.id}`}
                      aria-label={`Replay round ${round}`}>Round evidence</a>
                  </small>{requestedEvidence && <small>Independent scorer · {requestedEvidence.scorer}</small>}
                    {modelPriors && <small>
                      Model priors {percent.format(modelPriors.numerator)} / {percent.format(modelPriors.denominator)} · {modelPriorRationale}
                    </small>}
                  </td>
                  <td>{evidence.observedValue === "positive" ? "Positive" : "Negative"}</td>
                  <td><strong>{percent.format(modelSupportAfter.numerator)}</strong></td>
                  <td><strong>{percent.format(modelSupportAfter.denominator)}</strong></td>
                </tr>)}
              </tbody>
            </table>
          </div>
        </div>
      </section>
      <AcquisitionControls key={history.finalEvidenceId} candidate={history.nextCandidate}
        releases={history.releases} evidenceIds={history.finalEvidenceIds} historyPath={historyPath} successorId={successorId} />
      {stopping.stopped && <>
        <Suspense fallback={null}><DecisionResult history={history} historyPath={historyPath} /></Suspense>
        <Suspense fallback={<p role="status" className={styles.feedback}>Loading research review…</p>}>
          <ReviewResult history={history} />
        </Suspense>
      </>}
      </>
    );
  }
  return <p className={styles.error} role="alert">{error}</p>;
}

type StartingPins = {
  numeratorReleaseId: string; denominatorReleaseId: string; evidenceIds: string[];
  numeratorModelPrior?: string | string[]; modelPriorRationale?: string | string[];
};

async function loadStart({ numeratorReleaseId, denominatorReleaseId, evidenceIds, numeratorModelPrior, modelPriorRationale }: StartingPins) {
  try {
    const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
    if (!databaseUrl) throw new KnowledgeWriteError(503, "The knowledge database is unavailable.");
    const client = knowledgeReader(databaseUrl);
    const query = new URLSearchParams({ numeratorReleaseId, denominatorReleaseId });
    for (const id of evidenceIds) query.append("evidenceId", id.trim());
    if (numeratorModelPrior || modelPriorRationale?.length) {
      for (const [name, values] of Object.entries({ numeratorModelPrior, modelPriorRationale })) {
        for (const value of Array.isArray(values) ? values : values === undefined ? [] : [values]) query.append(name, value);
      }
    }
    const explicitPrior = readModelPrior(query);
    const pins = await getBinaryComparisonInputs(client, query, { modelPrior: explicitPrior });
    const ranking = await rankPinnedBinaryObservations(client, pins);
    const canonicalPins = { numeratorReleaseId: pins.numerator.id, denominatorReleaseId: pins.denominator.id,
      evidenceIds: ranking.baseline.evidence.map(({ id }) => id) };
    const successorId = await readBinaryFollowUpSuccessor(client, canonicalPins);
    return { ranking, successorId, explicitPrior };
  } catch (error) {
    return { error: error instanceof KnowledgeWriteError ? error.message : "The acquisition forecast could not be loaded." };
  }
}

async function StartingRun({ pins, historyPath }: { pins: StartingPins; historyPath: string }) {
  const { ranking, successorId, explicitPrior, error } = await loadStart(pins);
  if (!ranking) return <p className={styles.error} role="alert">{error}</p>;
  const { numerator, denominator, evidence } = ranking.baseline;
  const limitReached = evidence.length >= binaryGraphLimits.observations;
  const candidate = !limitReached && ranking.canAcquire ? ranking.candidates[0] : null;
  return <>
    <p>Model priors · {numerator.release.title} {percent.format(numerator.modelPrior)} · {denominator.release.title} {percent.format(denominator.modelPrior)}</p>
    {ranking.baseline.modelPriorRationale && <p>Model prior rationale · {ranking.baseline.modelPriorRationale}</p>}
    {!candidate && <p className={styles.feedback}>{limitReached ? stopMessages["evidence-limit-reached"] :
      stopMessages["no-positive-information-gain"]}</p>}
    <AcquisitionControls candidate={candidate} releases={{ numerator: numerator.release, denominator: denominator.release }}
      evidenceIds={evidence.map(({ id }) => id)} historyPath={historyPath} successorId={successorId} explicitPrior={explicitPrior} />
  </>;
}

async function DefaultAcquisition({ domain, framework, historyPath }: {
  domain: string; framework: string; historyPath: string;
}) {
  let release;
  try {
    const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
    if (!databaseUrl) throw new Error("Knowledge database is unavailable.");
    const client = knowledgeReader(databaseUrl);
    const { active } = await listReleasesWithActive(client, { domain, framework });
    if (active) release = await getRelease(client, active.releaseId);
  } catch {
    return <p className={styles.error} role="alert">The active starting release could not be loaded.</p>;
  }
  if (!release) return <p className={styles.feedback}>This framework has no active release.</p>;
  if (!release.snapshot.binaryFactorGraph && !release.snapshot.measurement) {
    return <p className={styles.feedback}>The active release has no executable binary model.</p>;
  }
  return <BinaryRunPanel key={release.id} release={release} historyPath={historyPath} acquisition />;
}

export function AcquisitionHistory({ domain, framework, revision, finalEvidenceId, ...pins }: {
  domain: string; framework: string; revision: string; finalEvidenceId: string;
} & StartingPins) {
  const { numeratorReleaseId, denominatorReleaseId, evidenceIds, numeratorModelPrior, modelPriorRationale } = pins;
  const starting = !finalEvidenceId && Boolean(numeratorReleaseId || denominatorReleaseId || evidenceIds.length);
  const historyPath = frameworkPath(domain, framework, "history", revision);
  const scope = <>
    <input type="hidden" name="view" value="history" />
    <input type="hidden" name="domain" value={domain} />
    <input type="hidden" name="framework" value={framework} />
    {revision && <input type="hidden" name="revision" value={revision} />}
  </>;
  const pinnedForm = <Form action="/knowledge" className={styles.controls}>
    {scope}
    <label>Numerator release ID<input name="numeratorReleaseId" defaultValue={numeratorReleaseId} required /></label>
    <label>Denominator release ID<input name="denominatorReleaseId" defaultValue={denominatorReleaseId} required /></label>
    <label>Initial evidence ID<input name="evidenceId" defaultValue={evidenceIds[0]} required /></label>
    {evidenceIds.slice(1).map((id, index) => <input key={index} type="hidden" name="evidenceId" value={id} />)}
    <ModelPriorFields probability={typeof numeratorModelPrior === "string" ? numeratorModelPrior : undefined}
      rationale={typeof modelPriorRationale === "string" ? modelPriorRationale : undefined} />
    <button className={styles.secondaryButton} type="submit">Load forecast</button>
  </Form>;
  return (
    <div className={styles.releaseWorkspace}>
      <Form action="/knowledge" className={`${styles.controls} ${styles.historyLookup}`}>
        {scope}
        <label>Final evidence ID
          <input type="text" name="finalEvidenceId" key={finalEvidenceId} defaultValue={finalEvidenceId}
            spellCheck={false} autoComplete="off" required />
        </label>
        <button className={styles.primaryButton} type="submit">Load history</button>
      </Form>
      {!finalEvidenceId && <details open={starting} className={styles.startAcquisition}>
        <summary>Start an acquisition run</summary>
        {starting ? pinnedForm : <>
          <Suspense fallback={<p role="status" className={styles.feedback}>Loading active starting release…</p>}>
            <DefaultAcquisition domain={domain} framework={framework} historyPath={historyPath} />
          </Suspense>
          <details className={styles.startAcquisition}>
            <summary>Enter pinned IDs</summary>
            {pinnedForm}
          </details>
        </>}
      </details>}
      {starting && <Suspense key={JSON.stringify(pins)}
        fallback={<p role="status" className={styles.feedback}>Loading acquisition forecast…</p>}>
        <StartingRun pins={pins} historyPath={historyPath} />
      </Suspense>}
      {finalEvidenceId && <Suspense key={finalEvidenceId} fallback={<p role="status" className={styles.feedback}>Loading acquisition history…</p>}>
        <HistoryResult finalEvidenceId={finalEvidenceId} historyPath={historyPath} />
      </Suspense>}
    </div>
  );
}
