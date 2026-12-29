import type { ReactNode } from "react";
import Link from "next/link";
import { policyLifecycleStages, type PolicyReport } from "@/src/knowledge/policy-lifecycle-report";
import { SiteHeader } from "../site-navigation";
import site from "../site.module.css";
import styles from "./lifecycle-report.module.css";

const counts = new Intl.NumberFormat("en-US");
const statusLabels = { unavailable: "Unavailable", pending: "Pending" } as const;

export function LifecycleReport({ title, description, report, navigation, breadcrumb, children }: {
  title: string;
  description: string;
  report: PolicyReport;
  navigation: ReactNode;
  breadcrumb?: { href: string; label: string };
  children?: ReactNode;
}) {
  return <div className={site.site}>
    <SiteHeader policyLab="location" />
    <main className={`${site.container} ${styles.page}`}>
      {breadcrumb && <nav className={styles.breadcrumb} aria-label="Breadcrumb">
        <Link href={breadcrumb.href}>{breadcrumb.label}</Link>
        <span aria-hidden="true"> / </span>
        <span aria-current="page">Published records</span>
      </nav>}
      <header className={styles.header}>
        <h1>{title}</h1>
        <p>{description}</p>
        <nav aria-label="Related case pages">{navigation}</nav>
      </header>
      <div className={styles.grid}>
        {(Object.keys(policyLifecycleStages) as (keyof typeof policyLifecycleStages)[]).map((key) => {
          const { status, description, references, dailySeries } = report.stages[key];
          return <section key={key} className={styles.section} aria-labelledby={`lifecycle-${key}`}>
            <h2 id={`lifecycle-${key}`}>{policyLifecycleStages[key]}</h2>
            {status !== "recorded" && <strong className={styles.status}>{statusLabels[status]}</strong>}
            <p>{description}</p>
            {references && references.length > 0 && <ul className={styles.records}>
              {references.map(({ label, href, detail, identifier }) => <li key={`${href}:${label}`}>
                {href.startsWith("/") && !href.startsWith("/api/") && !href.startsWith("/evidence/")
                  ? <Link href={href}>{label}</Link> : <a href={href}>{label}</a>}
                {detail && <span>{detail}</span>}
                {identifier && <code>{identifier}</code>}
              </li>)}
            </ul>}
            {dailySeries && <details className={styles.series}>
              <summary>View daily counts</summary>
              <div className={styles.tableWrap} role="region" aria-label="Daily observed counts" tabIndex={0}>
                <table>
                  <thead><tr><th scope="col">Local date</th>
                    {dailySeries.columns.map((column) => <th key={column} scope="col">{column}</th>)}
                  </tr></thead>
                  <tbody>{dailySeries.rows.map(({ date, values }) => <tr key={date}>
                    <th scope="row"><time dateTime={date}>{date}</time></th>
                    {values.map((value, index) => <td key={dailySeries.columns[index]}>{counts.format(value)}</td>)}
                  </tr>)}</tbody>
                </table>
              </div>
            </details>}
          </section>;
        })}
      </div>
      {children}
    </main>
  </div>;
}
