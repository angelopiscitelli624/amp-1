import type { NextRequest } from "next/server";
import { releaseResponse } from "@/src/knowledge/release-read";
import { listResearchQuestions, readResearchQuestion, writeResearchRecord } from "@/src/knowledge/research";
import { writeHandler } from "@/src/knowledge/write-handler";
import { slug } from "@/src/knowledge/write-input";

export const runtime = "nodejs";
export const POST = writeHandler(writeResearchRecord);

export function GET(request: NextRequest) {
  const question = request.nextUrl.searchParams.get("question");
  return releaseResponse(async (client) => question === null
    ? { questions: await listResearchQuestions(client) }
    : readResearchQuestion(client, slug({ question }, "question")));
}
