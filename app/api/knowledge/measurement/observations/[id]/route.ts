import { getMeasurementObservation } from "@/src/knowledge/measurement-records";
import { releaseResponse } from "@/src/knowledge/release-read";
import { uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return releaseResponse((client) => getMeasurementObservation(client, uuid({ id }, "id")));
}
