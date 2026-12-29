import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import { readKnowledgeCatalog } from "@/src/knowledge/catalog";
import { domainPath, housingDomain } from "./knowledge/locations";
import { FrameworkLinks, housingDescription, SiteHeader } from "./site-navigation";
import styles from "./site.module.css";

export default async function Home({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const legacy = new URLSearchParams();
  for (const key of ["domain", "framework", "revision"]) {
    if (typeof query[key] === "string") legacy.set(key, query[key]);
  }
  if (legacy.size) redirect(`/knowledge?${legacy}`);

  const domains = await readKnowledgeCatalog();
  return <div className={styles.site}>
    <SiteHeader />
    <main className={styles.container}>
      <section className={styles.hero} aria-labelledby="home-heading">
        <div className={styles.heroContent}>
          <h1 id="home-heading">Make reasoning<br className={styles.heroBreak} /> traceable.</h1>
          <p>Cognition Architecture lets you explore scientific claims, compare competing explanations, and see how new evidence changes their support.</p>
          <a className={styles.heroAction} href="#domains">Explore domains <span aria-hidden="true">↓</span></a>
        </div>
        <div className={styles.heroImage}>
          <Image src="/housing-at-dusk.webp" alt="Row houses and apartment buildings with lit windows at dusk"
            fill sizes="(max-width: 760px) 100vw, (max-width: 1300px) 46vw, 588px" fetchPriority="high" />
        </div>
      </section>
      <section className={styles.directory} id="domains" aria-labelledby="domains-heading">
        <div className={styles.sectionHeading}>
          <h2 id="domains-heading">Explore a domain</h2>
          <p>Choose a topic, then open a framework to inspect its claims, definitions, and evidence.</p>
        </div>
        {domains === null && <p className={styles.empty}>The domain directory is temporarily unavailable.</p>}
        {domains?.length === 0 && <p className={styles.empty}>No domains are available yet.</p>}
        {domains?.map((domain) => <article className={styles.domainCard} key={domain.slug}>
          <div className={styles.domainHeader}>
            <div>
              <h3><Link href={domainPath(domain.slug)}>{domain.name}</Link></h3>
              {domain.slug === housingDomain && <p>{housingDescription}</p>}
            </div>
            <Link className={styles.domainAction} href={domainPath(domain.slug)} aria-label={`View ${domain.name} domain`}>
              View domain <span aria-hidden="true">→</span>
            </Link>
          </div>
          <FrameworkLinks domain={domain} />
        </article>)}
      </section>
      <section className={styles.workflowOverview} aria-labelledby="workflows-heading">
        <div className={styles.sectionHeading}>
          <h2 id="workflows-heading">Research workflows</h2>
          <p>Follow a question from competing explanations through evidence and predictions. See what changes when you add evidence, and revisit the exact model and observations behind a saved result.</p>
        </div>
        <Link href="/workflows" className={styles.domainAction}>
          Explore supported workflows <span aria-hidden="true">→</span>
        </Link>
      </section>
    </main>
  </div>;
}
