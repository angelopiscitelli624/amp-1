import "server-only";

import type { knowledgeReader } from "@/src/knowledge/graph";
import type { readMassachusettsAduCase } from "@/src/knowledge/massachusetts-adu-case";
import { readStructuralInterventionComparison } from "@/src/knowledge/structural-intervention-comparison";
import { KnowledgeWriteError } from "@/src/knowledge/write-input";
import { massachusettsAduCasePath } from "../../../knowledge/locations";

type Case = Extract<Awaited<ReturnType<typeof readMassachusettsAduCase>>, { status: "ready" }>;
type Interval = { lower: number; upper: number };
export type EvidenceMark = {
  id: string;
  label: string;
  kind: "observation" | "forecast" | "comparison";
  value: number;
  interval?: Interval;
  description: string;
  links: { href: string; label: string }[];
};

export async function loadCaseComparisons(reader: ReturnType<typeof knowledgeReader>, data: Case) {
  const { evaluation } = data;
  const { outcome } = evaluation.snapshot;
  const didSlug = "massachusetts-adu-2025-comparison";
  const did = await readStructuralInterventionComparison(reader, didSlug).catch((error: unknown) => {
    if (!(error instanceof KnowledgeWriteError && error.status === 404)) console.error("ADU comparison chart read failed.");
    return null;
  });
  const synthetic = data.comparisons.map(({ id, key, slug, snapshot }) => ({
    id, slug,
    label: key === "standard" ? "Standard synthetic control" :
      key === "augmented" ? "Augmented synthetic control" : "Augmented control without New Jersey",
    snapshot,
    diagnostics: `${massachusettsAduCasePath}?analysis=${key}#diagnostics`,
  }));
  const validDid = did?.evaluationId === evaluation.id && did.snapshot.method === "annual-rent-burden-difference-in-differences-v1";
  return [
    ...(validDid ? [{ id: did.id, slug: did.slug, label: "Equal-weight difference-in-differences", snapshot: did.snapshot, diagnostics: null }] : []),
    ...synthetic,
  ].filter(({ snapshot }) => snapshot.panel?.at(-1)?.treated.evidence.id === outcome.id);
}

export async function loadEvidenceVisualization(reader: ReturnType<typeof knowledgeReader>, data: Case) {
  const { outcome, anchorEvidence, forecasts } = data.evaluation.snapshot;
  const comparisons = await loadCaseComparisons(reader, data);
  const comparisonPath = (slug: string) => `/api/knowledge/structural-intervention-comparisons?slug=${slug}`;
  const anchor = anchorEvidence.find(({ target, observation }) =>
    target.entityId === outcome.target.entityId && target.definitionId === outcome.target.definitionId &&
    target.revision === outcome.target.revision && observation.rowKey === outcome.observation.rowKey);
  const observations = [...(anchor ? [{ record: anchor, label: "2024 ACS observation" }] : []),
    { record: outcome, label: "2025 ACS observation" }].map(({ record, label }): EvidenceMark => {
    const panel = comparisons.find(({ snapshot }) =>
      snapshot.panel.some(({ treated }) => treated.evidence.id === record.id && treated.value === record.observation.value &&
        Number.isFinite(treated.standardError) && treated.standardError >= 0));
    const standardError = panel?.snapshot.panel.find(({ treated }) => treated.evidence.id === record.id)?.treated.standardError;
    const radius = standardError === undefined ? undefined : 1.959963984540054 * standardError;
    const value = record.observation.value;
    return {
      id: record.id, label, kind: "observation", value,
      ...(radius !== undefined && { interval: { lower: value - radius, upper: value + radius } }),
      description: radius !== undefined
        ? `The interval uses the approximate ACS sampling error from the archived comparison panel. ${record.dataset.limitations}`
        : record.dataset.limitations,
      links: [{ href: `#evidence-${record.id}`, label: "Pinned ACS evidence" },
        ...(panel ? [{ href: comparisonPath(panel.slug), label: "Archived ACS sampling inputs" }] : [])],
    };
  });
  const predictions = forecasts.map(({ release, model, forecastMean, predictiveInterval95 }): EvidenceMark => ({
    id: release.id, label: `${model.label.replace(/ ACS example$/u, "")} forecast`, kind: "forecast", value: forecastMean,
    interval: predictiveInterval95,
    description: "The interval reflects modeled outcome and measurement variation at the ADU uptake and financing assumptions fixed in the replay.",
    links: [
      { href: `#model-${release.id}`, label: "Model and assumptions" },
      { href: `/api/knowledge/releases/${release.id}`, label: `Pinned model release v${release.version}` },
    ],
  }));
  const estimates = comparisons.map(({ slug, label, snapshot, diagnostics }): EvidenceMark => ({
    id: slug, label, kind: "comparison", value: snapshot.estimate, interval: snapshot.samplingInterval95,
    description: snapshot.estimationAssumptions,
    links: [
      { href: comparisonPath(slug), label: "Archived comparison and sampling inputs" },
      ...(diagnostics ? [{ href: diagnostics, label: "Donor weights and placebo checks" }] : []),
    ],
  }));
  return { observedId: outcome.id, observed: outcome.observation.value, levels: [...observations, ...predictions], estimates };
}

export type AduEvidenceVisualization = Awaited<ReturnType<typeof loadEvidenceVisualization>>;
