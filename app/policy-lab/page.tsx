import type { Metadata } from "next";
import Link from "next/link";
import { massachusettsAduCasePath, nycCongestionPricingPath } from "../knowledge/locations";
import { SiteHeader } from "../site-navigation";
import styles from "../site.module.css";

export const metadata: Metadata = {
  title: "Policy Lab · Cognition Architecture",
  description: "Explore policy cases, compare forecasts with observed outcomes, and see how researchers assess the effects of a policy.",
};

export default function PolicyLabPage() {
  return <div className={styles.site}>
    <SiteHeader policyLab="page" />
    <main className={`${styles.container} ${styles.domainPage}`}>
      <header className={styles.domainIntro}>
        <h1>Policy Lab</h1>
        <p>Follow a policy from what researchers expected before rollout to what they could measure afterward.</p>
      </header>

      <section aria-labelledby="policy-cases-heading">
        <h2 id="policy-cases-heading" className={styles.frameworkHeading}>Policy cases</h2>
        <ul className={styles.frameworks}>
          <li><Link href={massachusettsAduCasePath} className={styles.frameworkLink}>
            <div>
              <strong>Massachusetts accessory dwelling unit reform</strong>
              <p>Explore the rollout of new permitting rules for small homes on existing residential lots, alongside forecasts and observed rent burden.</p>
            </div>
            <span className={styles.frameworkArrow} aria-hidden="true">→</span>
          </Link></li>
          <li><Link href={nycCongestionPricingPath} className={styles.frameworkLink}>
            <div>
              <strong>New York City congestion pricing</strong>
              <p>Trace the launch of Manhattan’s congestion toll through published records of authorization, forecasts, implementation, and observed traffic.</p>
            </div>
            <span className={styles.frameworkArrow} aria-hidden="true">→</span>
          </Link></li>
        </ul>
      </section>

      <section aria-labelledby="policy-evaluations-heading">
        <h2 id="policy-evaluations-heading" className={styles.frameworkHeading}>Evaluations</h2>
        <ul className={styles.frameworks}>
          <li><Link href="/policy-lab/evaluations" className={styles.frameworkLink}>
            <div><strong>Outcome evaluations</strong><p>Compare recorded forecasts with what was observed after rollout.</p></div>
            <span className={styles.frameworkArrow} aria-hidden="true">→</span>
          </Link></li>
          <li><Link href="/policy-lab/causal-evaluations" className={styles.frameworkLink}>
            <div><strong>Causal evaluations</strong><p>Inspect the study designs and evidence used to estimate what a policy changed.</p></div>
            <span className={styles.frameworkArrow} aria-hidden="true">→</span>
          </Link></li>
        </ul>
      </section>
    </main>
  </div>;
}
