import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

const baseUrl = process.env.KNOWLEDGE_TEST_BASE_URL ?? "http://127.0.0.1:3000";
test.use({ channel: process.env.KNOWLEDGE_TEST_BROWSER_CHANNEL });

test("applies mixed claim and definition drafts while preserving earlier revisions", async ({ page, request }) => {
  test.setTimeout(90_000);
  const token = process.env.KNOWLEDGE_TEST_WRITE_TOKEN ?? (await readFile(".amp-dev/knowledge-write-token", "utf8")).trim();
  const source = "Workspace browser verification";
  const rationale = "Verify record creation, revision, and removal in the workspace.";
  const slug = `framework-records-${randomUUID()}`;
  async function post(path, data) {
    const response = await request.post(`${baseUrl}/api/knowledge/${path}`, {
      headers: { Authorization: `Bearer ${token}` }, data: { ...data, source, rationale },
    });
    expect(response.status(), await response.text()).toBe(201);
    return response.json();
  }
  const domain = await post("domains", { slug, name: "Workspace records verification" });
  const framework = await post("frameworks", { domainId: domain.id, slug: "framework", name: "Framework records" });
  const query = `?domain=${slug}&framework=framework`;
  const inspector = page.getByRole("complementary");
  const records = page.getByRole("region", { name: "Knowledge graph" });
  const button = (name) => inspector.getByRole("button", { name, exact: true });
  const draft = page.getByRole("region", { name: "Framework draft" });
  async function graph(revision) {
    const response = await request.get(`${baseUrl}/api/knowledge/graph${query}${revision ? `&revision=${revision}` : ""}`);
    expect(response.status()).toBe(200);
    return response.json();
  }
  async function provenance() {
    await inspector.getByLabel("Source", { exact: true }).fill(source);
    await inspector.getByLabel("Rationale", { exact: true }).fill(rationale);
  }
  async function apply(expectedRevision) {
    await button("Apply to framework").click();
    await expect(page.getByText(`Applied to framework revision ${expectedRevision}.`)).toBeVisible();
  }
  async function applyDraft(expectedRevision) {
    await draft.getByLabel("Framework source").fill(source);
    await draft.getByLabel("Framework rationale").fill(rationale);
    await draft.getByLabel("Editor token").fill(token);
    await apply(expectedRevision);
  }
  async function stageDefinition(label, description) {
    await button("Add definition").click();
    await inspector.getByLabel("Label", { exact: true }).fill(label);
    await inspector.getByLabel("Description").fill(description);
    await provenance();
    await button("Stage definition").click();
  }
  async function stageClaim(proposition, participant) {
    await button("Add claim").click();
    await inspector.getByLabel("Proposition").fill(proposition);
    await inspector.getByLabel("Scope").fill("The scope of the example claim.");
    await inspector.getByRole("checkbox", { name: participant, exact: true }).check();
    await provenance();
    await button("Stage claim").click();
  }

  await page.goto(`${baseUrl}/knowledge${query}`);
  await stageDefinition("Example problem", "Problem definition for the initial revision.");
  await stageDefinition("Spare definition", "A definition to remove in the next draft.");
  await stageDefinition("Discarded addition", "A definition that should never be published.");
  await stageClaim("A claim about the example problem.", "Example problem (staged)");
  await stageClaim("A claim with a discarded participant.", "Discarded addition (staged)");
  await draft.getByRole("button", { name: "Undo add of Discarded addition" }).click();
  await expect(draft.getByText(/A participant will be missing/)).toBeVisible();
  await expect(button("Apply to framework")).toHaveCount(0);
  await draft.getByRole("button", { name: "Undo add of A claim with a discarded participant." }).click();
  await expect(draft.getByText("3 changes staged against revision 1.")).toBeVisible();
  expect((await graph()).entities).toHaveLength(0);
  expect((await graph()).claims).toHaveLength(0);
  await page.reload();
  await expect(draft.getByText("3 changes staged against revision 1.")).toBeVisible();
  await applyDraft(2);
  await expect(inspector.getByRole("heading", { name: "Example problem" })).toBeVisible();

  const base = await graph(2);
  const example = base.entities.find(({ definition }) => definition.label === "Example problem");
  expect(base.claimEntities).toEqual([{ claimId: base.claims[0].id, claimRevision: 1, entityId: example.id, role: "problem" }]);
  const invalidBatch = await request.post(`${baseUrl}/api/knowledge/membership/apply-draft`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { domain: slug, framework: "framework", expectedRevision: 2, source, rationale, changes: [
      { record: "definition", operation: "edit", target: { entityId: example.id, definitionId: example.definition.id, revision: 1 },
        definition: { label: "Uncommitted edit", description: "This edit must roll back.", source, rationale } },
      { record: "claim", operation: "add", claim: { proposition: "", scope: "Invalid proposition.", status: "hypothesized", participants: [], source, rationale } },
    ] },
  });
  expect(invalidBatch.status()).toBe(400);
  expect(await graph()).toEqual(base);

  await button("Edit definition").click();
  await inspector.getByLabel("Description").fill("Revised problem definition.");
  await provenance();
  await button("Stage edit").click();
  await records.getByRole("button", { name: "Records", exact: true }).click();
  await records.getByRole("button", { name: /Spare definition/ }).click();
  await button("Remove definition").click();
  await button("Stage removal").click();
  await stageDefinition("Another definition", "A new definition in the same batch.");
  await records.getByRole("button", { name: /A claim about the example problem/ }).click();
  await button("Edit claim").click();
  await inspector.getByLabel("Proposition").fill("A claim about the new definition.");
  await inspector.getByRole("checkbox", { name: "Example problem", exact: true }).uncheck();
  await inspector.getByRole("checkbox", { name: "Another definition (staged)", exact: true }).check();
  await provenance();
  await button("Stage edit").click();
  await expect(draft.getByText("4 changes staged against revision 2.")).toBeVisible();
  await post("membership", { frameworkId: framework.id, expectedRevision: 2,
    definitions: base.entities.map(({ id, definition, membershipRole }) => ({
      entityId: id, definitionId: definition.id, revision: definition.revision, role: membershipRole,
    })), claims: base.claims.map(({ id, revision, membershipRole }) => ({ claimId: id, revision, role: membershipRole })), claimLinks: [] });
  await draft.getByLabel("Framework source").fill(source);
  await draft.getByLabel("Framework rationale").fill(rationale);
  await button("Apply to framework").click();
  await expect(draft.getByText(/framework is now at revision 3/)).toBeVisible();
  await draft.getByRole("button", { name: "Use revision 3 as draft base" }).click();
  await applyDraft(4);
  const mixed = await graph(4);
  expect(mixed.entities.map(({ definition }) => definition.label).sort()).toEqual(["Another definition", "Example problem"]);
  expect(mixed.entities.find(({ id }) => id === example.id).definition.description).toBe("Revised problem definition.");
  const another = mixed.entities.find(({ definition }) => definition.label === "Another definition");
  expect(mixed.claims[0]).toMatchObject({ id: base.claims[0].id, revision: 2, proposition: "A claim about the new definition." });
  expect(mixed.claimEntities).toEqual([{ claimId: base.claims[0].id, claimRevision: 2, entityId: another.id, role: "problem" }]);

  await records.getByRole("button", { name: /Another definition/ }).click();
  await button("Remove definition").click();
  await button("Stage removal").click();
  await expect(draft.getByText(/A claim still uses this definition/)).toBeVisible();
  await expect(button("Apply to framework")).toHaveCount(0);
  await records.getByRole("button", { name: /A claim about the new definition/ }).click();
  await button("Remove claim").click();
  await button("Stage removal").click();
  await applyDraft(5);

  const latest = await graph();
  expect(latest.framework.revision).toBe(5);
  expect(latest.entities.map(({ id }) => id)).toEqual([example.id]);
  expect(latest.claims).toHaveLength(0);
  expect(await graph(2)).toEqual(base);
  await page.goto(`${baseUrl}/knowledge${query}&revision=4`);
  await page.getByRole("button", { name: "Records", exact: true }).click();
  await records.getByRole("button", { name: /Example problem/ }).click();
  await expect(inspector.getByText("Revised problem definition.")).toBeVisible();
  await expect(button("Add definition")).toHaveCount(0);
  await expect(button("Remove definition")).toHaveCount(0);
});
