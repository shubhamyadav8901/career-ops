import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('reply-watch provides a read-only count of tracker updates to review', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-reply-summary-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = join(root, 'data');
  mkdirSync(data);
  const tracker = join(data, 'applications.md');
  const contents = [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
    '|---|---|---|---|---|---|---|---|---|---|',
    '| 1 | 2026-09-01 | Northwind Labs | Software Engineer | 4/5 | Applied | — | — | — | https://example.test/jobs/1 |',
    '',
  ].join('\n');
  writeFileSync(tracker, contents);
  const candidates = join(data, 'reply-candidates.json');
  const run = (flag = '--summary-json') => spawnSync(process.execPath, [
    fileURLToPath(new URL('../reply-watch.mjs', import.meta.url)), flag,
  ], {
    env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_REPLY_CANDIDATES: candidates, CAREER_OPS_TRACKER: '' },
    encoding: 'utf8',
    input: 'yes\n',
  });
  const empty = run();
  assert.equal(empty.status, 0, empty.stderr);
  assert.deepEqual(JSON.parse(empty.stdout), { updates: 0, conflicts: 0 });
  assert.equal(existsSync(candidates), false);

  writeFileSync(candidates, JSON.stringify([{
    message_id: 'fixture', from: 'hiring@northwindlabs.example', subject: 'Northwind Labs interview invitation',
    body_snippet: 'Northwind Labs invites you to schedule an interview for the Software Engineer role.',
    signal: 'interview_invite',
  }]));
  const pending = run();
  assert.equal(pending.status, 0, pending.stderr);
  assert.deepEqual(JSON.parse(pending.stdout), { updates: 1, conflicts: 0 });
  const review = run('--review-json');
  assert.equal(review.status, 0, review.stderr);
  assert.deepEqual(JSON.parse(review.stdout), {
    items: [{ tracker: 1, currentStatus: 'Applied', suggestedStatuses: ['Interview'] }],
  });
  assert.doesNotMatch(review.stdout, /hiring@|fixture|invites you/);
  assert.equal(readFileSync(tracker, 'utf8'), contents);
});
