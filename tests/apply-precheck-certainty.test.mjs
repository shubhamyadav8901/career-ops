import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('application preflight distinguishes a posting alias from a similar opening', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-apply-precheck-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['data', 'config', 'output']) mkdirSync(join(root, dir));
  writeFileSync(join(root, 'data', 'applications.md'), [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
    '|---|---|---|---|---|---|---|---|---|---|',
    '| 1 | 2026-09-01 | Acme Systems | Software Engineer | 4/5 | Applied | — | — | req JR-1234 | https://careers.example.test/job?gh_jid=101 |',
    '| 2 | 2026-09-02 | Acme Systems | Software Engineer | 4/5 | Applied | — | — | req JR-1235 | https://job-boards.greenhouse.io/acme/jobs/102 |',
    '| 3 | 2026-09-03 | Acme Systems East | Software Engineer | 4/5 | Applied | — | — | req JR-1234 | https://job-boards.greenhouse.io/acme/jobs/103 |',
    '| 4 | 2026-09-04 | Acme Systems | Software Engineer | 4/5 | Evaluated | — | — | — | https://job-boards.greenhouse.io/acme/jobs/104 |',
    '| 5 | 2026-09-04 | Acme Systems | Software Engineer | 4/5 | Applied | — | — | req JR-2101 | https://example.test/careers |',
    '| 6 | 2026-09-04 | Acme Systems | Software Engineer | 4/5 | Applied | — | — | req JR-2102 | https://example.test/careers |',
  ].join('\n'));
  writeFileSync(join(root, 'config', 'profile.yml'), 'full_name: Alex Example\n');
  writeFileSync(join(root, 'output', 'resume.pdf'), '%PDF-fixture');
  const url = 'https://job-boards.greenhouse.io/acme/jobs/101';
  const run = (script, ...args) => spawnSync(process.execPath, [fileURLToPath(new URL('../' + script, import.meta.url)), ...args], {
    env: { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: '', CAREER_OPS_PROFILE: '' },
    encoding: 'utf8',
  });
  const checked = run('precheck-duplicate.mjs', '--url', url, '--company', 'Acme Systems',
    '--title', 'Software Engineer', '--req', 'JR-1234', '--json');
  assert.equal(checked.status, 0, checked.stderr);
  const rows = JSON.parse(checked.stdout).candidates;
  assert.equal(rows.find(({ num }) => num === 1)?.certainty, 'confirmed');
  assert.equal(rows.find(({ num }) => num === 2)?.certainty, 'possible');
  assert.equal(rows.find(({ num }) => num === 3)?.certainty, 'possible');
  const shared = run('precheck-duplicate.mjs', '--url', 'https://example.test/careers',
    '--company', 'Acme Systems', '--title', 'Software Engineer', '--req', 'JR-2102', '--json');
  assert.equal(shared.status, 0, shared.stderr);
  const sharedRows = JSON.parse(shared.stdout).candidates;
  assert.equal(sharedRows.find(({ num }) => num === 5)?.certainty, 'possible');
  assert.equal(sharedRows.find(({ num }) => num === 6)?.certainty, 'confirmed');
  const withoutReq = run('precheck-duplicate.mjs', '--url', 'https://example.test/careers',
    '--company', 'Acme Systems', '--title', 'Software Engineer', '--json');
  assert.equal(withoutReq.status, 0, withoutReq.stderr);
  const ambiguousRows = JSON.parse(withoutReq.stdout).candidates.filter(({ num }) => num === 5 || num === 6);
  assert.deepEqual(ambiguousRows.map(({ certainty }) => certainty), ['possible', 'possible']);

  const prep = run('prepare-application.mjs', '--url', url, '--pdf', 'output/resume.pdf');
  assert.equal(prep.status, 0, prep.stderr);
  assert.match(prep.stderr, /Confirmed same posting.*#1.*Applied/);
  const firstPrep = run('prepare-application.mjs', '--url', 'https://job-boards.greenhouse.io/acme/jobs/104',
    '--pdf', 'output/resume.pdf');
  assert.equal(firstPrep.status, 0, firstPrep.stderr);
  assert.doesNotMatch(firstPrep.stderr, /Confirmed same posting/);
});
