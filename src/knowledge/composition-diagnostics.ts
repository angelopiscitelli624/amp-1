import { KnowledgeWriteError } from "./write-input";

export type CompositionDiagnostic = {
  category: "manifest" | "pin" | "semantic" | "scope" | "mathematical" | "calibration";
  code: string;
  path: string;
};

export class CompositionCompatibilityError extends KnowledgeWriteError {
  constructor(public readonly diagnostic: CompositionDiagnostic, message: string, status = 422) {
    super(status, message);
  }
}

export function withCompositionDiagnostic<T>(diagnostic: CompositionDiagnostic, operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    if (error instanceof KnowledgeWriteError && !(error instanceof CompositionCompatibilityError)) {
      throw new CompositionCompatibilityError(diagnostic, error.message, error.status);
    }
    throw error;
  }
}

export function knowledgeErrorBody(error: KnowledgeWriteError) {
  return { error: error.message, ...(error.code && { code: error.code }),
    ...(error instanceof CompositionCompatibilityError && { compatibilityDiagnostic: error.diagnostic }) };
}
