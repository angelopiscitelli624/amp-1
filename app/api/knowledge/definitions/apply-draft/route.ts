import { applyDefinitionDraft } from "@/src/knowledge/apply-framework-draft";
import { writeHandler } from "@/src/knowledge/write-handler";

export const runtime = "nodejs";
export const POST = writeHandler(applyDefinitionDraft);
