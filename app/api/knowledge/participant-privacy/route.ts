import { knowledgeErrorBody } from "@/src/knowledge/composition-diagnostics";
import { authenticateContributor } from "@/src/knowledge/contributor-permissions";
import { knowledgeWriter } from "@/src/knowledge/knowledge-writer";
import { checkFields, choice, KnowledgeWriteError, object } from "@/src/knowledge/write-input";

export const runtime = "nodejs";

const notice = {
  purpose: "synthetic-participant-privacy-v1",
  noticeVersion: 1,
  use: "Test participant privacy controls with a made-up rating from 1 to 5.",
  retentionHours: 168,
  access: "This credential may read and export its own record during the consent period.",
  erasure: "Withdrawal and deletion remove the consent and rating. Expired records become inaccessible and are eligible for purge.",
};
const headers = { "Cache-Control": "no-store" };
const actions = ["consent", "record", "read", "export", "withdraw", "delete", "purge"] as const;
const errors = {
  unauthorized: [401, "A valid contributor credential is required."],
  forbidden: [403, "An administrator credential is required to purge expired records."],
  "purpose-mismatch": [422, "The request must use the synthetic participant purpose."],
  "invalid-consent": [422, "Affirmatively accept the current synthetic participant notice."],
  "invalid-rating": [422, "Supply an integer rating from 1 to 5."],
  "consent-required": [409, "Active consent is required to record a rating."],
  "not-found": [404, "No active synthetic participant record was found."],
  "invalid-action": [400, "Select a supported participant action."],
} as const;
type Result = { outcome: "ok"; result: object } | { outcome: keyof typeof errors };

function disabled() {
  return process.env.KNOWLEDGE_SYNTHETIC_PARTICIPANT_PRIVACY !== "1";
}

function unavailableRoute() {
  return Response.json({ error: "Synthetic participant privacy is unavailable." }, { status: 404, headers });
}

export function GET() {
  return disabled() ? unavailableRoute() : Response.json(notice, { headers });
}

export async function POST(request: Request) {
  if (disabled()) return unavailableRoute();
  try {
    const principal = await authenticateContributor(request);
    const input = object(await request.json().catch(() => {
      throw new KnowledgeWriteError(400, "Request body must be valid JSON.");
    }));
    const kind = choice(input, "kind", actions);
    const fields = ["kind", "purpose"];
    if (kind === "consent") fields.push("noticeVersion", "agreed");
    if (kind === "record") fields.push("rating");
    checkFields(input, fields, "Synthetic participant action");
    if (input.purpose !== notice.purpose) throw new KnowledgeWriteError(...errors["purpose-mismatch"]);
    if (kind === "consent" && (input.noticeVersion !== notice.noticeVersion || input.agreed !== true)) {
      throw new KnowledgeWriteError(...errors["invalid-consent"]);
    }
    if (kind === "record" && (typeof input.rating !== "number" || !Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5)) {
      throw new KnowledgeWriteError(...errors["invalid-rating"]);
    }
    const { rows: [{ value }] } = await knowledgeWriter().query<{ value: Result }>(
      "select knowledge_governance.synthetic_participant_action($1,$2,$3,$4,$5,$6,$7) as value",
      [principal.id, principal.revision, notice.purpose, kind, input.noticeVersion ?? null, input.agreed ?? null, input.rating ?? null]);
    if (value.outcome !== "ok") {
      const [status, message] = errors[value.outcome];
      throw new KnowledgeWriteError(status, message);
    }
    return Response.json(value.result, {
      headers: kind === "export" ? { ...headers, "Content-Disposition": 'attachment; filename="synthetic-participant.json"' } : headers,
    });
  } catch (error) {
    if (error instanceof KnowledgeWriteError) {
      return Response.json(knowledgeErrorBody(error), { status: error.status,
        headers: error.status === 401 ? { ...headers, "WWW-Authenticate": "Bearer" } : headers });
    }
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    console.error("Synthetic participant operation failed.", code);
    return Response.json({ error: "Synthetic participant records are unavailable." }, { status: 503, headers });
  }
}
