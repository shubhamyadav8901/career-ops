import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createTelegramReview } from '../lib/telegram-review/review.mjs';

const chatId = 12345;
const chat = { id: chatId, type: 'private' };
const sender = { id: chatId, is_bot: false };

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'career-ops-telegram-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['data', 'reports', 'jds']) mkdirSync(join(root, dir));
  const rows = [];
  const calls = [];
  const telegram = async (method, args) => {
    calls.push({ method, args });
    return { message_id: 100 };
  };
  return {
    root, calls, review: () => createTelegramReview({ root, chatId, minScore: 4, telegram }),
    addJob(num, { score = 4.5, company = 'Acme', status = 'Evaluated', jd, notes = '' } = {}) {
      const filename = `${num}-acme-2026-11-30.md`;
      rows.push(`| ${num} | 2026-11-30 | ${company} | Platform Engineer | ${score}/5 | ${status} | — | [Report](../reports/${filename}) | ${notes} |`);
      writeFileSync(join(root, 'data/applications.md'), [
        '| # | Date | Company | Role | Score | Status | PDF | Report | Notes |',
        '|---|---|---|---|---|---|---|---|---|', ...rows, '',
      ].join('\n'));
      writeFileSync(join(root, 'reports', filename), [
        '# Evaluation', '**Score:** 4.5/5 | **URL:** https://jobs.example.com/acme/platform | **Legitimacy:** High', '',
        '## Job Description (archived verbatim)', '', jd ?? 'Build internal platforms.', '',
        '## Machine Summary', '', '```yaml', 'final_decision: GO',
        'top_strengths: [Kubernetes delivery]', 'soft_gaps: [Terraform depth]',
        'posting_location: Bengaluru', 'advertised_comp: INR 40–50 lakh', '```', '',
      ].join('\n'));
    },
  };
}

function button(message, title) {
  const found = message.reply_markup.inline_keyboard.flat().find(item => item.text === title);
  assert.ok(found, `Expected button: ${title}`);
  return found.callback_data;
}

const command = (text, overrides = {}) => ({ message: { chat, from: sender, text, ...overrides } });
const tap = data => ({ callback_query: { id: 'click', from: sender, message: { chat, message_id: 100 }, data } });
const card = calls => calls.findLast(({ method }) => ['editMessageText', 'sendMessage'].includes(method)).args;

test('a fresh match alerts once and can be reviewed and shortlisted in Telegram after a restart', async t => {
  const f = fixture(t);
  f.addJob(1, { company: 'Existing' });
  let review = f.review();
  await review.notify();
  assert.equal(f.calls.length, 0);
  f.addJob(2, { score: 3.5, company: 'Below cutoff' });
  f.addJob(3);
  await review.notify();
  let screen = card(f.calls);
  assert.match(screen.text, /Acme[\s\S]*4\.5\/5[\s\S]*Bengaluru/);
  assert.match(screen.text, /INR 40–50 lakh/);
  assert.equal(screen.reply_markup.inline_keyboard.flat().find(item => item.text === 'Original posting').url,
    'https://jobs.example.com/acme/platform');
  const shortlist = button(screen, 'Shortlist');
  await review.handle(tap(button(screen, 'Fit & gaps')));
  assert.match(card(f.calls).text, /Kubernetes delivery[\s\S]*Terraform depth/);
  await review.handle(tap(button(card(f.calls), 'Overview')));
  await review.handle(tap(button(card(f.calls), 'Job description')));
  assert.match(card(f.calls).text, /Build internal platforms/);
  await review.handle(tap(shortlist));
  assert.match(card(f.calls).text, /Shortlisted/);

  f.calls.length = 0;
  review = f.review();
  await review.notify();
  assert.equal(f.calls.length, 0);
  await review.handle(tap(shortlist));
  assert.match(card(f.calls).text, /Shortlisted/);
  await review.handle(command('/review'));
  await review.handle(tap(button(card(f.calls), 'Shortlisted')));
  await review.handle(tap(button(card(f.calls), 'Platform Engineer · Acme · 4.5/5')));
  assert.match(card(f.calls).text, /Acme[\s\S]*Shortlisted/);
});

test('private chat checks and stale cards protect a review decision', async t => {
  const f = fixture(t);
  const review = f.review();
  await review.notify();
  f.addJob(1);
  await review.notify();
  const shortlist = button(card(f.calls), 'Shortlist');
  const skip = button(card(f.calls), 'Skip');
  f.calls.length = 0;

  await review.handle(command('/review', { chat: { ...chat, type: 'group' } }));
  await review.handle(command('/review', { from: { id: 2 } }));
  const otherTap = tap(skip);
  otherTap.callback_query.from = { id: 2 };
  await review.handle(otherTap);
  assert.deepEqual(f.calls, []);

  const report = join(f.root, 'reports/1-acme-2026-11-30.md');
  writeFileSync(report, '\nThe archived evaluation has changed.\n', { flag: 'a' });
  await review.handle(tap(shortlist));
  assert.match(card(f.calls).text, /evaluation changed/i);
  const newShortlist = button(card(f.calls), 'Shortlist');
  const newSkip = button(card(f.calls), 'Skip');
  await Promise.all([review.handle(tap(newSkip)), review.handle(tap(newShortlist))]);
  await review.handle(tap(newShortlist));
  assert.match(card(f.calls).text, /Skipped|Shortlisted/);
  const saved = card(f.calls).text.match(/Skipped|Shortlisted/)[0];
  await review.handle(tap(newSkip));
  assert.match(card(f.calls).text, new RegExp(saved));
});

test('application history and a long archived description are navigable', async t => {
  const f = fixture(t);
  f.addJob(1, { status: 'Applied', notes: 'REQ ENG-42' });
  const review = f.review();
  await review.notify();
  f.addJob(2, { notes: 'REQ ENG-42', jd: 'See jds/002-acme.md for the full archive (archive-posting.mjs --report=2).' });
  writeFileSync(join(f.root, 'jds/002-acme.md'), `Start of description\n${'🐣'.repeat(1800)}\nEnd of description`);
  await review.notify();
  await review.handle(tap(button(card(f.calls), 'Application history')));
  assert.match(card(f.calls).text, /Applied · Confirmed match · same posting URL/);
  await review.handle(tap(button(card(f.calls), 'Overview')));
  await review.handle(tap(button(card(f.calls), 'Job description')));
  assert.match(card(f.calls).text, /Start of description/);
  assert.ok(card(f.calls).text.length <= 4096);
  await review.handle(tap(button(card(f.calls), 'Next ›')));
  assert.match(card(f.calls).text, /End of description/);
  await review.handle(tap(button(card(f.calls), '‹ Previous')));
  assert.match(card(f.calls).text, /Start of description/);
});

test('the worker acknowledges a Telegram update only after handling it', async t => {
  const { runTelegramWorker } = await import('../telegram-review.mjs');
  const f = fixture(t);
  f.addJob(1);
  const controller = new AbortController();
  const requests = [];
  const telegram = async (method, args) => {
    requests.push({ method, args });
    if (method !== 'getUpdates') return { message_id: 100 };
    if (requests.length === 1) return [{ update_id: 890, ...command('/review') }];
    controller.abort();
    return [];
  };
  const review = createTelegramReview({ root: f.root, chatId, minScore: 4, telegram });
  await runTelegramWorker({ review, telegram, signal: controller.signal });
  assert.deepEqual(requests.map(({ method }) => method), ['getUpdates', 'sendMessage', 'getUpdates']);
  assert.equal(requests[0].args.offset, undefined);
  assert.equal(requests[2].args.offset, 891);
  assert.match(requests[1].args.text, /Pending jobs \(1\)/);
});

test('an ambiguous Telegram send leaves a job reviewable without a second alert', async t => {
  const f = fixture(t);
  const telegram = async () => { throw new Error('connection lost after request'); };
  const review = createTelegramReview({ root: f.root, chatId, minScore: 4, telegram });
  await review.notify();
  f.addJob(1);
  await assert.rejects(review.notify(), /connection lost/);
  const restarted = f.review();
  await restarted.notify();
  assert.equal(f.calls.length, 0);
  await restarted.handle(command('/review'));
  assert.match(card(f.calls).text, /Pending jobs \(1\)/);
});

test('the Telegram transport sends commands as JSON and keeps the bot token out of errors', async () => {
  const { createTelegramClient } = await import('../lib/telegram-review/telegram.mjs');
  const token = '12345:fixtureToken';
  const allowedUpdates = ['message', 'callback_query'];
  const telegram = createTelegramClient(token, undefined, async (url, request) => {
    assert.equal(url, `https://api.telegram.org/bot${token}/getUpdates`);
    assert.equal(request.method, 'POST');
    assert.equal(request.redirect, 'error');
    assert.deepEqual(JSON.parse(request.body), { timeout: 5, allowed_updates: allowedUpdates });
    return new Response(JSON.stringify({ ok: true, result: [{ update_id: 610 }] }));
  });
  assert.deepEqual(await telegram('getUpdates', { timeout: 5, allowed_updates: allowedUpdates }), [{ update_id: 610 }]);

  const unavailable = createTelegramClient(token, undefined, async url => { throw new Error(url); });
  await assert.rejects(unavailable('getMe'), error => {
    assert.match(error.message, /Telegram getMe/);
    assert.doesNotMatch(error.message, /fixtureToken/);
    return true;
  });

  const rejected = createTelegramClient(token, undefined, async () => new Response('Too large', { status: 413 }));
  await assert.rejects(rejected('sendMessage', { text: 'fixture' }), error => {
    assert.match(error.message, /HTTP 413/);
    assert.equal(error.permanent, true);
    return true;
  });
});

test('an explicit tracker override uses its workspace for job details and decisions', async t => {
  const original = process.env.CAREER_OPS_TRACKER;
  t.after(() => {
    if (original === undefined) delete process.env.CAREER_OPS_TRACKER;
    else process.env.CAREER_OPS_TRACKER = original;
  });
  const local = fixture(t);
  const external = fixture(t);
  local.addJob(1, { jd: 'Private local description' });
  external.addJob(1, { jd: 'External tracker description' });
  process.env.CAREER_OPS_TRACKER = join(external.root, 'data/applications.md');

  await local.review().handle(command('/review'));
  await local.review().handle(tap(button(card(local.calls), 'Platform Engineer · Acme · 4.5/5')));
  await local.review().handle(tap(button(card(local.calls), 'Job description')));
  assert.match(card(local.calls).text, /External tracker description/);
  assert.doesNotMatch(card(local.calls).text, /Private local description/);
  await local.review().handle(tap(button(card(local.calls), 'Shortlist')));
  assert.match(card(local.calls).text, /Shortlisted/);
  assert.equal(JSON.parse(readFileSync(join(external.root, 'data/telegram-review.json'), 'utf8')).chatId, chatId);
});

test('migrating the legacy tracker preserves a saved shortlist decision', async t => {
  const f = fixture(t);
  f.addJob(1);
  renameSync(join(f.root, 'data/applications.md'), join(f.root, 'applications.md'));
  const review = f.review();
  await review.handle(command('/review'));
  await review.handle(tap(button(card(f.calls), 'Platform Engineer · Acme · 4.5/5')));
  await review.handle(tap(button(card(f.calls), 'Shortlist')));
  renameSync(join(f.root, 'applications.md'), join(f.root, 'data/applications.md'));

  const restarted = f.review();
  await restarted.handle(command('/review'));
  await restarted.handle(tap(button(card(f.calls), 'Shortlisted')));
  assert.match(card(f.calls).text, /Shortlisted \(1\)/);
});

test('a permanently rejected reply does not block later taps and a confirmed idle poll resets the offset', async () => {
  const { runTelegramWorker } = await import('../telegram-review.mjs');
  const controller = new AbortController();
  const offsets = [];
  const rejected = Object.assign(new Error('Telegram rejected the reply'), { permanent: true });
  const handled = [];
  const warnings = [];
  const review = {
    notify: async () => {},
    handle: async ({ update_id }) => {
      handled.push(update_id);
      if (update_id === 90) throw rejected;
    },
  };
  const batches = [[{ update_id: 90 }, { update_id: 91 }], [], [{ update_id: 3 }]];
  const telegram = async (method, args) => {
    assert.equal(method, 'getUpdates');
    offsets.push(args.offset);
    if (batches.length) return batches.shift();
    controller.abort();
    return [];
  };
  await runTelegramWorker({ review, telegram, signal: controller.signal, warn: warning => warnings.push(warning) });
  assert.deepEqual(offsets, [undefined, 92, undefined, 4]);
  assert.deepEqual(handled, [90, 91, 3]);
  assert.deepEqual(warnings, ['Telegram rejected the reply']);
});

test('startup and an immediate review command share one inbox across a worker restart', async t => {
  const f = fixture(t);
  await f.review().handle(command('/start secret-pairing-code'));
  assert.equal(f.calls.length, 0);
  await f.review().handle(command('/start'));
  assert.match(card(f.calls).text, /Pending jobs \(0\)/);
  assert.match(card(f.calls).text, /No jobs to review/);
  f.addJob(1);
  await f.review().handle(command('/review'));
  assert.deepEqual(f.calls.map(call => call.method), ['sendMessage', 'editMessageText']);
  assert.match(card(f.calls).text, /Pending jobs \(1\)/);
});

test('Review jobs opens the inbox and a skipped job can be reopened after a restart', async t => {
  const f = fixture(t);
  const review = f.review();
  await review.notify();
  f.addJob(1);
  await review.notify();
  await review.handle(tap(button(card(f.calls), 'Review jobs')));
  assert.match(card(f.calls).text, /Pending jobs \(1\)/);
  await review.handle(tap(button(card(f.calls), 'Platform Engineer · Acme · 4.5/5')));
  await review.handle(tap(button(card(f.calls), 'Skip')));
  assert.match(card(f.calls).text, /Skipped/);
  await f.review().handle(tap(button(card(f.calls), 'Review jobs')));
  assert.match(card(f.calls).text, /Pending jobs \(0\)/);
  await f.review().handle(tap(button(card(f.calls), 'Skipped')));
  assert.match(card(f.calls).text, /Skipped \(1\)/);
  await f.review().handle(tap(button(card(f.calls), 'Platform Engineer · Acme · 4.5/5')));
  assert.match(card(f.calls).text, /Acme[\s\S]*Skipped/);
  assert.ok(!card(f.calls).reply_markup.inline_keyboard.flat().some(item => item.text === 'Shortlist' || item.text === 'Skip'));
});

test('the inbox pages forward and back without losing a pending match', async t => {
  const f = fixture(t);
  for (let n = 1; n <= 7; n++) f.addJob(n, { company: `Company ${n}` });
  const review = f.review();
  await review.handle(command('/review'));
  const initial = card(f.calls);
  assert.match(initial.text, /Page 1\/2/);
  button(initial, 'Platform Engineer · Company 7 · 4.5/5');
  await review.handle(tap(button(initial, 'Next ›')));
  assert.match(card(f.calls).text, /Page 2\/2/);
  button(card(f.calls), 'Platform Engineer · Company 1 · 4.5/5');
  await review.handle(tap(button(card(f.calls), '‹ Previous')));
  assert.deepEqual(card(f.calls).reply_markup, initial.reply_markup);
});

test('the description opens an archived PDF and displays a permanent Telegram rejection', async t => {
  const f = fixture(t);
  f.addJob(1, { jd: 'See jds/001-acme.pdf for the full archive (archive-posting.mjs --report=1).' });
  const document = join(f.root, 'jds/001-acme.pdf');
  writeFileSync(document, '%PDF-1.7 fixture');
  let reject = false;
  const review = createTelegramReview({ root: f.root, chatId, minScore: 4, telegram: async (method, args) => {
    f.calls.push({ method, args });
    if (method === 'sendDocument' && reject) throw Object.assign(new Error('PDF rejected'), { permanent: true });
    return { message_id: 100 };
  } });
  await review.handle(command('/review'));
  await review.handle(tap(button(card(f.calls), 'Platform Engineer · Acme · 4.5/5')));
  await review.handle(tap(button(card(f.calls), 'Job description')));
  const pdf = button(card(f.calls), 'Get archived PDF');
  await review.handle(tap(pdf));
  assert.deepEqual(f.calls.at(-1), { method: 'sendDocument', args: { chat_id: chatId, document: realpathSync(document) } });
  reject = true;
  await review.handle(tap(pdf));
  assert.match(card(f.calls).text, /could not send the archived PDF/i);
});

test('a Telegram rate limit leaves the alert eligible for retry', async t => {
  const f = fixture(t);
  let first = true;
  const review = createTelegramReview({ root: f.root, chatId, minScore: 4, telegram: async (method, args) => {
    if (first) {
      first = false;
      throw Object.assign(new Error('rate limited'), { retryAfter: 1 });
    }
    f.calls.push({ method, args });
    return { message_id: 100 };
  } });
  await review.notify();
  f.addJob(1);
  await assert.rejects(review.notify(), /rate limited/);
  await review.notify();
  await review.notify();
  assert.equal(f.calls.filter(call => call.method === 'sendMessage').length, 1);
});

test('pairing accepts an exact code in the owner chat and rejects ambiguous owners', async () => {
  const { findTelegramChatId } = await import('../telegram-review.mjs');
  const code = 'test-proof-123';
  const other = command(code, { chat: { id: 98765, type: 'private' }, from: { id: 98765 } });
  const ignored = [command(`unrelated ${code}`), command(code, { chat: { id: chatId, type: 'group' } })];
  const telegram = updates => async () => updates;
  await assert.rejects(findTelegramChatId(telegram(ignored), code), /No matching private message/);
  assert.equal(await findTelegramChatId(telegram([...ignored, command(` /start   ${code} `), command(code)]), code), chatId);
  await assert.rejects(findTelegramChatId(telegram([command(code), other]), code), /more than one private chat/);
});

test('a deleted command inbox is replaced once and subsequent commands reuse it', async t => {
  const f = fixture(t);
  let nextId = 100;
  const review = createTelegramReview({ root: f.root, chatId, minScore: 4, telegram: async (method, args) => {
    f.calls.push({ method, args });
    if (method === 'sendMessage') return { message_id: nextId++ };
    if (args.message_id === 100) throw Object.assign(new Error('message to edit not found'), { cannotEdit: true });
    throw Object.assign(new Error('message is not modified'), { unchanged: true });
  } });
  await review.handle(command('/start'));
  await review.handle(command('/review'));
  await review.handle(command('/review'));
  await review.handle(command('/review'));
  assert.deepEqual(f.calls.map(({ method, args }) => [method, args.message_id]), [
    ['sendMessage', undefined], ['editMessageText', 100], ['sendMessage', undefined],
    ['editMessageText', 101], ['editMessageText', 101],
  ]);
});
