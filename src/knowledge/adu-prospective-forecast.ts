import "server-only";

import type { PoolClient } from "pg";
import { getDatasetEvidence } from "./dataset-evidence";
import type { DatasetEvidence } from "./dataset-evidence-types";
import { forecastScoring, recordForecastScoreInputs, scoreForecasts } from "./forecast-score-comparison";
import type { Provenance as RecordedProvenance } from "./graph-types";
import {
  buildForecastProtocol, forecastRegistrationFields, forecastRegistrationTable, loadForecastInputs, readForecastAnchorIds,
  saveForecastRegistration, type ForecastRegistration, type FixedInterventionForecastProtocol,
} from "./intervention-forecast-protocol";
import {
  currentImplementationReports, listImplementationReports, readImplementationPeriod, readStructuredImplementationReport,
  saveImplementationReport, structuredImplementationFields, type ImplementationReport,
} from "./intervention-implementation";
import { eligibleProspectiveEvidence } from "./intervention-outcome-evaluation";
import type { ArchivedStructuralForecast } from "./structural-forecast";
import { readStructuralScenario } from "./structural-intervention-evaluation";
import type { Provenance } from "./write-handler";
import { checkFields, KnowledgeWriteError, revision, slug, string, uuid } from "./write-input";

type Reader = Pick<PoolClient, "query">;
type Forecast = ArchivedStructuralForecast;
const massachusettsRow = "0400000US25";
const transformationSlug = "rent-burden-30-plus";
const numerator = ["B25070_E007", "B25070_E008", "B25070_E009", "B25070_E010"];

function acsSource(year: number) {
  return `https://www2.census.gov/programs-surveys/acs/summary_file/${year}/table-based-SF/data/1YRData/acsdt1y${year}-b25070.dat`;
}

function isRentBurden({ observation, transformation }: DatasetEvidence) {
  return observation.rowKey === massachusettsRow && observation.unit === "percent" &&
    transformation.slug === transformationSlug && transformation.kind === "percent-of-total" &&
    transformation.version === 1 && transformation.total === "B25070_E001" &&
    transformation.exclusions.length === 1 && transformation.exclusions[0] === "B25070_E011" &&
    transformation.numerator.length === numerator.length &&
    numerator.every((column) => transformation.numerator.includes(column));
}

const provenanceSql = "jsonb_build_object('author', author, 'source', source, 'rationale', rationale, 'createdAt', created_at)";
const recordFields = `id, snapshot, ${provenanceSql} as provenance`;
const forecastTable = forecastRegistrationTable;
const reviewTable = "scientific_knowledge.adu_outcome_reviews";

type RecordOf<Snapshot> = { id: string; snapshot: Snapshot; provenance: RecordedProvenance };
type Registration = ForecastRegistration<{
  scenario: ReturnType<typeof readStructuralScenario>;
  outcome: {
    year: number; rowKey: string; unit: string; target: DatasetEvidence["target"];
    measure: string; collectionPeriod: string; sourceUrl: string;
  };
  anchorEvidence: DatasetEvidence[];
  forecasts: Forecast[];
  scoring: typeof forecastScoring.prospective;
  protocol?: FixedInterventionForecastProtocol;
}>;

type Review = RecordOf<{
  outcome: DatasetEvidence; reports: ImplementationReport[]; limitations: string; scoring: Registration["snapshot"]["scoring"];
  scores: ReturnType<typeof scoreForecasts>;
  comparisonInputs?: ReturnType<typeof recordForecastScoreInputs<Registration["snapshot"]["scoring"]>>;
}>;

export type AduProspectiveForecast = Registration & { reports: ImplementationReport[]; review: Review | null };

async function registration(reader: Reader, slug: string) {
  const { rows: [record] } = await reader.query<Registration>(
    `select ${forecastRegistrationFields} from ${forecastTable} where slug = $1 and program = 'massachusetts-adu'`, [slug],
  );
  if (!record) throw new KnowledgeWriteError(404, "Prospective forecast registration was not found.");
  return record;
}

export async function readAduProspectiveForecast(reader: Reader, slug: string): Promise<AduProspectiveForecast> {
  const record = await registration(reader, slug);
  const { rows: [review] } = await reader.query<Review>(
    `select ${recordFields} from ${reviewTable} where forecast_id = $1`, [record.id],
  );
  if (review) {
    review.snapshot.comparisonInputs ??= recordForecastScoreInputs(review.snapshot.scoring, record.snapshot.forecasts,
      review.snapshot.outcome);
  }
  return { ...record, reports: await listImplementationReports(reader, record.id), review: review ?? null };
}

export async function listAduProspectiveForecasts(reader: Reader, domain: string) {
  const { rows } = await reader.query<Pick<Registration, "id" | "slug" | "provenance"> & {
    year: number; reviewed: boolean; supersedesId: string | null;
  }>(`
    select id, slug, (snapshot -> 'outcome' ->> 'year')::integer as year, supersedes_id as "supersedesId",
      ${provenanceSql} as provenance, exists (select 1 from ${reviewTable} where forecast_id = forecast.id) as reviewed
    from ${forecastTable} as forecast
    where program = 'massachusetts-adu' and domain_id = (select id from scientific_knowledge.domains where slug = $1)
    order by created_at desc, id desc
  `, [domain]);
  return { forecasts: rows };
}

export async function registerAduForecast(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  const registrationSlug = slug(input);
  const scenario = readStructuralScenario(input.scenario);
  const year = revision(input, "outcomeYear");
  if (year > 9999) throw new KnowledgeWriteError(422, "Select an ACS outcome year with four digits.");
  const firstId = uuid(input, "firstReleaseId");
  const secondId = uuid(input, "secondReleaseId");
  const releaseIds = [firstId, secondId];
  const inputs = await loadForecastInputs(client, releaseIds, readForecastAnchorIds(input.anchorEvidenceIds));
  const { anchorEvidence, domainId } = inputs;
  const [measure, ...otherMeasures] = anchorEvidence.filter(isRentBurden);
  if (!measure || otherMeasures.length) {
    throw new KnowledgeWriteError(422, "Select exactly one Massachusetts ACS B25070 rent-burden anchor.");
  }
  const anchorYear = Number(/^January through December (\d{4})$/.exec(measure.dataset.collectionPeriod)?.[1]);
  if (!(anchorYear < year) || measure.dataset.sourceUrl !== acsSource(anchorYear) ||
      anchorEvidence.some(({ dataset }) => dataset.sourceUrl === acsSource(year))) {
    throw new KnowledgeWriteError(422, "Use an earlier ACS vintage as the forecast anchor.");
  }

  const outcome = {
    year, rowKey: massachusettsRow, unit: measure.observation.unit, target: measure.target,
    measure: "Share of Massachusetts renter-occupied units paying at least 30% of income in gross rent, among units with a computed ratio.",
    collectionPeriod: `January through December ${year}`, sourceUrl: acsSource(year),
  };
  const superseded = input.supersedesSlug === undefined ? null : await registration(client, slug(input, "supersedesSlug"));
  if (superseded && (superseded.domainId !== domainId || superseded.snapshot.outcome.year !== year ||
      superseded.snapshot.outcome.target.definitionId !== outcome.target.definitionId)) {
    throw new KnowledgeWriteError(422, "An amendment must retain the original domain, outcome vintage, and measure.");
  }
  const { protocol, predictions } = buildForecastProtocol({
    population: "Massachusetts renter-occupied housing units with a computed gross rent-to-household income ratio.",
    geography: "The ACS outcome is statewide, including Boston. The by-right policy applies in Massachusetts municipalities covered by the Zoning Act.",
    intervention: "By-right accessory dwelling units under the Massachusetts Affordable Homes Act, represented by the registered intervention assignments.",
    comparisonCondition: "Use the same anchor evidence and each model’s baseline assignments without the registered intervention change.",
    timeHorizon: { start: `${year}-01-01`, end: `${year}-12-31` },
  }, scenario, [{
    slug: "rent-burden", anchorEvidenceId: measure.id, measure: outcome.measure,
    collectionPeriod: outcome.collectionPeriod, sourceUrl: outcome.sourceUrl,
  }], inputs);
  const snapshot = {
    scenario, outcome, anchorEvidence, forecasts: predictions[0].forecasts, scoring: protocol.scoring, protocol,
  };
  return saveForecastRegistration(client, {
    slug: registrationSlug, domainId, releaseIds, program: "massachusetts-adu", supersedesId: superseded?.id, snapshot,
  }, provenance);
}

export async function recordAduImplementation(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  const forecast = await registration(client, slug(input, "forecastSlug"));
  if (input.kind === undefined) {
    const snapshot = { ...readImplementationPeriod(input), implementation: string(input, "implementation"),
      deviations: string(input, "deviations") };
    return saveImplementationReport(client, forecast.id, input, snapshot, provenance);
  }
  checkFields(input, [...structuredImplementationFields, "action"], "Structured implementation report");
  return saveImplementationReport(client, forecast.id, input, readStructuredImplementationReport(input, forecast), provenance);
}

export async function reviewAduOutcome(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  const forecast = await registration(client, slug(input, "forecastSlug"));
  const outcome = await getDatasetEvidence(client, uuid(input, "outcomeEvidenceId"));
  const expected = forecast.snapshot.outcome;
  if (outcome.domainId !== forecast.domainId || !isRentBurden(outcome) ||
      outcome.target.entityId !== expected.target.entityId || outcome.target.definitionId !== expected.target.definitionId ||
      outcome.target.revision !== expected.target.revision || outcome.dataset.sourceUrl !== expected.sourceUrl ||
      outcome.dataset.collectionPeriod !== expected.collectionPeriod) {
    throw new KnowledgeWriteError(422, "The evidence must match the registered measure, Massachusetts row, and ACS vintage.");
  }
  const comparisonInputs = recordForecastScoreInputs(forecast.snapshot.scoring, forecast.snapshot.forecasts, outcome);
  const scores = scoreForecasts(comparisonInputs.forecasts, comparisonInputs.outcome.value);
  const snapshot: Review["snapshot"] = {
    outcome, reports: currentImplementationReports(await listImplementationReports(client, forecast.id)),
    scores, scoring: forecast.snapshot.scoring, comparisonInputs,
    limitations: string(input, "limitations"),
  };
  if (!snapshot.reports.length) throw new KnowledgeWriteError(422, "Record implementation before publishing the outcome review.");
  await eligibleProspectiveEvidence(client, forecast.id, outcome);
  const { rows: [review] } = await client.query<Review>(`
    insert into ${reviewTable} (forecast_id, outcome_evidence_id, snapshot, author, source, rationale)
    values ($1, $2, $3, $4, $5, $6) returning ${recordFields}
  `, [forecast.id, outcome.id, JSON.stringify(snapshot), provenance.author, provenance.source, provenance.rationale]);
  return review;
}
