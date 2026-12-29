import "server-only";

import { authenticateContributor, contributorBearer, findLocalContributor, type Contributor } from "./contributor-permissions";
import { knowledgeWriter } from "./knowledge-writer";
import { KnowledgeWriteError } from "./write-input";

const revisionScope = "adu:revisions";
const unavailable = () => new KnowledgeWriteError(503, "ADU contributor identity is unavailable.");
const unauthorized = () => new KnowledgeWriteError(401, "A valid contributor credential is required.");

function httpsUrl(value: string | undefined) {
  const url = URL.parse(value ?? "");
  if (!url || url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw unavailable();
  return url;
}

function formEncode(value: string) {
  return new URLSearchParams({ value }).toString().slice("value=".length);
}

async function verifiedSubject(token: string) {
  const issuer = process.env.KNOWLEDGE_ADU_IDENTITY_ISSUER;
  const audience = process.env.KNOWLEDGE_ADU_IDENTITY_AUDIENCE;
  const clientId = process.env.KNOWLEDGE_ADU_IDENTITY_CLIENT_ID;
  const clientSecret = process.env.KNOWLEDGE_ADU_IDENTITY_CLIENT_SECRET;
  if (!issuer || !audience || !clientId || !clientSecret) throw unavailable();
  httpsUrl(issuer);
  const endpoint = httpsUrl(process.env.KNOWLEDGE_ADU_IDENTITY_INTROSPECTION_URL);

  const credentials = Buffer.from(`${formEncode(clientId)}:${formEncode(clientSecret)}`).toString("base64");
  let claims: Record<string, unknown>;
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { authorization: `Basic ${credentials}`, accept: "application/json" },
      body: new URLSearchParams({ token, token_type_hint: "access_token" }),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(3_000),
    });
    if (!response.ok) throw unavailable();
    const value: unknown = await response.json();
    if (!value || typeof value !== "object" || Array.isArray(value) || !("active" in value) || typeof value.active !== "boolean") {
      throw unavailable();
    }
    claims = value as Record<string, unknown>;
  } catch {
    throw unavailable();
  }

  const { active, iss, sub, aud, exp, nbf, scope, token_type: tokenType } = claims;
  const now = Date.now() / 1000;
  if (!active || iss !== issuer || typeof sub !== "string" || !/^[!-~]{1,255}$/.test(sub) ||
      !(aud === audience || (Array.isArray(aud) && aud.every((entry) => typeof entry === "string") && aud.includes(audience))) ||
      typeof exp !== "number" || !Number.isSafeInteger(exp) || exp <= now ||
      (nbf !== undefined && (typeof nbf !== "number" || !Number.isSafeInteger(nbf) || nbf > now)) ||
      typeof tokenType !== "string" || tokenType.toLowerCase() !== "bearer" ||
      typeof scope !== "string" || !scope.split(" ").includes(revisionScope)) {
    throw unauthorized();
  }
  return { issuer, subject: sub };
}

export async function authenticateResearchRevisionContributor(request: Request): Promise<Contributor> {
  const mode = process.env.KNOWLEDGE_ADU_IDENTITY_MODE ?? "local";
  if (mode === "local") return authenticateContributor(request);
  if (mode !== "introspection") throw unavailable();

  const token = contributorBearer(request);
  if (!token) throw unauthorized();
  const local = await findLocalContributor(token);
  // The shared endpoint also serves NYC. The database restricts where this credential may act.
  if (local) return { ...local, aduIdentity: { required: true } };

  const { issuer, subject } = await verifiedSubject(token);
  const { rows: [binding] } = await knowledgeWriter().query<Contributor & { binding_id: string }>(
    "select * from scientific_knowledge.resolve_adu_revision_identity($1, $2)", [issuer, subject]);
  if (!binding) throw unauthorized();
  const { binding_id: bindingId, ...principal } = binding;
  return { ...principal, aduIdentity: { required: true, bindingId } };
}
