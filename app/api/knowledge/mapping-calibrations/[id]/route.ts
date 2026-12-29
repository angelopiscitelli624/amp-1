import { affineCalibrationReplayInputs } from "@/src/knowledge/mapping-calibration";
import { getMappingCalibration } from "@/src/knowledge/mapping-calibration-store";
import { releaseResponse } from "@/src/knowledge/release-read";
import { revision, uuid } from "@/src/knowledge/write-input";

export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const version = new URL(request.url).searchParams.get("version");
  return releaseResponse(async (client) => {
    const record = await getMappingCalibration(client, {
      id: uuid({ id }, "id"), version: revision({ version: Number(version) }, "version"),
    });
    return { ...record, comparisonInputs: affineCalibrationReplayInputs(record) };
  });
}
