import "server-only";

import type { PoolClient } from "pg";
import { compareHeldOut, type HeldOutComparison } from "./held-out-comparison";
import { getPinnedRelease, readReleaseSummaries } from "./releases";
import { comparisonArchive, type SavedComparison } from "./saved-comparisons";

export type SavedHeldOutComparison = SavedComparison<HeldOutComparison>;

const archive = comparisonArchive("held_out_comparisons", "Saved holdout comparison",
  (client, inputs) => compareHeldOut(client, inputs, true));

export const {
  get: readSavedHeldOutComparison, list: listSavedHeldOutComparisons,
  save: saveHeldOutComparison, replay: replaySavedHeldOutComparison,
} = archive;

export async function getSavedHeldOutComparison(client: Pick<PoolClient, "query">, id: string) {
  const record = await archive.get(client, id);
  const { numerator, denominator } = record.snapshot.inputs.plan;
  const [releases, { rows: findings }, frozenRelease] = await Promise.all([
    readReleaseSummaries(client, [numerator.release.id, denominator.release.id]),
    client.query<{ id: string; questionSlug: string }>(`
      select finding.id, question.slug as "questionSlug"
      from scientific_knowledge.research_findings finding
      join scientific_knowledge.research_studies study on study.id = finding.study_id
      join scientific_knowledge.research_questions question on question.id = study.question_id
      where finding.holdout_comparison_id = $1 order by finding.recorded_at, finding.id`, [id]),
    // Saving verifies that both frozen pins carry the same registration.
    numerator.preOutcomeRelease && denominator.preOutcomeRelease ? getPinnedRelease(client, numerator.preOutcomeRelease) : undefined,
  ]);
  const holdoutRegistration = frozenRelease?.snapshot.holdoutRegistration;
  return { ...record, ...(findings.length && { findings }), ...(holdoutRegistration && { holdoutRegistration }), releaseTitles: {
    numerator: releases.find(({ id }) => id === numerator.release.id)!.title,
    denominator: releases.find(({ id }) => id === denominator.release.id)!.title,
  } };
}
