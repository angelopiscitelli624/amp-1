import "server-only";

import type { PoolClient } from "pg";
import { traceBinaryEvidence } from "./binary-evidence-trace";
import { compileBinaryConditioning } from "./compiler";
import type { CompiledBinaryConditioning } from "./compiler-types";
import { ExecutionError } from "./execution-diagnostics";
import { exactBinaryBackend, inferenceResult, runConditioning, type RecordedExecution } from "./inference-engine";
import { getMeasurementObservation, getPinnedMeasurementEvidence } from "./measurement-records";
import type { BinaryMeasurementObservation } from "./measurement-types";
import type { ScientificRelease } from "./release-types";
import { KnowledgeWriteError, uuid } from "./write-input";

async function readSingleObservation(client: Pick<PoolClient, "query">, query: URLSearchParams) {
  const ids = query.getAll("evidenceId");
  if (ids.length !== 1 || query.has("scenario")) {
    throw new KnowledgeWriteError(400, "Specify exactly one pinned measurement evidence ID.");
  }
  return getMeasurementObservation(client, uuid({ evidenceId: ids[0] }, "evidenceId"));
}

export async function conditionReleasedBinary(
  client: Pick<PoolClient, "query">, release: ScientificRelease, query: URLSearchParams,
  replay?: RecordedExecution, traceVariableId?: string,
) {
  const tabular = Boolean(release.snapshot.binaryFactorGraph);
  const observation = tabular ? undefined : await readSingleObservation(client, query);
  const compiled = compileBinaryConditioning(release);
  const format = query.get("format");
  if (observation && format !== "scientific-v1" && format !== "execution-v1") {
    return legacyMeasurementResponse(compiled, observation);
  }

  const evidence = observation ? [observation] : await getPinnedMeasurementEvidence(client, query, traceVariableId === undefined ? 0 : 1);
  const execution = runConditioning(exactBinaryBackend, compiled, evidence, replay);
  if (traceVariableId !== undefined) {
    return { ...execution, trace: traceBinaryEvidence(compiled, evidence, traceVariableId, execution.output.posterior.marginals) };
  }
  if (format === "execution-v1") return execution;
  const { request, output } = execution;
  const { kind, version } = request.identity.method;
  const result = inferenceResult({ kind, version }, compiled.model, evidence, output);
  return tabular ? { ...result, posteriors: output.posterior.marginals } : result;
}

function legacyMeasurementResponse(compiled: CompiledBinaryConditioning, evidence: BinaryMeasurementObservation) {
  const graph = compiled.model;
  const measurement = graph.measurement;
  if (!measurement || evidence.operationalizationId !== measurement.operationalizationId) {
    throw new KnowledgeWriteError(422, "The observation must use the operationalization frozen in this release.");
  }

  const { prior, variableId, source } = measurement;
  let posteriors;
  try {
    posteriors = runConditioning(exactBinaryBackend, compiled, [evidence]).output.posterior.marginals;
  } catch (error) {
    if (error instanceof ExecutionError && error.diagnostic.code === "zero-prior-support") {
      throw new KnowledgeWriteError(422, "The factor graph assigns zero weight to every state for this evidence.");
    }
    throw error;
  }
  const result = {
    compiler: graph.compiler,
    release: graph.release,
    model: source,
    variableId,
    evidence,
    prior,
    likelihood: measurement.likelihood[evidence.observedValue],
    posterior: posteriors[variableId],
  };
  if (graph.structure) {
    return {
      method: { kind: "exact-directed-binary", version: 1 },
      ...result,
      structure: graph.structure,
      posteriors,
    };
  }

  return { method: { kind: "exact-binary-measurement", version: 1 }, ...result };
}
