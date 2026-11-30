import { createHash, randomUUID } from 'node:crypto';
import { accessSync, constants, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { resolveTrackerPath } from '../path-resolver.mjs';
import { loadTrackerRows, normalizeRequisitionId } from '../precheck-duplicate.mjs';
import { extractReqNumber, firstLinkTarget, normalizeTextKey } from '../tracker-parse.mjs';
import { normalizeCompany, userFileWriteTarget, writeFileAtomic } from '../tracker-utils.mjs';
import { normalizeUrl, providerPostingKey } from '../url-key.mjs';
import { acquireDirLock, releaseOrWarn } from './dir-lock.mjs';

const UUID = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const EMAIL = /^[a-z\d.!#$%&'*+/=?^_`{|}~-]+@[a-z\d](?:[a-z\d-]*[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]*[a-z\d])?)+$/i;
const STATUS_TIMES = {
  drafted: 'draftedAt', 'delivery-uncertain': 'deliveryUncertainAt', sent: 'sentAt', replied: 'repliedAt', abandoned: 'abandonedAt',
};
const TRANSITIONS = {
  drafted: ['delivery-uncertain', 'sent', 'abandoned'],
  'delivery-uncertain': ['sent', 'replied', 'abandoned'],
  sent: ['replied'],
  replied: [],
  abandoned: [],
};
const FIELDS = new Set(['id', 'tracker', 'openingKey', 'openingEvidence', 'channel', 'recipient', 'purpose', 'status', 'updatedAt', ...Object.values(STATUS_TIMES)]);
const OPENING_KEYS = ['provider', 'req', 'report', 'row'];
const HASH = /^[\da-f]{64}$/;

export function availableOutreachStatuses(status) {
  return Object.hasOwn(TRANSITIONS, status) ? [...TRANSITIONS[status]] : [];
}

function historyPath(root) {
  return join(root, 'data', 'outreach-history.json');
}

function draftPath(root, id) {
  if (typeof id !== 'string' || !UUID.test(id)) throw new Error('Give a valid outreach record ID.');
  return join(root, 'data', 'outreach-drafts', `${id}.json`);
}

function normalizeDraft({ subject, body }) {
  if (typeof subject !== 'string' || subject.length > 200 || /[\r\n\0]/.test(subject)) {
    throw new Error('Use a single-line subject of up to 200 characters.');
  }
  if (typeof body !== 'string' || !body.trim() || body.length > 20_000 || body.includes('\0')) {
    throw new Error('Enter a message of up to 20,000 characters.');
  }
  return { subject, body };
}

function readDraft(path) {
  let text;
  try {
    if (!lstatSync(dirname(path)).isDirectory() || !lstatSync(path).isFile()) {
      throw new Error('Outreach drafts must be regular files in the outreach drafts directory.');
    }
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    const draft = JSON.parse(text);
    if (!draft || Object.keys(draft).length !== 2) throw new Error('Unexpected draft fields');
    return normalizeDraft(draft);
  } catch {
    // JSON parser errors can include the private text.
    throw new Error('The saved outreach draft is malformed.');
  }
}

function emailRecipient(value) {
  if (value.length <= 254 && EMAIL.test(value)) return value.toLowerCase();
  throw new Error('Give one email address as the recipient.');
}

function linkedinRecipient(value) {
  try {
    const url = new URL(value);
    const path = decodeURIComponent(url.pathname);
    const profile = path.match(/^\/in\/([\p{L}\p{M}\d_-]{1,100})\/?$/u);
    if (url.protocol === 'https:' && /^(?:(?:www|[a-z]{2,3})\.)?linkedin\.com$/.test(url.hostname)
      && !url.username && !url.password && !url.port && profile) {
      return `https://www.linkedin.com/in/${encodeURIComponent(profile[1].normalize('NFC').toLowerCase())}`;
    }
  } catch {
    // An invalid or malformed URL is not a recipient.
  }
  throw new Error('Give an HTTPS LinkedIn profile URL as the recipient.');
}

function normalizeInput({ tracker, recipient, channel, purpose }) {
  const trackerId = Number(tracker);
  if (!/^\d+$/.test(String(tracker)) || !Number.isSafeInteger(trackerId) || trackerId < 1) {
    throw new Error('Give a positive tracker row number.');
  }
  if (channel !== 'email' && channel !== 'linkedin') throw new Error('Channel must be email or linkedin.');
  const purposeKey = String(purpose ?? '').trim().toLowerCase();
  if (!/^[a-z\d]+(?:-[a-z\d]+)*$/.test(purposeKey) || purposeKey.length > 64) {
    throw new Error('Give a short purpose such as intro or follow-up-1.');
  }
  const destination = String(recipient ?? '').trim();
  return {
    tracker: trackerId,
    recipient: channel === 'email' ? emailRecipient(destination) : linkedinRecipient(destination),
    channel,
    purpose: purposeKey,
  };
}

function inputKey({ tracker, recipient, channel, purpose }) {
  return JSON.stringify([tracker, recipient, channel, purpose]);
}

function openingEvidence(root, tracker) {
  const rows = loadTrackerRows(resolveTrackerPath(root));
  const matches = rows?.filter(row => row.num === tracker);
  if (matches?.length !== 1) throw new Error(`Tracker row #${tracker} was not found or is ambiguous.`);
  const [row] = matches;
  // A generic careers URL might point to multiple openings.
  const provider = providerPostingKey(row.url);
  const req = normalizeRequisitionId(extractReqNumber(row.notes));
  const company = normalizeCompany(row.company);
  const report = firstLinkTarget(row.report)?.replace(/^(?:\.{1,2}\/)+/, '');
  const identities = {
    provider: provider ? ['provider', provider] : null,
    providerSource: provider ? ['providerSource', provider.split(':', 1)[0]] : null,
    req: company && req ? ['req', company, req] : null,
    report: report ? ['report', report] : null,
    row: ['row', tracker, row.date, company, normalizeTextKey(row.role, ' '), normalizeUrl(row.url)],
  };
  // Retain fallback evidence so later additions to Notes do not change the
  // opening, without duplicating a posting URL or report path in history.
  return Object.fromEntries(Object.entries(identities)
    .filter(([, identity]) => identity)
    .map(([kind, identity]) => [kind, createHash('sha256').update(JSON.stringify(identity)).digest('hex')]));
}

function strongestOpeningKey(evidence) {
  return OPENING_KEYS.map(key => evidence[key]).find(Boolean);
}

function matchesOpening(entry, current) {
  const previous = entry.openingEvidence;
  if (!previous) return OPENING_KEYS.some(kind => current[kind] === entry.openingKey);
  if (previous.provider && previous.provider === current.provider) return true;
  if (previous.req && current.req) return previous.req === current.req;
  // IDs in different provider namespaces need corroboration from the report.
  if (previous.provider && current.provider
    && (!previous.providerSource || previous.providerSource === current.providerSource)) return false;
  if (previous.report && current.report) return previous.report === current.report;
  return previous.row === current.row;
}

function identityKey({ openingKey, recipient, channel, purpose }) {
  return JSON.stringify([openingKey, recipient, channel, purpose]);
}

function validTimestamp(value) {
  if (typeof value !== 'string') return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

function validEntry(entry) {
  if (!entry || Object.keys(entry).some(key => !FIELDS.has(key)) || typeof entry.id !== 'string' || !UUID.test(entry.id)
    || !Object.hasOwn(STATUS_TIMES, entry.status)) return false;
  if (typeof entry.openingKey !== 'string' || !HASH.test(entry.openingKey)
    || inputKey(normalizeInput(entry)) !== inputKey(entry)) return false;
  if (Object.hasOwn(entry, 'openingEvidence')) {
    const evidence = entry.openingEvidence;
    if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence) || !Object.hasOwn(evidence, 'row')
      || Object.entries(evidence).some(([key, hash]) => (key !== 'providerSource' && !OPENING_KEYS.includes(key))
        || typeof hash !== 'string' || !HASH.test(hash))
      || strongestOpeningKey(evidence) !== entry.openingKey) return false;
  }
  const timeFields = Object.values(STATUS_TIMES).filter(field => Object.hasOwn(entry, field));
  const lastField = timeFields.at(-1);
  if (timeFields[0] !== 'draftedAt' || lastField !== STATUS_TIMES[entry.status] || entry.updatedAt !== entry[lastField]) return false;
  const times = timeFields.map(field => entry[field]);
  if (times.some((time, i) => !validTimestamp(time) || (i > 0 && time < times[i - 1]))) return false;
  if (entry.status === 'abandoned') return !entry.sentAt && !entry.repliedAt;
  return entry.status !== 'replied' || Boolean(entry.sentAt || entry.deliveryUncertainAt);
}

function readHistory(path) {
  let raw;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { version: 1, entries: [] };
    throw error;
  }
  try {
    const history = JSON.parse(raw);
    if (history?.version !== 1 || !Array.isArray(history.entries) || Object.keys(history).length !== 2) {
      throw new Error('Unsupported history schema');
    }
    const ids = new Set();
    const keys = new Set();
    for (const entry of history.entries) {
      if (!validEntry(entry)) throw new Error('Invalid history entry');
      const key = identityKey(entry);
      if (ids.has(entry.id) || (entry.status !== 'abandoned' && keys.has(key))) throw new Error('Duplicate history entry');
      ids.add(entry.id);
      if (entry.status !== 'abandoned') keys.add(key);
    }
    return history;
  } catch (error) {
    const reason = error instanceof SyntaxError ? 'Malformed JSON' : error.message;
    throw new Error(`Cannot read outreach history at ${path}: ${reason}`);
  }
}

export function readOutreachHistory(root) {
  return readHistory(historyPath(root)).entries;
}

function findEntry(entries, identity) {
  return entries.find(entry => entry.status !== 'abandoned' && entry.recipient === identity.recipient
    && entry.channel === identity.channel && entry.purpose === identity.purpose
    && matchesOpening(entry, identity.openingEvidence)) ?? null;
}

function requireOutreachEntry(entries, id) {
  const entry = entries.find(candidate => candidate.id === id);
  if (!entry) throw new Error('Outreach record was not found.');
  return entry;
}

export function checkOutreach(root, input) {
  const identity = normalizeInput(input);
  identity.openingEvidence = openingEvidence(root, identity.tracker);
  const entry = findEntry(readOutreachHistory(root), identity);
  return { duplicate: entry !== null, entry };
}

export function readOutreachDraft(root, id) {
  const path = draftPath(root, id);
  requireOutreachEntry(readOutreachHistory(root), id);
  return readDraft(path);
}

async function updateHistory(root, update) {
  const path = userFileWriteTarget(historyPath(root));
  mkdirSync(dirname(path), { recursive: true });
  const lock = await acquireDirLock(`${path}.lock`, { timeoutMs: 10_000, retryMs: 50, staleMs: 10 * 60_000 });
  try {
    const history = readHistory(path);
    const { write, result } = update(history.entries);
    if (write) {
      try {
        accessSync(path, constants.W_OK);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      writeFileAtomic(path, `${JSON.stringify(history, null, 2)}\n`, { mode: 0o600 });
    }
    return result;
  } finally {
    releaseOrWarn(lock);
  }
}

export function draftOutreach(root, input) {
  const identity = normalizeInput(input);
  return updateHistory(root, entries => {
    identity.openingEvidence = openingEvidence(root, identity.tracker);
    const existing = findEntry(entries, identity);
    if (existing) return { write: false, result: { created: false, entry: existing } };
    const now = new Date().toISOString();
    const entry = { id: randomUUID(), ...identity, openingKey: strongestOpeningKey(identity.openingEvidence),
      status: 'drafted', draftedAt: now, updatedAt: now };
    entries.push(entry);
    return { write: true, result: { created: true, entry } };
  });
}

export function saveOutreachDraft(root, { id, subject, body }) {
  const path = draftPath(root, id);
  const draft = normalizeDraft({ subject, body });
  return updateHistory(root, entries => {
    if (requireOutreachEntry(entries, id).status !== 'drafted') {
      throw new Error('You can only edit a draft before recording an outreach outcome.');
    }
    // Share the history lock so that a concurrent outcome blocks further edits.
    readDraft(path);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileAtomic(path, `${JSON.stringify(draft, null, 2)}\n`, { mode: 0o600 });
    return { write: false, result: draft };
  });
}

export function recordOutreach(root, { id, status, confirm }) {
  if (confirm !== true) throw new Error('Use --confirm after verifying the outreach status yourself.');
  if (!UUID.test(id)) throw new Error('Give a valid outreach record ID.');
  if (status === 'drafted' || !Object.hasOwn(STATUS_TIMES, status)) {
    throw new Error('Status must be sent, delivery-uncertain, replied, or abandoned.');
  }
  return updateHistory(root, entries => {
    const entry = requireOutreachEntry(entries, id);
    const timestampField = STATUS_TIMES[status];
    if (entry[timestampField]) return { write: false, result: { changed: false, entry } };
    if (!availableOutreachStatuses(entry.status).includes(status)) {
      throw new Error(`Cannot change outreach from ${entry.status} to ${status}.`);
    }
    const now = new Date(Math.max(Date.now(), Date.parse(entry.updatedAt))).toISOString();
    entry.status = status;
    entry.updatedAt = now;
    entry[timestampField] = now;
    return { write: true, result: { changed: true, entry } };
  });
}
