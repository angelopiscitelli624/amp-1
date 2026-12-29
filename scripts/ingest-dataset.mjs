import { readFile } from "node:fs/promises";

const inputPath = process.argv[2];
if (!inputPath) throw new Error("Provide the path to a dataset ingestion JSON file.");

const token = process.env.KNOWLEDGE_WRITE_TOKEN ??
  (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
const endpoint = new URL("/api/knowledge/datasets", process.env.KNOWLEDGE_DATASET_BASE_URL ?? "http://127.0.0.1:3000");
const response = await fetch(endpoint, {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
  body: await readFile(inputPath, "utf8"),
  signal: AbortSignal.timeout(20_000),
});
const dataset = await response.json();
if (!response.ok) throw new Error(`Dataset ingestion failed (${response.status}). ${dataset.error}`);
endpoint.search = new URLSearchParams({ domain: dataset.domain, slug: dataset.slug, version: String(dataset.version) });
console.log(JSON.stringify({
  datasetId: dataset.datasetId, version: dataset.version, sourceSha256: dataset.sourceSha256,
  rawObservations: dataset.rawObservations.length, derivedObservations: dataset.derivedObservations.length,
  url: endpoint.href,
}, null, 2));
