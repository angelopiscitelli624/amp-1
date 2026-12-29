import styles from "./workspace.module.css";

export function ModelPriorFields({ probability, rationale, onProbabilityChange, onRationaleChange }: {
  probability?: string;
  rationale?: string;
  onProbabilityChange?: (value: string) => void;
  onRationaleChange?: (value: string) => void;
}) {
  return <fieldset className={styles.modelPriorFields}>
    <legend>Model priors</legend>
    <p>New runs use 50/50 when both fields are blank. The second release receives the remaining probability.</p>
    <label>First release prior probability
      <input name="numeratorModelPrior" type="number" step="any" min="0" max="1" defaultValue={probability}
        onChange={onProbabilityChange && ((event) => onProbabilityChange(event.target.value))} />
    </label>
    <label>Model prior rationale
      <textarea name="modelPriorRationale" rows={2} maxLength={2000} defaultValue={rationale}
        onChange={onRationaleChange && ((event) => onRationaleChange(event.target.value))} />
    </label>
    <small>For an explicit prior, enter a probability greater than 0 and less than 1 and provide a rationale.</small>
  </fieldset>;
}
