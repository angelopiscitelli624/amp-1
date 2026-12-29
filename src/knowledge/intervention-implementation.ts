import "server-only";

import type { PoolClient } from "pg";
import type { Provenance as RecordedProvenance } from "./graph-types";
import { forecastDate, forecastRegistrationTable, type InterventionForecastProtocol } from "./intervention-forecast-protocol";
import { readStructuralScenario, sourceUrl } from "./structural-intervention-evaluation";
import type { Provenance } from "./write-handler";
import { checkFields, choice, finiteNumber, KnowledgeWriteError, list, slug, string } from "./write-input";

type Reader = Pick<PoolClient, "query">;
type Scenario = ReturnType<typeof readStructuralScenario>;
type Plan = Partial<Pick<InterventionForecastProtocol, "population" | "geography" | "intervention" |
  "comparisonCondition" | "timeHorizon">> & { scenario: Scenario | InterventionForecastProtocol["scenario"] };
type ReportPeriod = { periodStart: string; periodEnd: string; sourceUrl: string };
type LegacySnapshot = ReportPeriod & { version?: never; implementation: string; deviations: string };
type StructuredSnapshot = ReportPeriod & {
  version: 1;
  kind: "implementation" | "historical-context";
  planned: Plan;
  implementation: string;
  measurements: { measure: string; value: number; unit: string; precision: "reported" | "approximate"; coverage: string; sourceUrl: string }[];
  unknowns: { item: string; reason: string }[];
  deviations: { assumption: string; status: "confirmed" | "none-detected" | "undetermined"; explanation: string }[];
  coverageGaps: { dimension: "population" | "geography" | "time"; excluded: string; implication: string }[];
};
export type ImplementationReport = {
  id: string; slug: string; supersedesId?: string; snapshot: LegacySnapshot | StructuredSnapshot; provenance: RecordedProvenance;
};
type ReportRow = Omit<ImplementationReport, "supersedesId"> & { supersedesId: string | null };
type Registration = { id: string; snapshot: { protocol?: InterventionForecastProtocol; scenario?: Scenario } };

const table = "scientific_knowledge.intervention_implementation_reports";
const fields = `id, slug, supersedes_id as "supersedesId", snapshot,
  jsonb_build_object('author', author, 'source', source, 'rationale', rationale, 'createdAt', created_at) as provenance`;

async function getRegistration(client: Reader, forecastSlug: string) {
  const { rows: [forecast] } = await client.query<Registration>(
    `select id, snapshot from ${forecastRegistrationTable} where slug = $1`, [forecastSlug]);
  if (!forecast) throw new KnowledgeWriteError(404, "Prospective forecast registration was not found.");
  return forecast;
}

function reportRecord({ supersedesId, ...report }: ReportRow): ImplementationReport {
  return { ...report, ...(supersedesId && { supersedesId }) };
}

export async function listImplementationReports(client: Reader, forecastId: string) {
  const { rows } = await client.query<ReportRow>(
    `select ${fields} from ${table} where forecast_id = $1 order by created_at, id`, [forecastId]);
  return rows.map(reportRecord);
}

export function latestImplementationReports(reports: ImplementationReport[]) {
  const superseded = new Set(reports.map(({ supersedesId }) => supersedesId));
  return reports.filter(({ id }) => !superseded.has(id));
}

export function currentImplementationReports(reports: ImplementationReport[]) {
  return latestImplementationReports(reports).filter(({ snapshot }) => snapshot.version === undefined || snapshot.kind === "implementation");
}

export async function readForecastImplementation(client: Reader, forecastSlug: string, reportSlug?: string) {
  const forecast = await getRegistration(client, forecastSlug);
  if (reportSlug === undefined) return { forecastId: forecast.id, reports: await listImplementationReports(client, forecast.id) };
  const { rows: [report] } = await client.query<ReportRow>(
    `select ${fields} from ${table} where forecast_id = $1 and slug = $2`, [forecast.id, reportSlug]);
  if (!report) throw new KnowledgeWriteError(404, "Implementation report was not found for this registration.");
  return { forecastId: forecast.id, report: reportRecord(report) };
}

export const structuredImplementationFields = ["forecastSlug", "slug", "kind", "source", "rationale",
  "sourceUrl", "periodStart", "periodEnd", "implementation", "measurements", "unknowns", "deviations", "coverageGaps",
  "supersedesSlug"] as const;

export function readImplementationPeriod(input: Record<string, unknown>): ReportPeriod {
  const periodStart = forecastDate(input, "periodStart");
  const periodEnd = forecastDate(input, "periodEnd");
  if (periodEnd < periodStart) throw new KnowledgeWriteError(400, "The reporting period must end on or after its start.");
  return { periodStart, periodEnd, sourceUrl: sourceUrl(input, "sourceUrl") };
}

export function readStructuredImplementationReport(input: Record<string, unknown>, forecast: Registration): StructuredSnapshot {
  const kind = choice(input, "kind", ["implementation", "historical-context"]);
  const period = readImplementationPeriod(input);
  const protocol = forecast.snapshot.protocol;
  const scenario = protocol?.scenario ?? forecast.snapshot.scenario;
  if (!scenario) throw new KnowledgeWriteError(422, "The forecast has no recorded intervention scenario.");
  if (kind === "historical-context" && protocol && period.periodEnd >= protocol.timeHorizon.start) {
    throw new KnowledgeWriteError(422, "A historical context report must predate the registered forecast horizon.");
  }

  const measurements = list(input, "measurements", (entry) => {
    checkFields(entry, ["measure", "value", "unit", "precision", "coverage", "sourceUrl"], "Implementation measurement");
    return { measure: string(entry, "measure", 250), value: finiteNumber(entry, "value"), unit: string(entry, "unit", 100),
      precision: choice(entry, "precision", ["reported", "approximate"]), coverage: string(entry, "coverage"),
      sourceUrl: sourceUrl(entry, "sourceUrl") };
  });
  const unknowns = list(input, "unknowns", (entry) => {
    checkFields(entry, ["item", "reason"], "Implementation unknown");
    return { item: string(entry, "item", 250), reason: string(entry, "reason") };
  });
  const deviations = list(input, "deviations", (entry) => {
    checkFields(entry, ["assumption", "status", "explanation"], "Implementation deviation");
    return { assumption: string(entry, "assumption", 250),
      status: choice(entry, "status", ["confirmed", "none-detected", "undetermined"]), explanation: string(entry, "explanation") };
  });
  const coverageGaps = list(input, "coverageGaps", (entry) => {
    checkFields(entry, ["dimension", "excluded", "implication"], "Implementation coverage gap");
    return { dimension: choice(entry, "dimension", ["population", "geography", "time"]),
      excluded: string(entry, "excluded"), implication: string(entry, "implication") };
  });
  return {
    version: 1, kind, ...period,
    planned: { scenario, ...(protocol && {
      population: protocol.population, geography: protocol.geography, intervention: protocol.intervention,
      comparisonCondition: protocol.comparisonCondition, timeHorizon: protocol.timeHorizon,
    }) },
    implementation: string(input, "implementation"), measurements, unknowns, deviations, coverageGaps,
  };
}

export async function recordForecastImplementation(client: PoolClient, input: Record<string, unknown>, provenance: Provenance) {
  const forecast = await getRegistration(client, slug(input, "forecastSlug"));
  checkFields(input, structuredImplementationFields, "Structured implementation report");
  return saveImplementationReport(client, forecast.id, input, readStructuredImplementationReport(input, forecast), provenance);
}

export async function saveImplementationReport(client: PoolClient, forecastId: string, input: Record<string, unknown>,
  snapshot: ImplementationReport["snapshot"], provenance: Provenance) {
  let supersedesId: string | null = null;
  if (input.supersedesSlug !== undefined) {
    const { rows: [previous] } = await client.query<ReportRow>(
      `select ${fields} from ${table} where forecast_id = $1 and slug = $2`, [forecastId, slug(input, "supersedesSlug")]);
    if (!previous) throw new KnowledgeWriteError(422, "A correction must refer to a report on the same forecast registration.");
    if (!("kind" in snapshot) || (previous.snapshot.version ? previous.snapshot.kind : "implementation") !== snapshot.kind) {
      throw new KnowledgeWriteError(422, "A correction must keep the original report kind.");
    }
    supersedesId = previous.id;
  }
  const { rows: [report] } = await client.query<ReportRow>(
    `insert into ${table} (forecast_id, slug, supersedes_id, snapshot, author, source, rationale)
     values ($1,$2,$3,$4,$5,$6,$7) returning ${fields}`,
    [forecastId, slug(input), supersedesId, snapshot, provenance.author, provenance.source, provenance.rationale]);
  return reportRecord(report);
}
