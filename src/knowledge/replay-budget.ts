import "server-only";

import { KnowledgeWriteError } from "./write-input";

let active = 0;

function limit(name: string, fallback: number, maximum = Number.MAX_SAFE_INTEGER) {
  const configured = process.env[name];
  if (configured === undefined) return fallback;
  const value = Number(configured);
  if (!/^\d+$/.test(configured) || !Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new KnowledgeWriteError(503, `Invalid execution replay setting ${name}.`, "replay-configuration");
  }
  return value;
}

export async function admitReplay(operation: string, action: () => Promise<Response>) {
  const started = performance.now();
  let concurrency: number | undefined;
  let admitted = false;
  let status = 500;
  try {
    concurrency = limit("KNOWLEDGE_REPLAY_CONCURRENCY", 2);
    if (active >= concurrency) {
      status = 503;
      return Response.json({ error: "Execution replay is at capacity. Retry shortly.", code: "replay-capacity" }, {
        status, headers: { "Cache-Control": "no-store", "Retry-After": "1" },
      });
    }
    active += 1;
    admitted = true;
    const response = await action();
    status = response.status;
    return response;
  } catch (error) {
    if (!(error instanceof KnowledgeWriteError)) throw error;
    status = error.status;
    return Response.json({ error: error.message, code: error.code }, { status, headers: { "Cache-Control": "no-store" } });
  } finally {
    const inFlight = active;
    if (admitted) active -= 1;
    console.info(JSON.stringify({
      event: "execution-replay", operation, admitted, status, active: inFlight, concurrency,
      durationMs: Math.round(performance.now() - started),
    }));
  }
}

export async function readReplayBody(request: Request): Promise<unknown> {
  const maxBytes = limit("KNOWLEDGE_REPLAY_MAX_BODY_BYTES", 65_536);
  const oversized = () => new KnowledgeWriteError(413, `Execution replay accepts up to ${maxBytes} body bytes.`, "replay-body-size");
  const invalid = () => new KnowledgeWriteError(400, "Expected a JSON execution request.");
  if (Number(request.headers.get("content-length")) > maxBytes) throw oversized();
  if (!request.body) throw invalid();

  const timeout = AbortSignal.timeout(limit("KNOWLEDGE_REPLAY_BODY_TIMEOUT_MS", 5_000, 2_147_483_647));
  const signal = AbortSignal.any([request.signal, timeout]);
  const checkAbort = () => {
    if (timeout.aborted) throw new KnowledgeWriteError(408, "Execution replay body upload timed out.", "replay-body-timeout");
    if (signal.aborted) throw invalid();
  };
  checkAbort();
  const reader = request.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  let complete = false;
  try {
    while (!complete) {
      const { done, value } = await reader.read();
      checkAbort();
      complete = done;
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw oversized();
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks, bytes))) as unknown;
  } catch (error) {
    if (error instanceof KnowledgeWriteError) throw error;
    checkAbort();
    throw invalid();
  } finally {
    signal.removeEventListener("abort", cancel);
    if (!complete && !signal.aborted) cancel();
    reader.releaseLock();
  }
}

export function checkReplayPoissonFits(fits: number, composed: boolean) {
  const maximum = composed
    ? limit("KNOWLEDGE_REPLAY_MAX_COMPOSED_POISSON_FITS", 4)
    : limit("KNOWLEDGE_REPLAY_MAX_POISSON_FITS", 5);
  if (fits > maximum) {
    throw new KnowledgeWriteError(422, `Execution replay requires up to ${fits} Poisson fits and allows ${maximum} for this family.`,
      "replay-work-budget");
  }
}
