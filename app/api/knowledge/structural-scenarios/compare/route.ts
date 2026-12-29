import { releaseResponse } from "@/src/knowledge/release-read";
import { compareStructuralScenarios } from "@/src/knowledge/structural-scenarios";
import { revision, uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";

export function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  return releaseResponse((client) => {
    const pin = (side: "reference" | "alternative") => {
      const id = query.get(`${side}Id`);
      const version = Number(query.get(`${side}Version`));
      return { id: uuid({ id }, "id"), version: revision({ version }, "version") };
    };
    return compareStructuralScenarios(client, pin("reference"), pin("alternative"));
  });
}
