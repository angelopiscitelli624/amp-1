import type { NextRequest } from "next/server";
import { entityKinds } from "@/src/knowledge/ontology-types";
import { releaseResponse } from "@/src/knowledge/release-read";
import { writeHandler } from "@/src/knowledge/write-handler";
import { choice, string } from "@/src/knowledge/write-input";
import { writeDefinition } from "@/src/knowledge/write-records";

export const runtime = "nodejs";
export const POST = writeHandler(writeDefinition);

export async function GET(request: NextRequest) {
  return releaseResponse(async (client) => {
    const query = Object.fromEntries(request.nextUrl.searchParams);
    const entityKind = choice(query, "entityKind", entityKinds);
    const currentStatus = "scientificStatus" in query ? string(query, "scientificStatus", 40) : null;
    const { rows } = await client.query<{ status: string }>(
      `select status from scientific_knowledge.definition_lifecycle($1)
       where ($2::text is null and cardinality(predecessors) = 0) or $2 = any(predecessors)`,
      [entityKind, currentStatus],
    );
    return { nextStatuses: rows.map(({ status }) => status) };
  });
}
