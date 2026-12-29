import type { ArtifactLocation } from "./compiler-types";
import { KnowledgeWriteError } from "./write-input";

export type ExecutionDiagnostic = {
  stage: "compile" | "evidence" | "numerical";
  code: string;
  severity: "error" | "warning";
  message: string;
  source?: ArtifactLocation;
  evidenceId?: string;
};

export class ExecutionError extends KnowledgeWriteError {
  readonly diagnostic: ExecutionDiagnostic;

  constructor(diagnostic: Omit<ExecutionDiagnostic, "severity">) {
    super(422, diagnostic.message);
    this.diagnostic = { ...diagnostic, severity: "error" };
  }
}
