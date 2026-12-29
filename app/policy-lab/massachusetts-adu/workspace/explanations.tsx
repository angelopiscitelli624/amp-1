import Link from "next/link";
import { massachusettsAduResearchSlug, researchQuestionPath } from "../../../knowledge/locations";
import { decimals, percent, pointChange } from "../format";
import type { Explanation, loadAduWorkspace } from "./load-workspace";
import styles from "./workspace.module.css";

type Workspace = Awaited<ReturnType<typeof loadAduWorkspace>>;
type Case = Extract<Workspace["data"], { status: "ready" }>;

const mechanisms = {
  "supply-led": {
    label: "Supply-led hypothesis",
    prediction: "For the same ADU uptake and fixed financing, new supply produces a larger modeled decline in rent burden.",
    input: "recent-housing-stock-share",
    inputLabel: "2024 ACS recent housing stock",
  },
  "financing-led": {
    label: "Financing-led hypothesis",
    prediction: "Rent burden responds more strongly to mortgage rates, with a smaller modeled decline from the same ADU uptake.",
    input: "annual-30-year-rate",
    inputLabel: "2024 Freddie Mac mortgage rate",
  },
} as const;

export const hypothesisAnchor = (key: Explanation["key"]) => `hypothesis-${key}`;

export function ExplanationNavigation({ explanations }: { explanations: Explanation[] }) {
  if (!explanations.length) return null;
  return <nav className={styles.hypothesisNav} aria-label="Hypothesis paths">
    {explanations.map(({ key }) => <a key={key} href={`#${hypothesisAnchor(key)}`}>{mechanisms[key].label}</a>)}
  </nav>;
}

export function ExplanationPaths({ data, explanations, research }: {
  data: Case;
  explanations: Explanation[];
  research: Workspace["research"];
}) {
  const { evaluation } = data;
  const { anchorEvidence, outcome } = evaluation.snapshot;
  const observed = outcome.observation.value;
  const replayUrl = `/api/knowledge/structural-intervention-evaluations?slug=${evaluation.slug}`;
  const registeredFit = research?.hypotheses.find(({ id, slug }) => slug === "supply-led-forecast-error" &&
    research.studies.some(({ evaluationId, hypothesisIds }) => evaluationId === evaluation.id && hypothesisIds.includes(id)));
  const sharedPrediction = research?.hypotheses.find(({ slug }) => slug === "lower-comparison-adjusted-rent-burden");
  const findings = research?.findings.filter(({ hypothesisId, evidence }) => hypothesisId === sharedPrediction?.id &&
    evidence.some(({ id, kind }) => kind === outcome.kind && id === outcome.id)) ?? [];
  if (!explanations.length) return null;

  return <div className={styles.explanationPaths}>
    <div className={styles.modelGrid}>
      {explanations.map(({ key, forecast }) => {
        const mechanism = mechanisms[key];
        const id = hypothesisAnchor(key);
        const error = Math.abs(forecast.forecastMean - observed);
        const rival = explanations.find((explanation) => explanation.key !== key)?.forecast;
        const rivalError = rival && Math.abs(rival.forecastMean - observed);
        const { lower, upper } = forecast.predictiveInterval95;
        const inside = observed >= lower && observed <= upper;
        const relativeFit = rivalError === undefined || Math.abs(error - rivalError) < 1e-9 ? "Forecast fit inconclusive" :
          error < rivalError ? "Supports relative forecast fit" : "Challenges relative forecast fit";
        const input = anchorEvidence.find(({ observation }) => observation.transformationSlug === mechanism.input);
        const validation = key === "supply-led" && data.measurementValidations.find(({ snapshot }) =>
          snapshot.release.id === forecast.release.id && snapshot.release.snapshotSha256 === forecast.release.snapshotSha256 &&
          snapshot.proxyEvidence.some(({ id }) => id === input?.id));

        return <article key={key} id={id} className={`${styles.model} ${styles.hypothesis}`} aria-labelledby={`${id}-heading`}>
          <h3 id={`${id}-heading`}>{mechanism.label}</h3>
          <p>{mechanism.prediction}</p>
          <ul className={styles.evidenceTrail}>
            <li>
              <strong>{relativeFit}</strong>
              <p>Against the {percent(observed)} statewide observation, the absolute forecast error was {decimals.format(error)} pp
                {rival && rivalError !== undefined && `, compared with ${decimals.format(rivalError)} pp for the ${rival.model.label.replace(/ ACS example$/u, "").toLowerCase()} forecast`}.
                {" "}The observation fell {inside ? "inside" : "outside"} this model’s 95% predictive interval.</p>
              <a href={`#evidence-${outcome.id}`}>2025 ACS rent-burden observation</a>
              {" · "}<a href={replayUrl}>Archived forecast comparison</a>
              {registeredFit && <>{" · "}<Link href={researchQuestionPath(massachusettsAduResearchSlug, `hypothesis-${registeredFit.slug}`)}>
                Registered forecast-error prediction
              </Link></>}
            </li>
            {input && <li>
              <strong>{key === "supply-led" ? "Limits the ADU uptake claim" : "Limits the financing claim"}</strong>
              <p>{key === "supply-led"
                ? (validation ? validation.snapshot.conclusion : "The baseline measures all recent housing stock. It leaves the number of new occupied ADUs unmeasured.")
                : "The baseline mortgage rate is a national average. The replay fixed financing pressure, leaving the response to changing rates untested by the replay."}</p>
              <a href={`#evidence-${input.id}`}>{mechanism.inputLabel}</a>
              {validation && <>{" · "}<a href={`/api/knowledge/measurement-validations/${validation.id}?version=${validation.version}`}>
                Measurement validation v{validation.version}
              </a></>}
              {key === "financing-led" && <>{" · "}<a href={replayUrl}>Pinned financing assumption</a></>}
            </li>}
          </ul>
          <p className={styles.links}>
            <a href={`#model-${forecast.release.id}`}>Model and assumptions</a>
            <a href="#scenarios">Compare policy scenarios</a>
          </p>
        </article>;
      })}
    </div>
    {findings.length > 0 && <aside className={styles.note} aria-label="Findings on the shared policy prediction">
      <strong>Findings on the shared policy prediction</strong>
      <p>These studies test whether statewide rent burden was lower relative to a comparison benchmark.</p>
      <ul className={styles.findingLinks}>
        {findings.map(({ id, studyId, direction, comparison }) => {
          const title = research?.studies.find((study) => study.id === studyId)?.title;
          const reading = direction === "consistent" ? "Consistent with a decline" :
            direction === "inconsistent" ? "Challenges a decline" : "Inconclusive";
          return <li key={id}>
            <Link href={researchQuestionPath(massachusettsAduResearchSlug, `finding-${id}`)}>{title}</Link>
            {" · "}{reading}{comparison && <>
              { ` (${pointChange(comparison.estimate)})` }
              <small>95% ACS sampling interval {pointChange(comparison.samplingInterval95.lower)} to {pointChange(comparison.samplingInterval95.upper)}</small>
            </>}
          </li>;
        })}
      </ul>
    </aside>}
  </div>;
}
