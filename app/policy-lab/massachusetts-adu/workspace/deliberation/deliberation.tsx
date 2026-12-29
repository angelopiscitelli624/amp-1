"use client";

import { useRef, useState, type FormEvent } from "react";
import { aduCitationKey, aduCitationLimit, type AduCitation, type AduComment, type AduDiscussion } from "@/src/knowledge/adu-deliberation-types";
import { massachusettsAduResearchSlug, massachusettsAduWorkspacePath, researchQuestionPath } from "../../../../knowledge/locations";
import { evidenceRecordPath } from "../../../../research/evidence-links";
import styles from "./deliberation.module.css";

const endpoint = "/api/knowledge/adu-deliberation";
const groups = { finding: "Published findings", evidence: "Evidence records", scenario: "Scenario versions" } as const;
const date = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "America/New_York" });

function citationLink(citation: AduCitation) {
  switch (citation.type) {
    case "finding": return researchQuestionPath(massachusettsAduResearchSlug, `finding-${citation.id}`);
    case "evidence": return evidenceRecordPath(citation.record);
    case "scenario": return `/api/knowledge/structural-scenarios/${citation.id}?version=${citation.version}`;
  }
}

function CitationList({ citations, remove }: { citations: AduCitation[]; remove?: (key: string) => void }) {
  return <ul className={styles.citations} aria-label={remove ? "Selected citations" : "Citations"}>
    {citations.map((citation) => {
      const key = aduCitationKey(citation);
      return <li key={key}><a href={citationLink(citation)}>{citation.label}</a>
        {remove && <button type="button" aria-label={`Remove citation ${citation.label}`} onClick={() => remove(key)}>Remove</button>}
      </li>;
    })}
  </ul>;
}

function Comment({ comment, parentVisible, reply }: { comment: AduComment; parentVisible: boolean; reply?: () => void }) {
  const scenarios = comment.citations.filter((citation) => citation.type === "scenario");
  const [reference, alternative] = scenarios;
  const pair = scenarios.length === 2 && reference.releaseId === alternative.releaseId && new URLSearchParams({
    reference: `${reference.id}:${reference.version}`, alternative: `${alternative.id}:${alternative.version}`,
  });
  return <article className={styles.comment} id={`comment-${comment.id}`} aria-label={`Comment by ${comment.displayName}`}>
    <header><strong>{comment.displayName}</strong> <time dateTime={comment.postedAt}>{date.format(new Date(comment.postedAt))} ET</time></header>
    {comment.parent && <p className={styles.replyNote}>Reply to {parentVisible
      ? <a href={`#comment-${comment.parent.id}`}>{comment.parent.displayName}</a>
      : comment.parent.displayName}</p>}
    <p className={styles.body}>{comment.body}</p>
    <CitationList citations={comment.citations} />
    <div className={styles.commentActions}>
      {pair && <a href={`${massachusettsAduWorkspacePath}?${pair}#archive`}>Compare cited versions</a>}
      {reply && <button type="button" onClick={reply}>Reply</button>}
    </div>
  </article>;
}

export function Deliberation({ discussion, catalog, postingEnabled, selectedScenarioKeys }: {
  discussion: AduDiscussion;
  catalog: AduCitation[];
  postingEnabled: boolean;
  selectedScenarioKeys: string[];
}) {
  const [comments, setComments] = useState(discussion.comments);
  const [cursor, setCursor] = useState(discussion.nextCursor);
  const [credential, setCredential] = useState("");
  const [body, setBody] = useState("");
  const [replyTo, setReplyTo] = useState<AduComment | null>(null);
  const [choice, setChoice] = useState("");
  const [keys, setKeys] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [feedError, setFeedError] = useState("");
  const [status, setStatus] = useState("");
  const submissionId = useRef<string | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const lookup = new Map(catalog.map((citation) => [aduCitationKey(citation), citation]));
  const citations = keys.flatMap((key) => lookup.get(key) ?? []);
  const activePair = selectedScenarioKeys.filter((key) => lookup.has(key));
  const visible = new Set(comments.map(({ id }) => id));

  function selectCitations(next: string[]) {
    const merged = [...keys.filter((key) => !next.includes(key)), ...next];
    if (merged.length > aduCitationLimit) {
      setError(`Choose up to ${aduCitationLimit} citations per comment.`);
      return;
    }
    submissionId.current = null;
    setError("");
    setKeys(merged);
    setChoice("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setError("");
    setStatus("");
    if (!credential.trim() || !body.trim() || !citations.length) {
      setError("Enter a contributor token, a comment, and at least one citation.");
      return;
    }
    setSubmitting(true);
    try {
      submissionId.current ??= crypto.randomUUID();
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${credential.trim()}` },
        body: JSON.stringify({ id: submissionId.current, body, citations: keys, parentId: replyTo?.id ?? null }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      const comment = result as AduComment;
      setComments((current) => [comment, ...current.filter(({ id }) => id !== comment.id)]);
      setBody("");
      setCredential("");
      setKeys([]);
      setChoice("");
      setReplyTo(null);
      submissionId.current = null;
      setStatus("Your comment was published.");
    } catch (failure) {
      setError(failure instanceof Error && failure.message ? failure.message : "Your comment could not be published.");
    } finally {
      setSubmitting(false);
    }
  }

  async function loadEarlier() {
    if (!cursor || loading) return;
    setLoading(true);
    setFeedError("");
    try {
      const response = await fetch(`${endpoint}?${new URLSearchParams({ before: cursor })}`);
      if (!response.ok) throw new Error();
      const next: AduDiscussion = await response.json();
      setComments((current) => {
        const known = new Set(current.map(({ id }) => id));
        return [...current, ...next.comments.filter(({ id }) => !known.has(id))];
      });
      setCursor(next.nextCursor);
    } catch {
      setFeedError("Earlier comments are temporarily unavailable.");
    } finally {
      setLoading(false);
    }
  }

  function reply(comment: AduComment | null) {
    submissionId.current = null;
    setReplyTo(comment);
    if (comment) textarea.current?.focus();
  }

  return <div className={styles.discussion}>
    {postingEnabled ? <form onSubmit={submit} aria-label="Post a public comment">
      <fieldset disabled={submitting}>
        <legend>{replyTo ? `Reply to ${replyTo.displayName}` : "Add a public comment"}</legend>
        {replyTo && <button type="button" onClick={() => reply(null)}>Cancel reply</button>}
        <label htmlFor="adu-contributor-token">Contributor token</label>
        <input id="adu-contributor-token" type="password" value={credential} onChange={(event) => {
          submissionId.current = null;
          setCredential(event.target.value);
        }} maxLength={512} required autoComplete="off" />
        <p className={styles.replyNote}>Your comment will show the display name assigned to your credential.</p>
        <label htmlFor="adu-comment">Comment</label>
        <textarea id="adu-comment" ref={textarea} rows={4} value={body}
          onChange={(event) => { submissionId.current = null; setBody(event.target.value); }} maxLength={4000} required />
        <label htmlFor="adu-citation">Find a citation</label>
        <div className={styles.picker}>
          <select id="adu-citation" value={choice} onChange={(event) => setChoice(event.target.value)}>
            <option value="">Choose a finding, evidence record, or scenario version</option>
            {(Object.entries(groups) as [AduCitation["type"], string][]).map(([type, label]) => {
              const options = catalog.filter((citation) => citation.type === type);
              return options.length > 0 && <optgroup key={type} label={label}>{options.map((citation) => {
                const key = aduCitationKey(citation);
                return <option key={key} value={key} disabled={keys.includes(key)}>{citation.label}</option>;
              })}</optgroup>;
            })}
          </select>
          <button type="button" disabled={!choice} onClick={() => selectCitations([choice])}>Add citation</button>
          {activePair.length === 2 && <button type="button" disabled={activePair.every((key) => keys.includes(key))}
            onClick={() => selectCitations(activePair)}>Cite selected comparison</button>}
        </div>
        {citations.length ? <CitationList citations={citations} remove={(key) => {
          submissionId.current = null;
          setKeys(keys.filter((item) => item !== key));
        }} /> : <p className={styles.replyNote}>Add at least one citation before posting.</p>}
        <button className={styles.publish} type="submit">{submitting ? "Publishing…" : "Publish comment"}</button>
      </fieldset>
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {status && <p role="status">{status}</p>}
    </form> : <p>Public posting is currently unavailable.</p>}
    <div aria-label="Public comments" className={styles.feed}>
      {comments.length ? comments.map((comment) => <Comment key={comment.id} comment={comment}
        parentVisible={Boolean(comment.parent && visible.has(comment.parent.id))}
        reply={postingEnabled && !submitting ? () => reply(comment) : undefined} />) : <p>No comments yet.</p>}
      {cursor && <button type="button" disabled={loading} onClick={loadEarlier}>{loading ? "Loading…" : "Load earlier comments"}</button>}
      {feedError && <p role="alert" className={styles.error}>{feedError}</p>}
    </div>
  </div>;
}
