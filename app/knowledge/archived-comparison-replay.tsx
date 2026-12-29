"use client";

import { useState } from "react";
import { replayArchivedSnapshot, replaySavedHeldOutComparisonRun } from "./graph-model";

export function ArchivedComparisonReplay(props: { inputs: object } | { holdoutId: string }) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [failed, setFailed] = useState(false);

  async function replay() {
    setBusy(true);
    setNotice("");
    try {
      const { matches } = await ("holdoutId" in props
        ? replaySavedHeldOutComparisonRun(props.holdoutId)
        : replayArchivedSnapshot(props.inputs));
      setFailed(!matches);
      setNotice(matches ? "Replay matches the archived result." : "Replay differs from the archived result.");
    } catch (error) {
      setFailed(true);
      setNotice(error instanceof Error ? error.message : "The archived result could not be replayed.");
    } finally {
      setBusy(false);
    }
  }

  return <div>
    <button type="button" disabled={busy} onClick={() => void replay()}>{busy ? "Replaying…" : "Replay archived result"}</button>
    {notice && <p role={failed ? "alert" : "status"}>{notice}</p>}
  </div>;
}
