import type { Metadata } from "next";
import Link from "next/link";
import { massachusettsAduCasePath, nycCongestionPricingPath } from "../knowledge/locations";
import { SiteHeader } from "../site-navigation";
import site from "../site.module.css";
import styles from "./workflows.module.css";

export const metadata: Metadata = {
  title: "Research workflows · Cognition Architecture",
  description: "See how Cognition Architecture connects research questions, evidence, model predictions, and policy evaluations.",
};

export default function WorkflowsPage() {
  return <div className={site.site}>
    <SiteHeader workflows />
    <main className={`${site.container} ${styles.page}`}>
      <header className={styles.intro}>
        <h1>Research workflows</h1>
        <p>Start with a question. Record the explanations worth testing, see how evidence changes what a model predicts, and keep a record others can check.</p>
      </header>

      <section className={styles.workflow}>
        <h2>Frame a question</h2>
        <div className={styles.content}>
          <p>Record who or what the question is about, then organize competing explanations into frameworks. Inspect how each framework defines its terms and connects its claims. Register a study to document what it will measure, how it will analyze the evidence, and where its conclusions may be limited.</p>
          <Link href="/research" className={site.domainAction}>Browse research questions <span aria-hidden="true">→</span></Link>
        </div>
      </section>

      <section className={styles.workflow}>
        <h2>Connect observations to a model</h2>
        <div className={styles.content}>
          <p>Trace a measurement back to its source and see how a published model uses it. Supported models can work with these kinds of observations, depending on how the model is built.</p>
          <dl className={styles.measurements}>
            <div><dt>Yes or no</dt><dd>Whether a learner answered correctly.</dd></div>
            <div><dt>Measured values</dt><dd>Travel time in minutes or rent in dollars.</dd></div>
            <div><dt>Ordered ratings</dt><dd>Survey responses from very dissatisfied to very satisfied.</dd></div>
            <div><dt>Counts</dt><dd>The number of permits or library checkouts in a month.</dd></div>
          </dl>
          <p>Some models can be connected. A count forecast, for instance, can use an estimate from another model and carry its uncertainty forward. The connection has to specify how the quantities and the groups or time periods they describe line up.</p>
        </div>
      </section>

      <section className={styles.workflow}>
        <h2>Update an estimate</h2>
        <div className={styles.content}>
          <p>See how a model’s estimate and uncertainty change when you add observations. Inspect the assumptions it started with, then use supported checks to see how the result changes if you leave out an observation or change a starting assumption. In supported cases, you can compare which observation might reduce uncertainty the most.</p>
          <Link href="/#domains" className={site.domainAction}>Choose a domain <span aria-hidden="true">→</span></Link>
        </div>
      </section>

      <section className={styles.workflow}>
        <h2>Compare predictions</h2>
        <div className={styles.content}>
          <p>Compare supported models against the same observations held back from fitting. See how well each model predicted those outcomes and how much uncertainty it allowed for. For example, you could check which model better predicted monthly counts in places it hadn’t seen during fitting.</p>
        </div>
      </section>

      <section className={styles.workflow}>
        <h2>Explore and evaluate an intervention</h2>
        <div className={styles.content}>
          <p>Ask what a model predicts under a proposed change, or record a forecast and compare it with what happens after implementation. To estimate what the change itself caused, an evaluation needs a study design that can distinguish its effects from other changes happening at the same time.</p>
          <div className={styles.caseLinks}>
            <Link href={massachusettsAduCasePath} className={site.domainAction}>Massachusetts housing permits <span aria-hidden="true">→</span></Link>
            <Link href={nycCongestionPricingPath} className={site.domainAction}>NYC congestion pricing <span aria-hidden="true">→</span></Link>
          </div>
        </div>
      </section>

      <section className={styles.workflow}>
        <h2>Reproduce a result and revise the model</h2>
        <div className={styles.content}>
          <p>A published release keeps a fixed record of the model and its assumptions. Replay supported runs with the recorded model version, method, and observations. If the research points to a change, publish a successor so readers can still inspect and compare the earlier release.</p>
        </div>
      </section>
    </main>
  </div>;
}
