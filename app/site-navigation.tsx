import Link from "next/link";
import type { CatalogDomain } from "@/src/knowledge/catalog";
import { domainWorkspacePath, frameworkPath, housingDomain, policyLabPath } from "./knowledge/locations";
import styles from "./site.module.css";

export const housingDescription = "Explore how housing supply, demand, and financing shape what households can afford.";

const housingFrameworkDescriptions: Record<string, string> = {
  "supply-constraints": "Examines how limits on new housing contribute to higher costs.",
  "demand-and-financing": "Examines how borrowing costs and access to credit shape affordability.",
};

export function SiteHeader({ policyLab, research = false, workflows = false, workspaceDomain }: {
  policyLab?: "page" | "location"; research?: boolean; workflows?: boolean; workspaceDomain?: string;
}) {
  return <header className={styles.header}>
    <div className={`${styles.container} ${styles.headerInner}`}>
      <Link href="/" className={styles.brand}>
        <span className={styles.mark} aria-hidden="true"><i /><i /><i /></span>
        Cognition Architecture
      </Link>
      <nav aria-label="Main navigation" className={styles.navigation}>
        <Link href="/#domains">Domains</Link>
        <Link href={policyLabPath} aria-current={policyLab}>Policy Lab</Link>
        <Link href="/research" aria-current={research ? "page" : undefined}>Research</Link>
        <Link href="/workflows" aria-current={workflows ? "page" : undefined}>Workflows</Link>
        {workspaceDomain && <Link className={styles.workspaceLink} href={domainWorkspacePath(workspaceDomain)}>
          Workspace <span aria-hidden="true">↗</span>
        </Link>}
      </nav>
    </div>
  </header>;
}

export function FrameworkLinks({ domain }: { domain: CatalogDomain }) {
  if (!domain.frameworks.length) return <p className={styles.empty}>No frameworks are available in this domain yet.</p>;
  return <ul className={styles.frameworks}>
    {domain.frameworks.map((framework) => {
      const description = domain.slug === housingDomain ? housingFrameworkDescriptions[framework.slug] : undefined;
      return <li key={framework.slug}>
        <Link className={styles.frameworkLink} href={frameworkPath(domain.slug, framework.slug)}>
          <div>
            <strong>{framework.name}</strong>
            {description && <p>{description}</p>}
            <small>Revision {framework.revision}</small>
          </div>
          <span aria-hidden="true" className={styles.frameworkArrow}>↗</span>
        </Link>
      </li>;
    })}
  </ul>;
}
