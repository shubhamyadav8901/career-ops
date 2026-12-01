import { openAsBlob } from 'node:fs';
import { basename } from 'node:path';

export function createTelegramClient(token, signal, fetchImpl = fetch) {
  if (!/^\d+:[A-Za-z\d_-]+$/.test(token ?? '')) throw new Error('Set TELEGRAM_BOT_TOKEN to the token from BotFather.');

  return async (method, args = {}) => {
    let body;
    let headers;
    if (method === 'sendDocument') {
      body = new FormData();
      body.set('chat_id', String(args.chat_id));
      body.set('document', await openAsBlob(args.document, { type: 'application/pdf' }), basename(args.document));
    } else {
      body = JSON.stringify(args);
      headers = { 'content-type': 'application/json' };
    }
    const timeout = AbortSignal.timeout(((args.timeout ?? 0) + (method === 'sendDocument' ? 60 : 12)) * 1000);
    let response;
    try {
      response = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST', body, headers, redirect: 'error',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch {
      // Network errors can include the request URL, which contains the token.
      throw new Error(`Telegram ${method} did not return a readable response.`);
    }
    const data = await response.json().catch(() => null);
    if (response.ok && data?.ok) return data.result;
    const status = response.ok ? Number(data?.error_code) : response.status;
    const error = new Error(`Telegram ${method} failed (HTTP ${Number.isInteger(status) ? status : 'unknown'}).`);
    const detail = typeof data?.description === 'string' ? data.description : '';
    if (status === 429) {
      const seconds = data?.parameters?.retry_after;
      error.retryAfter = Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 5;
    }
    error.expiredCallback = status === 400 && method === 'answerCallbackQuery'
      && /query is too old|query.?id is invalid/i.test(detail);
    error.unchanged = status === 400 && method === 'editMessageText' && /message is not modified/i.test(detail);
    error.cannotEdit = status === 400 && method === 'editMessageText'
      && /message (?:to edit not found|can.t be edited)/i.test(detail);
    error.permanent = [400, 403, 413].includes(status);
    error.fatal = status === 401 || status === 404 || (status === 409 && method === 'getUpdates');
    throw error;
  };
}
