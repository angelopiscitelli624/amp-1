import "server-only";

import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import type { Contributor } from "./contributor-permissions";
import type { Provenance as RecordedProvenance } from "./graph-types";
import type { Provenance } from "./write-handler";
import { checkFields, KnowledgeWriteError, object, string, uuid } from "./write-input";

type Reader = Pick<PoolClient, "query">;
type Summary = { id: string; title: string; createdAt: string };
export type SavedComparison<Comparison> = Summary & { snapshot: Comparison; provenance: RecordedProvenance };

export function comparisonArchive<Comparison extends { inputs: unknown }>(
  tableName: "mixed_composition_comparisons" | "held_out_comparisons",
  label: string,
  replay: (client: Reader, inputs: Record<string, unknown>) => Promise<Comparison>,
) {
  const table = `scientific_knowledge.${tableName}`;
  const summaryFields = `id, title, created_at as "createdAt"`;
  const fields = `${summaryFields}, snapshot, jsonb_build_object('author', author, 'contributorId', contributor_id,
    'source', source, 'rationale', rationale, 'createdAt', created_at) as provenance`;

  async function find(client: Reader, id: string) {
    const { rows: [record] } = await client.query<SavedComparison<Comparison>>(`select ${fields} from ${table} where id = $1`, [id]);
    return record;
  }

  async function get(client: Reader, id: string) {
    const record = await find(client, id);
    if (!record) throw new KnowledgeWriteError(404, `${label} was not found.`);
    return record;
  }

  return {
    get,
    async list(client: Reader, releaseId: string) {
      const { rows } = await client.query<Summary>(`select ${summaryFields} from ${table}
        where numerator_release_id = $1 or denominator_release_id = $1 order by created_at desc, id`, [releaseId]);
      return { comparisons: rows };
    },
    async save(client: PoolClient, input: Record<string, unknown>, provenance: Provenance, principal: Contributor) {
      checkFields(input, ["id", "title", "inputs", "source", "rationale"], label);
      const id = uuid(input, "id");
      const title = string(input, "title", 200);
      const inputs = object(input.inputs);
      function acceptRetry(record: SavedComparison<Comparison>) {
        if (record.title !== title || record.provenance.contributorId !== principal.id ||
            record.provenance.source !== provenance.source || record.provenance.rationale !== provenance.rationale ||
            !isDeepStrictEqual(record.snapshot.inputs, inputs)) {
          throw new KnowledgeWriteError(409, "This saved comparison ID already belongs to a different record.");
        }
        return record;
      }
      const existing = await find(client, id);
      if (existing) return acceptRetry(existing);

      const snapshot = await replay(client, inputs);
      if (!isDeepStrictEqual(JSON.parse(JSON.stringify(snapshot.inputs)), inputs)) {
        throw new KnowledgeWriteError(422, "Use the exact recorded comparison inputs.");
      }
      // A concurrent save of the same ID can conflict on either archive key.
      // Validate the winning record against the original request before accepting the retry.
      const { rows: [record] } = await client.query<SavedComparison<Comparison>>(
        `insert into ${table} (id, title, snapshot, author, contributor_id, source, rationale)
         values ($1, $2, $3, $4, $5, $6, $7) on conflict do nothing returning ${fields}`,
        [id, title, JSON.stringify(snapshot), provenance.author, principal.id, provenance.source, provenance.rationale],
      );
      return record ?? acceptRetry(await get(client, id));
    },
    async replay(client: Reader, id: string) {
      const { snapshot } = await get(client, id);
      const result = await replay(client, object(snapshot.inputs));
      return { result, matches: isDeepStrictEqual(JSON.parse(JSON.stringify(result)), snapshot) };
    },
  };
}
