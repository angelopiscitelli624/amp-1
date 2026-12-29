"use client";

import { useState } from "react";
import type { Graph } from "@/src/knowledge/graph-types";
import type { ReleaseDecision } from "@/src/knowledge/release-activation";
import { ReleasePanel, type SuccessorAuthoring } from "../release-panel";

export function SuccessorEditor({ graph, successor, decision }: {
  graph: Graph; successor: SuccessorAuthoring; decision?: ReleaseDecision;
}) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  return <ReleasePanel graph={graph} successor={successor} decision={decision} busy={busy}
    editorToken={token} onTokenChange={setToken} onBusyChange={setBusy} />;
}
