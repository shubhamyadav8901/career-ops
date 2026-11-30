import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const cli = fileURLToPath(new URL('../outreach-history.mjs', import.meta.url));
const draft = ['draft', '--tracker', '7', '--recipient', 'recruiter@example.test', '--channel', 'email', '--purpose', 'intro'];
const runAsync = promisify(execFile);

function writeTracker(root, { role = 'Engineer', status = 'Evaluated', url = 'https://example.test/jobs/7', notes = '—', report = '—' } = {}) {
  writeFileSync(join(root, 'data', 'applications.md'), [
    '| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |',
    '|---|---|---|---|---|---|---|---|---|---|',
    `| 7 | 2026-09-01 | Example | ${role} | 4.0/5 | ${status} | — | ${report} | ${notes} | ${url} |`,
    '',
  ].join('\n'));
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-outreach-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'data'));
  writeTracker(root);
  const env = { ...process.env, CAREER_OPS_ROOT: root, CAREER_OPS_TRACKER: '' };
  return { root, env };
}

function run({ env }, args, input) {
  return spawnSync(process.execPath, [cli, ...args], { env, input, encoding: 'utf8', timeout: 5000 });
}

function json(result) {
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('registering an outreach draft makes it retrievable without recording a send', t => {
  const context = fixture(t);
  assert.deepEqual(json(run(context, ['list'])), { entries: [] });
  const { created, entry } = json(run(context, draft));
  assert.equal(created, true);
  assert.equal(entry.status, 'drafted');
  assert.equal(entry.tracker, 7);
  assert.equal(entry.recipient, 'recruiter@example.test');
  assert.equal(entry.sentAt, undefined);
  assert.deepEqual(json(run(context, ['list'])), { entries: [entry] });
});

test('explicitly saved draft text is separate from history and remains readable after sending', t => {
  const context = fixture(t);
  const { entry } = json(run(context, draft));
  const open = ['show-draft', '--id', entry.id];
  const save = ['save-draft', '--id', entry.id];
  const contentPath = join(context.root, 'data', 'outreach-drafts', `${entry.id}.json`);
  assert.deepEqual(json(run(context, open)), { draft: null });
  assert.equal(existsSync(contentPath), false);
  const contents = { subject: 'An engineering opportunity', body: 'Hi Example,\n\nI would like to learn more.\n' };
  assert.deepEqual(json(run(context, save, JSON.stringify(contents))), { draft: contents });
  assert.deepEqual(json(run(context, open)), { draft: contents });
  assert.deepEqual(json(run(context, ['list'])), { entries: [entry] });
  if (process.platform !== 'win32') assert.equal(statSync(contentPath).mode & 0o777, 0o600);

  json(run(context, ['record', '--id', entry.id, '--status', 'sent', '--confirm']));
  const edit = run(context, save, JSON.stringify({ subject: '', body: 'Replacement' }));
  assert.equal(edit.status, 1);
  assert.match(edit.stderr, /only edit.*draft/i);
  assert.deepEqual(json(run(context, open)), { draft: contents });
});

test('draft commands reject an invalid record ID and preserve malformed saved content', t => {
  const context = fixture(t);
  const privateText = 'private draft fixture';
  const payload = JSON.stringify({ subject: '', body: 'Valid replacement' });
  const unsafe = run(context, ['save-draft', '--id', '../data/another-file'], payload);
  assert.equal(unsafe.status, 1);
  assert.match(unsafe.stderr, /valid outreach record ID/i);

  const { entry } = json(run(context, draft));
  const save = ['save-draft', '--id', entry.id];
  const badSubject = run(context, save, JSON.stringify({ subject: 'First\nSecond', body: 'Message' }));
  assert.equal(badSubject.status, 1);
  assert.match(badSubject.stderr, /single-line subject/i);
  const saveMalformedInput = run(context, save, privateText);
  assert.equal(saveMalformedInput.status, 1);
  assert.ok(!saveMalformedInput.stderr.includes(privateText));

  const contentPath = join(context.root, 'data', 'outreach-drafts', `${entry.id}.json`);
  assert.equal(existsSync(contentPath), false);
  mkdirSync(join(context.root, 'data', 'outreach-drafts'));
  writeFileSync(contentPath, privateText);
  const overwritten = run(context, save, payload);
  assert.equal(overwritten.status, 1);
  assert.match(overwritten.stderr, /saved outreach draft is malformed/i);
  assert.ok(!overwritten.stderr.includes(privateText));
  assert.equal(readFileSync(contentPath, 'utf8'), privateText);
});

test('concurrent drafts for the same normalized recipient share one record', async t => {
  const context = fixture(t);
  const linkedInDraft = recipient => ['draft', '--tracker', '7', '--recipient', recipient, '--channel', 'linkedin', '--purpose', 'intro'];
  const results = await Promise.all([
    'https://uk.linkedin.com/in/ExampleTalent/?trk=search',
    'https://www.linkedin.com/in/exampletalent',
  ].map(recipient => runAsync(process.execPath, [cli, ...linkedInDraft(recipient)], { env: context.env, timeout: 5000 })));
  const [first, second] = results.map(result => JSON.parse(result.stdout));
  assert.notEqual(first.created, second.created);
  assert.deepEqual(first.entry, second.entry);
  const search = ['check', ...linkedInDraft('https://linkedin.com/in/exampletalent#top').slice(1)];
  assert.deepEqual(json(run(context, search)), { duplicate: true, entry: first.entry });
  assert.deepEqual(json(run(context, ['list'])), { entries: [first.entry] });
});

test('manual evidence updates an existing draft once and preserves later reply state', t => {
  const context = fixture(t);
  const { entry } = json(run(context, draft));
  const args = ['record', '--id', entry.id, '--status'];
  const record = status => run(context, [...args, status, '--confirm']);
  assert.match(run(context, [...args, 'sent']).stderr, /--confirm/);
  assert.match(record('replied').stderr, /drafted.*replied/);
  assert.deepEqual(json(run(context, ['list'])), { entries: [entry] });

  const uncertain = json(record('delivery-uncertain'));
  assert.equal(uncertain.changed, true);
  assert.equal(uncertain.entry.status, 'delivery-uncertain');
  assert.equal(uncertain.entry.sentAt, undefined);
  const sent = json(record('sent'));
  assert.equal(sent.changed, true);
  assert.equal(sent.entry.sentAt, sent.entry.updatedAt);
  const reply = json(record('replied'));
  assert.equal(reply.changed, true);
  assert.equal(reply.entry.status, 'replied');
  assert.equal(reply.entry.repliedAt, reply.entry.updatedAt);
  assert.equal(reply.entry.sentAt, sent.entry.sentAt);
  assert.deepEqual(json(record('sent')), { changed: false, entry: reply.entry });
  assert.deepEqual(json(run(context, ['list'])), { entries: [reply.entry] });
});

test('an inconsistent history file is left intact when a write is requested', t => {
  const context = fixture(t);
  const { entry } = json(run(context, draft));
  const path = join(context.root, 'data', 'outreach-history.json');
  const malformed = JSON.stringify({ version: 1, entries: [{ ...entry, sentAt: entry.draftedAt }] });
  writeFileSync(path, malformed);
  const result = run(context, [...draft.slice(0, -1), 'another-purpose']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Cannot read outreach history/);
  assert.equal(readFileSync(path, 'utf8'), malformed);
});

test('a tracker number keeps the same outreach through status edits and gets a new history when reused', t => {
  const context = fixture(t);
  const { entry } = json(run(context, draft));
  const check = ['check', ...draft.slice(1)];
  writeTracker(context.root, { status: 'Applied', notes: 'Confirmed' });
  assert.deepEqual(json(run(context, check)), { duplicate: true, entry });

  writeTracker(context.root, { role: 'Tech Lead', url: 'https://example.test/jobs/77' });
  assert.deepEqual(json(run(context, check)), { duplicate: false, entry: null });
  const replacement = json(run(context, draft));
  assert.equal(replacement.created, true);
  assert.notEqual(replacement.entry.id, entry.id);
  assert.deepEqual(json(run(context, ['list'])), { entries: [entry, replacement.entry] });
});

test('an authoritative provider alias matches across posting URLs', t => {
  const context = fixture(t);
  writeTracker(context.root, { url: 'https://job-boards.greenhouse.io/example/jobs/123' });
  const { entry } = json(run(context, draft));
  writeTracker(context.root, { url: 'https://careers.example.test/openings?gh_jid=123' });
  assert.deepEqual(json(run(context, ['check', ...draft.slice(1)])), { duplicate: true, entry });
});

test('outreach stays linked when a requisition is added or removed on the same opening', t => {
  const context = fixture(t);
  const check = ['check', ...draft.slice(1)];
  const recordSent = id => json(run(context, ['record', '--id', id, '--status', 'sent', '--confirm'])).entry;
  const sent = recordSent(json(run(context, draft)).entry.id);
  writeTracker(context.root, { notes: 'Req JR-701' });
  assert.deepEqual(json(run(context, check)), { duplicate: true, entry: sent });

  const otherDraft = [...draft.slice(0, -1), 'referral'];
  const other = recordSent(json(run(context, otherDraft)).entry.id);
  writeTracker(context.root);
  assert.deepEqual(json(run(context, ['check', ...otherDraft.slice(1)])), { duplicate: true, entry: other });
});

test('an older history entry can still match when a tracker row gains stronger opening evidence', t => {
  const context = fixture(t);
  const { entry } = json(run(context, draft));
  const { openingEvidence: _evidence, ...oldEntry } = entry;
  writeFileSync(join(context.root, 'data', 'outreach-history.json'), JSON.stringify({ version: 1, entries: [oldEntry] }));
  writeTracker(context.root, { notes: 'Req JR-701' });
  assert.deepEqual(json(run(context, ['check', ...draft.slice(1)])), { duplicate: true, entry: oldEntry });
});

test('a report can corroborate a provider change but cannot override distinct IDs at one provider', t => {
  const context = fixture(t);
  const report = '[7](reports/007-example.md)';
  const check = ['check', ...draft.slice(1)];
  writeTracker(context.root, { url: 'https://www.linkedin.com/jobs/view/407', report });
  const { entry } = json(run(context, draft));
  writeTracker(context.root, { url: 'https://boards.greenhouse.io/example/jobs/707', report });
  assert.deepEqual(json(run(context, check)), { duplicate: true, entry });

  const secondDraft = [...draft.slice(0, -1), 'referral'];
  json(run(context, secondDraft));
  writeTracker(context.root, { url: 'https://boards.greenhouse.io/example/jobs/708', report });
  assert.deepEqual(json(run(context, ['check', ...secondDraft.slice(1)])), { duplicate: false, entry: null });
});

test('a shared careers page does not combine distinct requisitions', t => {
  const context = fixture(t);
  const url = 'https://example.test/careers';
  writeTracker(context.root, { url, notes: 'req JR-701' });
  const path = join(context.root, 'data', 'applications.md');
  const original = readFileSync(path, 'utf8');
  writeFileSync(path, original + `| 8 | 2026-09-01 | Example | Engineer | 4/5 | Evaluated | — | — | req JR-702 | ${url} |\n`);
  json(run(context, draft));
  const next = ['check', '--tracker', '8', ...draft.slice(3)];
  assert.deepEqual(json(run(context, next)), { duplicate: false, entry: null });
});

test('abandoning an uncertain delivery after reconciliation allows a new attempt with a separate record', t => {
  const context = fixture(t);
  const { entry } = json(run(context, draft));
  const record = status => run(context, ['record', '--id', entry.id, '--status', status, '--confirm']);
  assert.equal(json(record('delivery-uncertain')).entry.status, 'delivery-uncertain');
  assert.equal(json(run(context, draft)).created, false);
  const abandoned = json(record('abandoned'));
  assert.equal(abandoned.changed, true);
  assert.equal(abandoned.entry.abandonedAt, abandoned.entry.updatedAt);
  assert.equal(abandoned.entry.status, 'abandoned');
  assert.equal(json(run(context, ['check', ...draft.slice(1)])).duplicate, false);
  const replacement = json(run(context, draft));
  assert.equal(replacement.created, true);
  assert.notEqual(replacement.entry.id, entry.id);
  assert.deepEqual(json(record('abandoned')), { changed: false, entry: abandoned.entry });
  assert.deepEqual(json(run(context, ['list'])), { entries: [abandoned.entry, replacement.entry] });
});
