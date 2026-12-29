import "server-only";

import { connection } from "next/server";
import { knowledgeReader } from "./graph";

// These provenance labels identify domains created by the local verification workflows.
const verificationSources = [
  "Scientific release integration test", "Write API integration test", "Workspace browser verification",
  "Fraction mastery browser regression", "Simulated fraction-mastery intervention fixture",
  "NYC continuation forecast verification fixture",
];

export type CatalogDomain = {
  slug: string;
  name: string;
  frameworks: { slug: string; name: string; revision: number }[];
};

export async function readKnowledgeCatalog(domain: string | null = null): Promise<CatalogDomain[] | null> {
  await connection();
  const databaseUrl = process.env.KNOWLEDGE_DATABASE_URL;
  if (!databaseUrl) return null;

  try {
    const { rows } = await knowledgeReader(databaseUrl).query<CatalogDomain>(`
      select domain.slug, domain.name, coalesce((
        select jsonb_agg(jsonb_build_object('slug', framework.slug, 'name', latest.name, 'revision', latest.revision)
                         order by latest.name, framework.slug)
        from scientific_knowledge.frameworks as framework
        cross join lateral (
          select name, revision from scientific_knowledge.framework_revisions
          where (domain_id, framework_id) = (domain.id, framework.id) and sealed_at is not null
          order by revision desc limit 1
        ) as latest
        where framework.domain_id = domain.id
      ), '[]'::jsonb) as frameworks
      from scientific_knowledge.domains as domain
      where ($1::text is null or domain.slug = $1)
        and ($1::text is not null or coalesce(domain.source, '') <> all($2::text[]))
      order by domain.name, domain.slug
    `, [domain, verificationSources]);
    return rows;
  } catch (error) {
    console.error("Knowledge catalog read failed.", error instanceof Error && "code" in error ? error.code : undefined);
    return null;
  }
}
