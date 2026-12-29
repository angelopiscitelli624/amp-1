import "server-only";

import { Pool, type PoolClient } from "pg";
import { aduCitationKey, aduCitationLimit, type AduCitation, type AduComment, type AduDiscussion } from "./adu-deliberation-types";
import type { Contributor } from "./contributor-permissions";
import { checkFields, KnowledgeWriteError, string, uuid } from "./write-input";

const pageSize = 25;
let pool: Pool | undefined;
type Reader = Pick<PoolClient, "query">;
const table = "scientific_knowledge.adu_deliberation_comments";
const columns = `comment.id, comment.display_name as "displayName", comment.contributor_id as "contributorId", comment.body, comment.citations,
  comment.posted_at as "postedAt",
  case when parent.id is not null then jsonb_build_object('id', parent.id, 'displayName', parent.display_name) end as parent`;
const commentsQuery = `select ${columns} from ${table} as comment left join ${table} as parent on parent.id = comment.parent_id`;

export async function readAduDiscussion(reader: Reader, before?: string): Promise<AduDiscussion> {
  const cursor = before === undefined ? null : uuid({ before }, "before");
  const { rows } = await reader.query<AduComment>(`${commentsQuery}
    where $1::uuid is null or (comment.posted_at, comment.id) < (select posted_at, id from ${table} where id = $1)
    order by comment.posted_at desc, comment.id desc limit $2`, [cursor, pageSize + 1]);
  const comments = rows.slice(0, pageSize);
  return { comments, nextCursor: rows.length > pageSize ? comments.at(-1)!.id : null };
}

export function readAduCommentInput(input: Record<string, unknown>) {
  checkFields(input, ["id", "parentId", "body", "citations"], "Discussion comment");
  const id = uuid(input, "id");
  const parentId = input.parentId == null ? null : uuid(input, "parentId");
  if (id === parentId) throw new KnowledgeWriteError(422, "Choose a different comment to reply to.");
  const { citations } = input;
  if (!Array.isArray(citations) || citations.length < 1 || citations.length > aduCitationLimit) {
    throw new KnowledgeWriteError(400, `Choose between 1 and ${aduCitationLimit} citations.`);
  }
  const keys = citations.map((key) => string({ key }, "key", 110).toLowerCase());
  if (new Set(keys).size !== keys.length) throw new KnowledgeWriteError(400, "Choose distinct citations.");
  return { id, parentId, keys, body: string(input, "body", 4000) };
}

export async function publishAduComment(databaseUrl: string, input: ReturnType<typeof readAduCommentInput>, catalog: AduCitation[], principal: Contributor) {
  const lookup = new Map(catalog.map((citation) => [aduCitationKey(citation), citation]));
  const citations = input.keys.map((key) => {
    const citation = lookup.get(key);
    if (!citation) throw new KnowledgeWriteError(422, "Choose an exact finding, evidence record, or scenario version published for this case.");
    return citation;
  });
  if (!pool) {
    pool = new Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 3000, statement_timeout: 8000, max: 3 });
    pool.on("error", () => console.error("An idle ADU discussion writer connection was lost."));
  }
  const { id, parentId, body } = input;
  try {
    await pool.query(`insert into ${table} (id, parent_id, display_name, body, citations, contributor_id)
      values ($1, $2, $3, $4, $5, $6) on conflict (id) do nothing`, [id, parentId, principal.name, body, JSON.stringify(citations), principal.id]);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "23503") {
      throw new KnowledgeWriteError(422, "The comment you are replying to could not be found.");
    }
    throw error;
  }
  const { rows: [comment] } = await pool.query<AduComment>(`${commentsQuery} where comment.id = $1`, [id]);
  if (!comment || comment.contributorId !== principal.id || comment.body !== body || (comment.parent?.id ?? null) !== parentId ||
      JSON.stringify(comment.citations.map(aduCitationKey)) !== JSON.stringify(input.keys)) {
    throw new KnowledgeWriteError(409, "This submission already exists with different content. Start a new comment.");
  }
  return comment;
}
