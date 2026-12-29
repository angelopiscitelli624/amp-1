import "server-only";

import { createHash } from "node:crypto";
import { knowledgeWriter } from "./knowledge-writer";
import { KnowledgeWriteError } from "./write-input";

const permissions = {
  contributor: ["comment", "propose"],
  publisher: ["comment", "publish"],
  reviewer: ["comment", "review"],
  administrator: ["comment", "propose", "publish", "review", "administer"],
} as const;

type Role = keyof typeof permissions;
export const contributorRoles = Object.keys(permissions) as Role[];
export type ContributorPermission = (typeof permissions)[Role][number];
export type Contributor = {
  id: string;
  name: string;
  role: Role;
  revision: number;
  aduIdentity?: { required: true; bindingId?: string };
};

export const credentialEventsTable = "knowledge_governance.contributor_credential_events";
export const digestContributorToken = (token: string) => createHash("sha256").update(token).digest();

export async function authenticateContributor(request: Request): Promise<Contributor> {
  const token = contributorBearer(request);
  const principal = token && await findLocalContributor(token);
  if (!principal) throw new KnowledgeWriteError(401, "A valid contributor credential is required.");
  return principal;
}

export function contributorBearer(request: Request) {
  return /^Bearer ([!-~]{1,8192})$/i.exec(request.headers.get("authorization") ?? "")?.[1];
}

export async function findLocalContributor(token: string) {
  if (token.length > 512) return;
  const { rows: [principal] } = await knowledgeWriter().query<Contributor>(
    `select credential.contributor_id as id, credential.display_name as name, credential.role, credential.revision
     from ${credentialEventsTable} credential
     where credential.token_digest = $1 and credential.kind <> 'revoke' and not exists (
       select 1 from ${credentialEventsTable} newer
       where newer.contributor_id = credential.contributor_id and newer.revision > credential.revision
     )`, [digestContributorToken(token)]);
  return principal;
}

export function requireContributorPermission(principal: Contributor, permission: ContributorPermission) {
  const allowed: readonly ContributorPermission[] = permissions[principal.role];
  if (!allowed.includes(permission)) throw new KnowledgeWriteError(403, `This contributor role does not have the ${permission} permission.`);
}
