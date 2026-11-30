import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { liveServerSkip } from "../helpers/live-server.mjs";

test("Today can track, explicitly save, reopen, and record the outcome of outreach", {
  skip: liveServerSkip("OUTREACH_FLOW_TEST_URL", "OUTREACH_FLOW_TEST_ROOT"),
  timeout: 60_000,
}, async (t) => {
  const origin = new URL(process.env.OUTREACH_FLOW_TEST_URL);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname));
  const root = fs.realpathSync(process.env.OUTREACH_FLOW_TEST_ROOT);
  const relative = path.relative(fs.realpathSync(os.tmpdir()), root);
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  assert.equal(fs.readFileSync(path.join(root, ".inline-status-fixture"), "utf8").trim(), "fictional-only");
  fs.writeFileSync(path.join(root, "data/reply-candidates.json"), JSON.stringify([{
    message_id: "fixture", from: "hiring@fixturebeta.example",
    subject: "Fixture Beta interview invitation for Designer",
    body_snippet: "Fixture Beta invites you to schedule an interview for the Designer role.",
    signal: "interview_invite",
  }]));

  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(origin.origin);
  await page.getByText("1 reply recommendation to review", { exact: true }).click();
  await page.getByText("Applied → Interview", { exact: false }).waitFor();
  await page.getByText("Track outreach", { exact: true }).click();
  async function register() {
    await page.getByRole("combobox", { name: "Application", exact: true }).selectOption("12");
    await page.getByLabel("Recipient", { exact: true }).fill("recruiter@example.test");
    await page.getByRole("button", { name: "Create outreach record" }).click();
  }
  await register();
  await page.getByText("Outreach record created.", { exact: true }).waitFor();
  await register();
  await page.getByText("This outreach is already tracked.", { exact: true }).waitFor();
  const history = () => JSON.parse(fs.readFileSync(path.join(root, "data/outreach-history.json"), "utf8"));
  assert.equal(history().entries.length, 1);

  await page.getByRole("button", { name: "View draft" }).click();
  assert.equal(fs.existsSync(path.join(root, "data/outreach-drafts")), false);
  await page.getByLabel("Subject", { exact: true }).fill("Fixture outreach");
  await page.getByLabel("Message", { exact: true }).fill("Hi Fixture Beta team,\n\nI’d like to discuss the role.");
  assert.equal(await page.getByRole("button", { name: "Record outcome" }).isDisabled(), true);
  await page.getByRole("button", { name: "Save draft locally" }).click();
  await page.getByText("Draft saved locally.", { exact: true }).waitFor();
  assert.doesNotMatch(JSON.stringify(history()), /Fixture outreach/);

  await page.reload();
  await page.getByRole("button", { name: "View draft" }).click();
  assert.equal(await page.getByLabel("Subject", { exact: true }).inputValue(), "Fixture outreach");
  assert.match(await page.getByLabel("Message", { exact: true }).inputValue(), /discuss the role/);
  await page.getByLabel("Outcome", { exact: true }).selectOption("sent");
  await page.getByRole("button", { name: "Record outcome" }).click();
  await page.getByText("Outcome recorded.", { exact: true }).waitFor();
  assert.equal(history().entries[0].status, "sent");
});
