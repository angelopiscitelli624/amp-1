import "server-only";

import { listAduProspectiveForecasts, readAduProspectiveForecast } from "@/src/knowledge/adu-prospective-forecast";
import { listCausalEvaluations } from "@/src/knowledge/causal-intervention-evaluation";
import { knowledgeReader } from "@/src/knowledge/graph";
import type { PolicyReport, PolicyReportReference } from "@/src/knowledge/policy-lifecycle-report";
import { KnowledgeWriteError } from "@/src/knowledge/write-input";
import { housingDomain } from "../../../knowledge/locations";
import { evidenceRecordPath } from "../../../research/evidence-links";
import { percent } from "../format";
import type { AduReport } from "../workspace/report/load-report";

export const caseId = "massachusetts-adu";
type Evidence = AduReport["evaluation"]["snapshot"]["outcome"];

function link(label: string, href: string, detail?: string, identifier?: string): PolicyReportReference {
  return { caseId, label, href, detail, identifier };
}

function evidenceLink(label: string, record: Evidence) {
  return link(label, evidenceRecordPath(record), `${record.dataset.sourceRelease} · Dataset v${record.dataset.version}`, record.id);
}

async function readSupportingRecords(records: AduReport | null, selected?: string) {
  const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
  if (!databaseUrl) return { registrations: [], registration: null, causal: null };
  const reader = knowledgeReader(databaseUrl);
  const [history, causal] = await Promise.all([
    listAduProspectiveForecasts(reader, housingDomain).catch(() => {
      console.error("ADU lifecycle forecast history read failed.");
      return null;
    }),
    records ? listCausalEvaluations(reader, records.evaluation.slug).catch(() => {
      console.error("ADU lifecycle causal evaluation read failed.");
      return null;
    }) : null,
  ]);
  const registrations = history?.forecasts ?? [];
  const selection = registrations.find(({ slug }) => slug === selected);
  if (selected !== undefined && history && !selection) {
    throw new KnowledgeWriteError(404, "Forecast registration was not found for this policy case.");
  }
  const registration = selection ? await readAduProspectiveForecast(reader, selection.slug) : null;
  if (registration && registration.id !== selection?.id) {
    throw new Error("Forecast registration does not match the case history.");
  }
  return { registrations, registration, causal };
}

export async function readAduPolicyReport(records: AduReport | null, selected?: string): Promise<PolicyReport> {
  const { registrations, registration, causal } = await readSupportingRecords(records, selected);
  const evaluation = records?.evaluation;
  const snapshot = evaluation?.snapshot;
  const review = registration?.review;
  const replayHref = evaluation && `/api/knowledge/structural-intervention-evaluations?slug=${encodeURIComponent(evaluation.slug)}`;
  const registrationHref = registration && `/api/knowledge/adu-forecasts?slug=${encodeURIComponent(registration.slug)}`;
  const primaryForecast = registration?.snapshot ?? snapshot;

  return { caseId, stages: {
    authorization: { status: "recorded",
      description: "The Massachusetts Affordable Homes Act was signed on August 6, 2024. Sections 7 and 8 changed eligibility for by-right accessory dwelling units in single-family zoning districts.",
      references: [link("Affordable Homes Act · sections 7 and 8", "https://www.mass.gov/info-details/adu-law-acts-of-2024-chapter-150-section-7-and-8")],
    },
    forecast: { status: primaryForecast ? "recorded" : "unavailable",
      description: registration ? `Registered forecast for ${registration.snapshot.outcome.collectionPeriod}. ${registration.snapshot.scenario.assumptions}`
        : snapshot ? `Retrospective model replay for the held-out 2025 ACS observation. ${snapshot.scenario.assumptions}`
          : "Published case forecasts are currently unavailable.",
      references: [
        ...(registrationHref ? [link("Exact prospective registration and scenario (JSON)", registrationHref)] :
          replayHref ? [link("Archived retrospective scenario and predictions (JSON)", replayHref)] : []),
        ...(primaryForecast?.forecasts.map(({ release, model, forecastMean, predictiveInterval95 }) =>
          link(`${model.label} · release v${release.version}`, `/api/knowledge/releases/${release.id}`,
            `${percent(forecastMean)} · 95% predictive interval ${percent(predictiveInterval95.lower)} to ${percent(predictiveInterval95.upper)}`,
            release.snapshotSha256)) ?? []),
        ...(primaryForecast?.anchorEvidence.map((record) => evidenceLink(record.transformation.label, record)) ?? []),
        ...registrations.map(({ slug, year }) =>
          link(`${year} registration · ${slug}`, `?forecast=${encodeURIComponent(slug)}#lifecycle-forecast`)),
        ...(registration ? [link("Return to the 2025 retrospective replay", "/policy-lab/massachusetts-adu/records#lifecycle-forecast")] : []),
      ],
    },
    implementation: { status: snapshot || registration?.reports.length ? "recorded" : "unavailable",
      description: snapshot ? `Effective ${snapshot.policy.effectiveDate}. ${snapshot.policy.implementation}` : "Archived rollout details are currently unavailable.",
      references: [
        ...(snapshot ? [
          link("State rollout source", snapshot.policy.implementationSourceUrl),
          ...snapshot.policy.reportedResults.map(({ label, value, unit, scope, sourceUrl }) =>
            link(label, sourceUrl, `${value.toLocaleString("en-US")} ${unit} · ${scope}`)),
        ] : []),
        ...(registration?.reports.map(({ slug, snapshot, supersedesId }) => {
          const kind = snapshot.version && snapshot.kind === "historical-context" ? "Historical context" : "Implementation report";
          const query = new URLSearchParams({ forecastSlug: registration.slug, reportSlug: slug });
          return link(`${kind} · ${slug}`, `/api/knowledge/intervention-forecasts/implementation?${query}`,
            `${snapshot.periodStart} to ${snapshot.periodEnd} · ${supersedesId ? "Correction · " : ""}${snapshot.implementation}`);
        }) ?? []),
      ],
    },
    observation: { status: registration ? review ? "recorded" : "pending" : snapshot ? "recorded" : "unavailable",
      description: registration ? review ? `${percent(review.snapshot.outcome.observation.value)} in the registered ACS outcome period. ${review.snapshot.outcome.dataset.limitations}`
        : "This registration is awaiting a published outcome review."
        : snapshot ? `${percent(snapshot.outcome.observation.value)} of Massachusetts renter households with computed rent burden spent at least 30% of income on gross rent in the 2025 ACS measure. ${snapshot.outcome.dataset.limitations}`
          : "Published outcome evidence is currently unavailable.",
      references: registration ? review ? [evidenceLink("Observed statewide rent burden", review.snapshot.outcome)] : []
        : snapshot ? [evidenceLink("Observed statewide rent burden", snapshot.outcome)] : [],
    },
    prediction: { status: registration ? review ? "recorded" : "pending" : snapshot ? "recorded" : "unavailable",
      description: registration ? review ? `The outcome review scores the frozen forecasts against their shared observation. ${review.snapshot.limitations}`
        : "Scoring is awaiting an eligible observed outcome."
        : snapshot ? "The retrospective check compares forecast errors and interval coverage against the same held-out ACS observation."
          : "The retrospective forecast check is currently unavailable.",
      references: registration ? review && registrationHref ? [link("Prospective outcome review and scores (JSON)", registrationHref)] : []
        : replayHref ? [link("Retrospective evaluation", replayHref)] : [],
    },
    causality: { status: causal ? causal.evaluations.length ? "recorded" : "pending" : "unavailable",
      description: causal?.evaluations.length
        ? "The causal assessments for the 2025 retrospective replay record comparison designs, estimands, identification assumptions, and limitations."
        : causal ? "A causal assessment for the 2025 retrospective replay has yet to be published."
          : "Causal evaluation records are currently unavailable.",
      references: [
        ...(causal?.evaluations.map(({ slug }) => link("Causal assessment for the retrospective replay",
          `/policy-lab/causal-evaluations?slug=${encodeURIComponent(slug)}`, slug)) ?? []),
        ...(records?.comparisons.map(({ id, slug, label }) => link(label,
          `/api/knowledge/structural-intervention-comparisons?slug=${encodeURIComponent(slug)}`, undefined, id)) ?? []),
      ],
    },
  } };
}
