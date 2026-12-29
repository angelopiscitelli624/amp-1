import { replayExecution } from "@/src/knowledge/execution-replay";
import { releaseResponse } from "@/src/knowledge/release-read";
import { admitReplay, readReplayBody } from "@/src/knowledge/replay-budget";
import { KnowledgeWriteError, string, uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";

const diagnostics = new Set(["gaussian-omission-v1", "binary-evidence-update-v1", "ordinal-response-v1", "poisson-prediction-v1",
  "gaussian-poisson-prediction-v1", "affine-gaussian-v1", "indexed-affine-gaussian-v1", "calibrated-affine-gaussian-v1",
  "mixed-composition-conditioning-v1", "poisson-training-row-omission-v1", "poisson-coefficient-prior-sensitivity-v1",
  "gaussian-poisson-observation-omission-v1", "gaussian-poisson-coefficient-prior-sensitivity-v1",
  "gaussian-poisson-training-row-omission-v1", "mixed-composition-observation-omission-v1"]);

export function POST(request: Request) {
  const query = new URL(request.url).searchParams;
  const diagnostic = query.get("diagnostic");
  const prepareCounterfactual = query.get("format") === "counterfactual-v1";
  const operation = diagnostic !== null ? diagnostics.has(diagnostic) ? diagnostic : "invalid-diagnostic"
    : prepareCounterfactual ? "counterfactual-v1" : "replay";
  return admitReplay(operation, () => releaseResponse(async (client) => {
    const inputs = await readReplayBody(request);
    if (diagnostic !== null && (prepareCounterfactual || !diagnostics.has(diagnostic))) {
      throw new KnowledgeWriteError(400, "Select a supported replay diagnostic without a counterfactual format.");
    }
    const variableId = diagnostic !== null && ["gaussian-omission-v1", "binary-evidence-update-v1", "ordinal-response-v1", "affine-gaussian-v1", "indexed-affine-gaussian-v1",
      "calibrated-affine-gaussian-v1", "mixed-composition-conditioning-v1", "mixed-composition-observation-omission-v1"].includes(diagnostic)
      ? string({ variableId: query.get("variableId") }, "variableId", 300) : undefined;
    const countEvidenceId = diagnostic === "poisson-prediction-v1" || diagnostic === "poisson-training-row-omission-v1"
      ? uuid({ countEvidenceId: query.get("countEvidenceId") }, "countEvidenceId") : undefined;
    return replayExecution(client, inputs, { prepareCounterfactual,
      omissionTarget: diagnostic === "gaussian-omission-v1" ? variableId : undefined,
      binaryTraceTarget: diagnostic === "binary-evidence-update-v1" ? variableId : undefined,
      ordinalTraceTarget: diagnostic === "ordinal-response-v1" ? variableId : undefined,
      poissonTraceTarget: diagnostic === "poisson-prediction-v1" ? countEvidenceId : undefined,
      poissonOmissionTarget: diagnostic === "poisson-training-row-omission-v1" ? countEvidenceId : undefined,
      poissonPriorSensitivity: diagnostic === "poisson-coefficient-prior-sensitivity-v1" ? "standalone" :
        diagnostic === "gaussian-poisson-coefficient-prior-sensitivity-v1" ? "composed" : undefined,
      gaussianPoissonTrace: diagnostic === "gaussian-poisson-prediction-v1",
      gaussianPoissonOmission: diagnostic === "gaussian-poisson-observation-omission-v1",
      gaussianPoissonTrainingOmission: diagnostic === "gaussian-poisson-training-row-omission-v1",
      fixedAffineTrace: variableId && (diagnostic === "affine-gaussian-v1" || diagnostic === "indexed-affine-gaussian-v1")
        ? { variableId, kind: diagnostic === "affine-gaussian-v1" ? "affine-gaussian" : "indexed-affine-gaussian" } : undefined,
      calibratedAffineTraceTarget: diagnostic === "calibrated-affine-gaussian-v1" ? variableId : undefined,
      mixedCompositionTraceTarget: diagnostic === "mixed-composition-conditioning-v1" ? variableId : undefined,
      mixedCompositionOmissionTarget: diagnostic === "mixed-composition-observation-omission-v1" ? variableId : undefined,
    });
  }));
}
