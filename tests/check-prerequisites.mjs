import { readFile } from "node:fs/promises";

try {
  const base = process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://127.0.0.1:3000";
  const request = (path, headers) => fetch(new URL(`/api/knowledge/${path}`, base), {
    headers, signal: AbortSignal.timeout(10_000), redirect: "error",
  }).catch((error) => {
    throw new Error(`Could not reach the app at ${new URL(base).origin} (${error.cause?.code ?? error.name}).`);
  });
  const graph = await request("graph?domain=housing-affordability&framework=supply-constraints");
  if (!graph.ok) throw new Error(`Seeded housing graph returned HTTP ${graph.status} at ${base}.`);
  const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ??
    (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
  const audit = await request("contributors", { Authorization: `Bearer ${token}` });
  if (!audit.ok) throw new Error(`The test administrator credential returned HTTP ${audit.status}.`);

  if (process.argv.includes("--fixtures")) {
    const contributors = JSON.parse(process.env.KNOWLEDGE_TEST_CONTRIBUTORS ??
      await readFile(".amp-dev/knowledge-contributors.json", "utf8"));
    for (const role of ["contributor", "publisher", "reviewer"]) {
      if (!contributors.some((entry) => entry.role === role && entry.token)) {
        throw new Error(`The test credentials have no ${role} token.`);
      }
    }
    const review = await request("research?question=massachusetts-adu-rent-burden");
    if (!review.ok || !(await review.json()).revisions.some(({ decision }) => decision)) {
      throw new Error("The Massachusetts ADU test fixtures are incomplete. Run npm run test:fixtures.");
    }
  }
} catch (error) {
  console.error(`Test prerequisites failed: ${error.message}`);
  console.error("Run npm run db:setup, keep npm run db:start and the app running, then verify the test URL and credentials. See README.md.");
  process.exitCode = 1;
}
