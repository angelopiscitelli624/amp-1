import type { CompositionDiagnostic } from "@/src/knowledge/composition-diagnostics";
import styles from "./workspace.module.css";

const labels: Record<CompositionDiagnostic["category"], string> = {
  manifest: "Manifest issue",
  pin: "Release pin issue",
  semantic: "Semantic incompatibility",
  scope: "Scope incompatibility",
  mathematical: "Mathematical incompatibility",
  calibration: "Calibration issue",
};

export function CompositionDiagnosticAlert({ message, diagnostic }: { message: string; diagnostic?: CompositionDiagnostic }) {
  if (!diagnostic) return <p className={styles.error} role="alert">{message}</p>;
  return <div className={styles.error} role="alert">
    <strong>{labels[diagnostic.category]}</strong>
    <p>{message}</p>
    <code>{diagnostic.code} · {diagnostic.path}</code>
  </div>;
}
