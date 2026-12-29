import { compileScientificRelease } from "@/src/knowledge/compiler";
import { compileGaussianPoisson } from "@/src/knowledge/gaussian-poisson-composition";
import { releaseResponse } from "@/src/knowledge/release-read";
import { compilePublishedComposition, getRelease } from "@/src/knowledge/releases";
import { uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return releaseResponse(async (client) => {
    const release = await getRelease(client, uuid({ id }, "id"));
    if (release.snapshot.composition?.version === 5) return (await compileGaussianPoisson(client, release)).model;
    return release.snapshot.composition ? (await compilePublishedComposition(client, release)).model : compileScientificRelease(release);
  });
}
