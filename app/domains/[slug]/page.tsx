import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { readKnowledgeCatalog } from "@/src/knowledge/catalog";
import { getHousingOverview } from "@/src/knowledge/housing-overview";
import { housingToyFixtures } from "@/src/knowledge/inference-types";
import { housingDomain, massachusettsAduCasePath } from "../../knowledge/locations";
import { FrameworkLinks, housingDescription, SiteHeader } from "../../site-navigation";
import styles from "../../site.module.css";
import { HousingOverview } from "./housing-overview";

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  return slug === housingDomain ? {
    title: "Housing affordability · Cognition Architecture",
    description: "Compare housing affordability frameworks, published claims, stored evidence, and the latest inference run.",
  } : {
    title: "Domain Overview · Cognition Architecture",
    description: "Browse the available frameworks and open a framework in the Knowledge Workspace.",
  };
}

export default async function DomainPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const catalog = await readKnowledgeCatalog(slug);
  const domain = catalog?.[0];
  if (catalog && !domain) notFound();
  const housingComparisonSlugs = [housingToyFixtures.supply.framework, housingToyFixtures.demand.framework];
  const hasHousingFrameworks = domain?.slug === housingDomain &&
    housingComparisonSlugs.every((slug) => domain.frameworks.some((framework) => framework.slug === slug));
  const overview = hasHousingFrameworks ? await getHousingOverview() : null;
  const showHousingComparison = Boolean(overview?.supply && overview.demand);
  const otherFrameworks = domain?.frameworks.filter(({ slug }) =>
    !showHousingComparison || !housingComparisonSlugs.some((fixture) => fixture === slug)) ?? [];

  return <div className={styles.site}>
    <SiteHeader workspaceDomain={domain?.frameworks.length ? domain.slug : undefined} />
    <main className={`${styles.container} ${styles.domainPage}`}>
      <Link href="/#domains" className={styles.back}><span aria-hidden="true">←</span> All domains</Link>
      {domain ? <>
        <div className={styles.domainIntro}>
          <h1>{domain.name}</h1>
          {domain.slug === housingDomain && <>
            <p>{housingDescription}</p>
            <Link href={massachusettsAduCasePath} className={styles.domainAction}>Massachusetts ADU policy case <span aria-hidden="true">→</span></Link>
          </>}
        </div>
        {showHousingComparison && <HousingOverview overview={overview} />}
        {(!showHousingComparison || otherFrameworks.length > 0) && <section aria-labelledby="framework-heading">
          <h2 id="framework-heading" className={styles.frameworkHeading}>{showHousingComparison ? "Other frameworks" : "Frameworks"}</h2>
          <FrameworkLinks domain={{ ...domain, frameworks: otherFrameworks }} />
        </section>}
      </> : <p className={styles.empty}>The domain directory is temporarily unavailable.</p>}
    </main>
  </div>;
}
