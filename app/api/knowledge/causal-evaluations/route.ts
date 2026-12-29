import type { NextRequest } from "next/server";
import {
  listCausalEvaluations, publishCausalEvaluation, readCausalEvaluation,
} from "@/src/knowledge/causal-intervention-evaluation";
import {
  listCausalPanelEvaluations, publishCausalPanelEvaluation, readCausalPanelDesign, readCausalPanelEvaluation, readCausalPanelProtocol,
  registerCausalPanelProtocol,
} from "@/src/knowledge/causal-panel-assessment";
import { releaseResponse } from "@/src/knowledge/release-read";
import { writeHandler } from "@/src/knowledge/write-handler";
import { choice, KnowledgeWriteError, slug } from "@/src/knowledge/write-input";

export const runtime = "nodejs";
export const POST = writeHandler((client, input, provenance) => {
  if (input.action === undefined) return publishCausalEvaluation(client, input, provenance);
  const action = choice(input, "action", ["register-speed-protocol", "evaluate-speed-panel"]);
  if (action === "evaluate-speed-panel") return publishCausalPanelEvaluation(client, input, provenance);
  const design = readCausalPanelDesign(input);
  if (design.caseSlug === "nyc-congestion-pricing" && design.evidenceKind === "observed") {
    const { treated, calendar } = design.protocol;
    if (treated !== "nyc" || calendar.anticipationStart > "2024-11-11" ||
        calendar.postStart !== "2025-01-06" || calendar.endExclusive !== "2025-04-28") {
      throw new KnowledgeWriteError(422, "The NYC launch design must reserve the announcement period and use the registered January–April 2025 window.");
    }
  }
  return registerCausalPanelProtocol(client, slug(input), design, provenance);
});

export function GET(request: NextRequest) {
  const query = request.nextUrl.searchParams;
  return releaseResponse(async (client) => {
    const params = Object.fromEntries(query);
    if (query.has("protocolSlug")) return readCausalPanelProtocol(client, slug(params, "protocolSlug"));
    const caseSlug = query.has("caseSlug") ? slug(params, "caseSlug") : undefined;
    if (!query.has("slug")) return caseSlug ? listCausalPanelEvaluations(client, caseSlug) :
      listCausalEvaluations(client, query.has("replaySlug") ? slug(params, "replaySlug") : undefined);
    const evaluation = slug(params);
    if (caseSlug) return readCausalPanelEvaluation(client, evaluation, caseSlug);
    try {
      return await readCausalEvaluation(client, evaluation);
    } catch (error) {
      if (!(error instanceof KnowledgeWriteError && error.status === 404)) throw error;
      return readCausalPanelEvaluation(client, evaluation);
    }
  });
}
