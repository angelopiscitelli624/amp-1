import "server-only";

import type { PoolClient } from "pg";
import { getHousingEvidence } from "./evidence";
import { knowledgeReader, queryKnowledgeGraph } from "./graph";
import { completeHousingSupplyRound, getHousingFinancingRound } from "./housing-follow-up";
import { getHousingJointInputs } from "./housing-joint-inputs";
import { rankHousingObservations } from "./information-gain";
import { housingToyFixtures } from "./inference-types";
import { getRelease, listReleases } from "./releases";
import { KnowledgeWriteError } from "./write-input";

type Reader = Pick<PoolClient, "query">;
const domain = "housing-affordability";

async function ifPresent<T>(promise: Promise<T>) {
  try {
    return await promise;
  } catch (error) {
    if (error instanceof KnowledgeWriteError && error.status === 404) return null;
    throw error;
  }
}

async function readFramework(client: Reader, slug: string) {
  const [latest] = await listReleases(client, { domain, framework: slug });
  const graph = latest ? (await getRelease(client, latest.id)).snapshot : await queryKnowledgeGraph(client, domain, slug, null);
  if (!graph) return null;
  const claims = graph.claims.filter(({ status, membershipRole }) => status === "hypothesized" &&
    (membershipRole === "adopts" || membershipRole === "proposes"));
  return { framework: graph.framework, claims, release: latest };
}

async function readLatestRun(client: Reader) {
  const query = new URLSearchParams();
  const firstRound = await ifPresent(getHousingFinancingRound(client, query));
  if (firstRound) {
    const secondRound = await ifPresent(completeHousingSupplyRound(client, query, firstRound));
    return secondRound?.after ?? firstRound.result.after;
  }
  const original = await ifPresent(getHousingJointInputs(client, query));
  return original ? rankHousingObservations(original.releases, original.evidence) : null;
}

export async function getHousingOverview() {
  const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
  if (!databaseUrl) return null;
  try {
    const client = knowledgeReader(databaseUrl);
    const [supply, demand, run] = await Promise.all([
      readFramework(client, housingToyFixtures.supply.framework),
      readFramework(client, housingToyFixtures.demand.framework),
      readLatestRun(client),
    ]);
    const evidence = run?.evidence ?? await ifPresent(getHousingEvidence(client, new URLSearchParams({ scenario: "both" }))) ?? [];
    return { supply, demand, run, evidence };
  } catch (error) {
    console.error("Housing overview read failed.", error instanceof Error && "code" in error ? error.code : undefined);
    return null;
  }
}
