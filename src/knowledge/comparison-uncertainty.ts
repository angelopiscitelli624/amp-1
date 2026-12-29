import { KnowledgeWriteError } from "./write-input";

export const comparisonUncertaintyVersion = 1;
export const comparisonUncertaintyInput: { uncertaintyVersion?: typeof comparisonUncertaintyVersion } =
  { uncertaintyVersion: comparisonUncertaintyVersion };

export function hasRecordedUncertainty(input: Record<string, unknown>) {
  if (input.uncertaintyVersion === undefined) return false;
  if (input.uncertaintyVersion !== comparisonUncertaintyVersion) {
    throw new KnowledgeWriteError(422, "The recorded comparison uncertainty version is unavailable.");
  }
  return true;
}

const unavailableReasons = {
  measurement: "The comparison does not quantify measurement error separately.",
  posterior: "The comparison does not quantify posterior uncertainty separately.",
  parameter: "The comparison does not propagate parameter uncertainty separately.",
  process: "The comparison does not quantify within-model outcome variation separately.",
  structural: "Uncertainty over alternative structures or model misspecification is not quantified.",
  modelSelection: "The comparison does not propagate uncertainty over model choice.",
  construct: "Uncertainty in the construct or operationalization is not quantified.",
  dataSource: "Sampling, coverage, and other source uncertainty are not quantified separately.",
  predictive: "The comparison does not provide a predictive distribution summary for this target.",
};

type Quantity =
  | { kind: "variance"; value: number; unit: string; evidenceId?: string }
  | { kind: "interval"; lower: number; upper: number; level: number; unit: string; evidenceId?: string }
  | { kind: "record-reference"; pointer: string; representation: string };

type Component = { status: "unavailable"; reason: string } | {
  status: "quantified"; basis: "assumed" | "exact-under-model" | "approximate-under-model" | "recorded";
  rationale: string; quantities: Quantity[];
  unavailableFor?: { side: "numerator" | "denominator"; reason: string }[];
};

export type UncertaintyComponent = keyof typeof unavailableReasons;
export type ComparisonUncertainty = {
  version: typeof comparisonUncertaintyVersion;
  target: "held-out-prediction" | "paired-log-score-difference" | "paired-brier-score-difference" | "model-support" | "forecast-prediction" |
    "affine-calibration" | "composed-predictive-validation" | "pre-policy-fit" | "predictive-fit";
  components: Record<UncertaintyComponent, Component> & { evaluationSampling?: Component };
};

export function comparisonUncertainty(
  target: ComparisonUncertainty["target"], supplied: Partial<ComparisonUncertainty["components"]>, fallback?: string,
): ComparisonUncertainty {
  const components = Object.fromEntries(Object.entries(unavailableReasons).map(([key, reason]) =>
    [key, { status: "unavailable", reason: fallback ?? reason }])) as ComparisonUncertainty["components"];
  return { version: comparisonUncertaintyVersion, target, components: { ...components, ...supplied } };
}

export function varianceComponent(value: number, unit: string, basis: Extract<Component, { status: "quantified" }>["basis"],
  rationale: string): Component {
  if (!Number.isFinite(value) || value < 0) return { status: "unavailable", reason: "The variance is outside the supported numeric range." };
  return { status: "quantified", basis, rationale, quantities: [{ kind: "variance", value, unit: `(${unit})²` }] };
}

export function modelSupportUncertainty(
  family: "binary" | "gaussian" | "mixed", posterior: { numerator: boolean; denominator: boolean },
): { uncertaintyReport?: ComparisonUncertainty } {
  const basis = family === "mixed" ? "approximate-under-model" : "exact-under-model";
  const sides = ["numerator", "denominator"] as const;
  const missingPosteriors = sides.filter((side) => !posterior[side]);
  const uncertaintyReport = comparisonUncertainty("model-support", {
    measurement: {
      status: "quantified", basis: "assumed", rationale: "Released measurement channels provide the conditional response model.",
      quantities: sides.map((side) => ({
        kind: "record-reference", pointer: `/${side}/${family === "binary" ? "observationFactors" : "measurements"}`,
        representation: family === "binary" ? "conditional-response-probabilities" : "measurement-calibrations",
      })),
    },
    posterior: posterior.numerator || posterior.denominator ? {
      status: "quantified", basis, rationale: "Posterior uncertainty is conditional on each release and the selected evidence.",
      ...(missingPosteriors.length > 0 && {
        unavailableFor: missingPosteriors.map((side) => ({ side, reason: "The release assigns zero probability to the selected evidence." })),
      }),
      quantities: sides.filter((side) => posterior[side]).map((side) => ({
        kind: "record-reference", pointer: `/${side}/posterior`,
        representation: family === "binary" ? "binary-marginals" : "posterior-moments",
      })),
    } : { status: "unavailable", reason: "The selected evidence yields no posterior." },
    modelSelection: {
      status: "quantified", basis, rationale: "Posterior model probabilities describe uncertainty within the recorded pair and model priors.",
      quantities: family === "binary" ? [
        { kind: "record-reference", pointer: "/numerator/modelPosterior", representation: "model-probability" },
        { kind: "record-reference", pointer: "/denominator/modelPosterior", representation: "model-probability" },
      ] : [{ kind: "record-reference", pointer: "/comparison/modelPosteriors", representation: "model-probabilities" }],
    },
  });
  return { uncertaintyReport };
}
