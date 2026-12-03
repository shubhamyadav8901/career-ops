#!/usr/bin/env node
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { getCareerOpsRoot } from './path-resolver.mjs';
import { resolveWorkspaceRootFor } from './tracker-utils.mjs';
import { acquireDirLock, releaseOrWarn } from './lib/dir-lock.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { createTelegramReview } from './lib/telegram-review/review.mjs';
import { createTelegramClient } from './lib/telegram-review/telegram.mjs';

const usage = `Usage:
  node telegram-review.mjs
  node telegram-review.mjs --find-chat-id <pairing-code>

Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in the environment.
TELEGRAM_MIN_SCORE sets the fit cutoff out of 5 (default 4).`;

const reviewCommands = [
  { command: 'start', description: 'Welcome and quick guide' },
  { command: 'review', description: 'Browse jobs and review decisions' },
  { command: 'help', description: 'Learn how to use the bot' },
];

async function syncReviewCommands(telegram, chatId) {
  const scope = { type: 'chat', chat_id: chatId };
  const current = await telegram('getMyCommands', { scope });
  const matches = current.length === reviewCommands.length && reviewCommands.every(
    (entry, index) => entry.command === current[index].command && entry.description === current[index].description,
  );
  if (!matches) await telegram('setMyCommands', { scope, commands: reviewCommands });
}

export async function runTelegramWorker({ review, telegram, chatId, signal, warn = console.error }) {
  let nextCommandSync = 0;
  let offset;
  while (!signal.aborted) {
    try {
      if (Date.now() >= nextCommandSync) {
        try {
          await syncReviewCommands(telegram, chatId);
          nextCommandSync = Infinity;
        } catch (error) {
          if (error.fatal || signal.aborted) throw error;
          warn(error.message);
          nextCommandSync = error.permanent ? Infinity : Date.now() + (error.retryAfter ?? 30) * 1000;
        }
      }
      await review.notify();
      const updates = await telegram('getUpdates', { offset, timeout: 5, allowed_updates: ['message', 'callback_query'] });
      // A successful empty poll confirms previous updates. Drop the offset so
      // Telegram can choose a new starting ID after a long idle period.
      if (!updates.length) offset = undefined;
      for (const update of updates) {
        if (signal.aborted) break;
        try {
          await review.handle(update);
        } catch (error) {
          if (!error.permanent) throw error;
          warn(error.message);
        }
        offset = update.update_id + 1;
      }
    } catch (error) {
      if (signal.aborted) break;
      if (error.fatal) throw error;
      warn(error.message);
      const interval = Math.min((error.retryAfter ?? 5) * 1000, 2_147_483_647);
      await delay(interval, undefined, { signal }).catch(waitError => {
        if (!signal.aborted) throw waitError;
      });
    }
  }
}

export async function findTelegramChatId(telegram, code) {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(code ?? '')) {
    throw new Error('Use a fresh random pairing code (8 to 64 letters, numbers, underscores or hyphens).');
  }
  const updates = await telegram('getUpdates', { allowed_updates: ['message', 'callback_query'] });
  const chats = new Set();
  for (const { message } of updates) {
    if (message?.chat?.type !== 'private' || !Number.isSafeInteger(message.from?.id)
        || message.from.id < 1 || message.from.id !== message.chat.id || message.from.is_bot) continue;
    const text = message.text?.trim();
    const supplied = text?.replace(/^\/start(?:@\w+)?\s+/i, '');
    if (supplied === code) chats.add(message.chat.id);
  }
  if (!chats.size) throw new Error('No matching private message found. Send the pairing code to your bot and try again.');
  if (chats.size > 1) throw new Error('The pairing code was sent by more than one private chat. Generate a fresh code.');
  return chats.values().next().value;
}

async function main(args, env) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(usage);
    return;
  }
  const controller = new AbortController();
  const stop = () => controller.abort();
  const telegram = createTelegramClient(env.TELEGRAM_BOT_TOKEN, controller.signal);
  if (args[0] === '--find-chat-id' && args.length === 2) {
    console.log(await findTelegramChatId(telegram, args[1]));
    return;
  }
  if (args.length) throw new Error(usage);
  const chatId = Number(env.TELEGRAM_CHAT_ID);
  if (!Number.isSafeInteger(chatId) || chatId < 1) throw new Error('Set TELEGRAM_CHAT_ID to your private Telegram chat ID.');
  const minScore = Number(env.TELEGRAM_MIN_SCORE?.trim() || '4');
  if (!Number.isFinite(minScore) || minScore <= 0 || minScore > 5) {
    throw new Error('TELEGRAM_MIN_SCORE must be greater than 0 and no greater than 5.');
  }
  const root = getCareerOpsRoot();
  const data = join(resolveWorkspaceRootFor(root), 'data');
  mkdirSync(data, { recursive: true });
  const lock = await acquireDirLock(join(data, '.telegram-review-worker.lock'), {
    timeoutMs: 1000, retryMs: 50, staleMs: 60_000,
  });
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    await telegram('getMe');
    console.log(`Telegram job review running with a minimum score of ${minScore}/5.`);
    await runTelegramWorker({ review: createTelegramReview({ root, chatId, minScore, telegram }), telegram, chatId, signal: controller.signal });
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    releaseOrWarn(lock);
  }
}

if (isMainModule(import.meta.url)) {
  try {
    await main(process.argv.slice(2), process.env);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
