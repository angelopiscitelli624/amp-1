import "server-only";

import { replayMixedComposedComparison } from "./comparison-replay";
import { comparisonArchive, type SavedComparison } from "./saved-comparisons";

export type SavedMixedCompositionComparison = SavedComparison<Awaited<ReturnType<typeof replayMixedComposedComparison>>>;

export const {
  list: listSavedMixedComparisons,
  get: getSavedMixedComparison,
  save: saveMixedCompositionComparison,
  replay: replaySavedMixedComparison,
} = comparisonArchive("mixed_composition_comparisons", "Saved composed comparison", replayMixedComposedComparison);
