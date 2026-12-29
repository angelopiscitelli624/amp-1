"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { implementationEntries, ImplementationReportFields } from "./implementation-report-fields";
import styles from "./policy-lab.module.css";

type Defaults = {
  firstReleaseId?: string; secondReleaseId?: string; anchorEvidenceIds: string;
  changes: { entityId: string; change: number }[]; assumptions: string; sourceUrl: string;
};
type Selected = { slug: string; year: number; reviewed: boolean; hasReports: boolean; amended: boolean; correctable: string[] };

export function ProspectiveForecastEditor({ currentYear, defaults, record }: {
  currentYear: number; defaults?: Defaults; record?: Selected | null;
}) {
  const router = useRouter();
  const [token, setToken] = useState("");
  const [amend, setAmend] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [implementationVersion, setImplementationVersion] = useState(0);

  async function submit(event: FormEvent<HTMLFormElement>, action: "register" | "implementation" | "review") {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const value = (name: string) => String(data.get(name) ?? "").trim();
    const provenance = { source: value("source"), rationale: value("rationale") };
    if (!token.trim()) {
      setMessage("Enter the editor token before saving.");
      return;
    }

    const slug = value("slug");
    const body = action === "register" ? {
      slug, outcomeYear: Number(value("outcomeYear")),
      firstReleaseId: value("firstReleaseId"), secondReleaseId: value("secondReleaseId"),
      anchorEvidenceIds: value("anchorEvidenceIds").split(/[\s,]+/u).filter(Boolean),
      ...(amend && record && { supersedesSlug: record.slug }),
      scenario: {
        sourceUrl: value("sourceUrl"), assumptions: value("assumptions"),
        changes: data.getAll("entityId").map((entityId, index) => ({
          entityId: String(entityId).trim(), change: Number(data.getAll("change")[index]),
        })).filter(({ entityId }) => entityId),
      },
    } : action === "implementation" ? {
      forecastSlug: record?.slug, slug, sourceUrl: value("sourceUrl"),
      periodStart: value("periodStart"), periodEnd: value("periodEnd"),
      kind: value("kind"), implementation: value("implementation"),
      ...(value("supersedesSlug") && { supersedesSlug: value("supersedesSlug") }),
      ...implementationEntries(data),
    } : { forecastSlug: record?.slug, outcomeEvidenceId: value("outcomeEvidenceId"), limitations: value("limitations") };

    setPending(true);
    setMessage("");
    try {
      const response = await fetch("/api/knowledge/adu-forecasts", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token.trim()}` },
        body: JSON.stringify({ ...body, ...provenance, action }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "The record could not be saved.");
      if (action === "register") {
        router.push(`?forecast=${encodeURIComponent(result.slug)}#prospective-forecasts`);
      } else {
        setMessage(action === "review" ? "Outcome review published." : "Implementation report saved.");
        form.reset();
        if (action === "implementation") setImplementationVersion((version) => version + 1);
        router.refresh();
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The record could not be saved.");
    } finally {
      setPending(false);
    }
  }

  return <details className={styles.details}>
    <summary>Forecast and review editor</summary>
    <div className={styles.prospectiveEditor}>
      <label>Editor token<input type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} /></label>
      <p role="status">{message}</p>
      <form onSubmit={(event) => submit(event, "register")}>
        <fieldset disabled={pending}>
          <legend>Register forecasts</legend>
          {record && !record.amended && !record.reviewed && record.year >= currentYear && <label className={styles.amendForecast}>
            <input type="checkbox" checked={amend} onChange={(event) => setAmend(event.target.checked)} />
            Amend {record.slug}
          </label>}
          <div className={styles.prospectiveGrid}>
            <label>Registration slug<input name="slug" pattern="[a-z0-9]+(-[a-z0-9]+)*" required /></label>
            <label>ACS outcome year<input key={String(amend)} name="outcomeYear" type="number" min={currentYear}
              max="9999" defaultValue={amend && record ? record.year : currentYear} readOnly={amend} required /></label>
            <label>First forecast release ID<input name="firstReleaseId" defaultValue={defaults?.firstReleaseId} required /></label>
            <label>Second forecast release ID<input name="secondReleaseId" defaultValue={defaults?.secondReleaseId} required /></label>
          </div>
          <label>Pinned anchor evidence IDs<textarea name="anchorEvidenceIds" defaultValue={defaults?.anchorEvidenceIds} required /></label>
          {(defaults?.changes ?? [{ entityId: "", change: 0 }, { entityId: "", change: 0 }]).map((change, index) =>
            <div className={styles.prospectiveGrid} key={index}>
              <label>Scenario target {index + 1} entity ID<input name="entityId" defaultValue={change.entityId} required={index === 0} /></label>
              <label>Scenario target {index + 1} change<input name="change" type="number" step="any" defaultValue={change.change} required /></label>
            </div>)}
          <label>Scenario assumptions<textarea name="assumptions" defaultValue={defaults?.assumptions} required /></label>
          <label>Scenario source URL<input name="sourceUrl" type="url" defaultValue={defaults?.sourceUrl} required /></label>
          <ProvenanceFields />
          <button type="submit">{amend ? "Register amendment" : "Register forecasts"}</button>
        </fieldset>
      </form>
      {record && <>
        <form key={implementationVersion} onSubmit={(event) => submit(event, "implementation")}>
          <fieldset disabled={pending}>
            <legend>Record implementation</legend>
            <label>Report slug<input name="slug" pattern="[a-z0-9]+(-[a-z0-9]+)*" required /></label>
            <label>Report kind<select name="kind">
              <option value="implementation">Implementation</option>
              <option value="historical-context">Historical context</option>
            </select></label>
            {record.correctable.length > 0 && <label>Corrects prior report<select name="supersedesSlug">
              <option value="">New report</option>
              {record.correctable.map((slug) => <option key={slug} value={slug}>{slug}</option>)}
            </select></label>}
            <div className={styles.prospectiveGrid}>
              <label>Reporting period start<input name="periodStart" type="date" required /></label>
              <label>Reporting period end<input name="periodEnd" type="date" required /></label>
            </div>
            <label>Report source URL<input name="sourceUrl" type="url" required /></label>
            <label>Actual implementation<textarea name="implementation" required /></label>
            <ImplementationReportFields />
            <ProvenanceFields />
            <button type="submit">Save implementation report</button>
          </fieldset>
        </form>
        {!record.reviewed && <form onSubmit={(event) => submit(event, "review")}>
          <fieldset disabled={pending || !record.hasReports}>
            <legend>Publish outcome review</legend>
            <label>Outcome evidence ID<input name="outcomeEvidenceId" required /></label>
            <label>Evaluation limitations<textarea name="limitations" required /></label>
            <ProvenanceFields />
            <button type="submit">Publish outcome review</button>
          </fieldset>
          {!record.hasReports && <p>Record implementation before publishing the review.</p>}
        </form>}
      </>}
    </div>
  </details>;
}

function ProvenanceFields() {
  return <div className={styles.prospectiveGrid}>
    <label>Record source<input name="source" required /></label>
    <label>Rationale<input name="rationale" required /></label>
  </div>;
}
