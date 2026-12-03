import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { resolveWorkspaceRootFor, userFileWriteTarget, writeFileAtomic } from '../../tracker-utils.mjs';
import { acquireDirLock, releaseOrWarn } from '../dir-lock.mjs';
import { readReviewJobs } from './jobs.mjs';

const decisions = { shortlist: 'Shortlisted', skip: 'Skipped' };
const folders = { pending: 'Pending jobs', shortlist: 'Shortlisted', skip: 'Skipped' };
const menu = { text: 'Review jobs', callback_data: 'menu' };
const sections = { job: 'Overview', fit: 'Fit & gaps', jd: 'Job description', history: 'Application history' };
const MENU_REFRESH_MS = 15_000;
const JOB_LIST_TEXT_LIMIT = 3600; // Leave room for headings and the welcome guide.
const JOBS_PER_PAGE = 6;

function readState(path, chatId) {
  let data;
  try {
    data = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { version: 1, chatId, initialized: false, jobs: {} };
  }
  if (data?.version !== 1 || data.chatId !== chatId || typeof data.initialized !== 'boolean'
      || !data.jobs || typeof data.jobs !== 'object' || Array.isArray(data.jobs)) {
    throw new Error('Invalid Telegram review state or a different private chat owns it.');
  }
  return data;
}

function clip(value, max) {
  const chars = [...String(value ?? '').trim()];
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 1).join('')}…`;
}

function pages(value, size = 1500) {
  const chars = [...value];
  const chunks = [];
  for (let start = 0; start < chars.length;) {
    let end = Math.min(chars.length, start + size);
    if (end < chars.length) {
      const lineBreak = chars.lastIndexOf('\n', end - 1);
      if (lineBreak > start + size / 2) end = lineBreak + 1;
    }
    chunks.push(chars.slice(start, end).join(''));
    start = end;
  }
  return chunks.length ? chunks : [''];
}

function paging(page, total, callback) {
  if (total <= 1) return [];
  const buttons = [];
  if (page > 0) buttons.push({ text: '‹ Previous', callback_data: callback(page - 1) });
  if (page + 1 < total) buttons.push({ text: 'Next ›', callback_data: callback(page + 1) });
  return buttons.length ? [buttons] : [];
}

function lines(values) {
  return Array.isArray(values) ? values.filter(value => typeof value === 'string').map(value => `• ${value}`) : [];
}

function jobText(job, section) {
  const s = job.summary;
  switch (section) {
    case 'fit': {
      const blocks = [
        ['Strengths', lines(s.top_strengths)], ['Hard stops', lines(s.hard_stops)],
        ['Gaps', lines(s.soft_gaps)], ['To verify', lines(s.confidence_gaps)],
        ['Requirements', Array.isArray(s.requirement_importance) ? s.requirement_importance
          .filter(item => typeof item?.requirement === 'string')
          .map(item => `• ${item.requirement} (${clip(item.importance, 32) || 'unrated'}, ${clip(item.match, 32) || 'unknown match'})`) : []],
      ];
      return blocks.filter(([, items]) => items.length).map(([title, items]) => [title, ...items].join('\n')).join('\n\n')
        || 'No structured fit evidence in this evaluation.';
    }
    case 'jd':
      return job.description.text || (job.description.pdf ? 'The archived description is available as a PDF.' : 'No archived description available.');
    case 'history':
      return job.matches.map(match => [
        `#${match.num} · ${match.company} · ${match.role}`,
        `${match.status} · ${match.certainty === 'confirmed' ? 'Confirmed' : 'Possible'} match · ${match.detail}`,
      ].join('\n')).join('\n\n') || 'No matching application history in the tracker.';
    default:
      return [
        `Fit score: ${job.score === null ? 'Unknown' : `${job.score}/5`}`,
        `Posted: ${job.postedDate || 'Unknown'}`,
        `Location: ${clip(job.location, 240) || 'Unknown'}`,
        `Advertised pay: ${clip(job.pay, 240) || 'Unknown'}`,
        ...(job.eligible || !job.status ? [] : [`Tracker status: ${clip(job.status, 120)}`]),
        ...(typeof s.final_decision === 'string' && s.final_decision.trim() ? [`Evaluation: ${clip(s.final_decision, 240)}`] : []),
        ...(typeof s.legitimacy_tier === 'string' ? [`Legitimacy: ${clip(s.legitimacy_tier, 120)}`] : []),
        ...(typeof s.risk_level === 'string' ? [`Risk: ${clip(s.risk_level, 120)}`] : []),
        ...(job.matches.some(match => match.previousApplication)
          ? ['A matching tracker entry has a previous application. Check Application history.'] : []),
      ].join('\n');
  }
}

function jobCard(job, saved, section = 'job', requestedPage = 0, notice = '') {
  const command = (name, page = 0) => `${name}:${job.id}:${job.version}:${page}`;
  const sectionButton = id => ({ text: sections[id], callback_data: command(id) });
  const content = pages(jobText(job, section));
  const page = Math.min(requestedPage, content.length - 1);
  const buttons = paging(page, content.length, next => command(section, next));
  if (section === 'job') {
    const history = [sectionButton('history')];
    if (job.url) history.push({ text: 'Original posting', url: job.url });
    buttons.push([sectionButton('fit'), sectionButton('jd')], history);
  }
  if (section === 'jd' && job.description.pdf) {
    buttons.push([{ text: 'Get archived PDF', callback_data: command('pdf') }]);
  }
  if (!saved?.decision) {
    buttons.push([
      { text: 'Shortlist', callback_data: command('shortlist') },
      { text: 'Skip', callback_data: command('skip') },
    ]);
  }
  return {
    text: [
      clip(`${job.title} · ${job.company}`, 1800),
      saved?.decision ? decisions[saved.decision] : '',
      notice,
      section === 'job' ? '' : `${sections[section]}${content.length > 1 ? ` (${page + 1}/${content.length})` : ''}`,
      content[page],
    ].filter(Boolean).join('\n\n'),
    buttons: [...buttons, section === 'job' ? [menu] : [sectionButton('job'), menu]],
  };
}

function jobListPages(list) {
  const listPages = [[]];
  let current = listPages[0];
  let pageLength = 0;
  for (const job of list) {
    const score = job.score === null ? 'Score unavailable' : `${job.score}/5`;
    const posted = job.postedDate ? `Posted ${job.postedDate}` : 'Posting date unavailable';
    const details = `\n${clip(job.company, JOB_LIST_TEXT_LIMIT / 2)} · ${score} · ${posted}`;
    const text = clip(job.title, JOB_LIST_TEXT_LIMIT - [...details].length - 5) + details;
    const length = [...text].length + 5; // List number and paragraph separator.
    if (current.length >= JOBS_PER_PAGE || pageLength + length > JOB_LIST_TEXT_LIMIT) {
      current = [];
      listPages.push(current);
      pageLength = 0;
    }
    current.push({ job, text });
    pageLength += length;
  }
  return listPages;
}

function menuCard(jobs, state, folder = 'pending', requestedPage = 0) {
  const list = [...jobs.values()]
    .filter(job => (state.jobs[job.id]?.decision || 'pending') === folder)
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
  const listPages = jobListPages(list);
  const total = listPages.length;
  const page = Math.min(requestedPage, total - 1);
  const entries = listPages[page];
  const buttons = entries.map(({ job }, index) => ({ text: `Open ${index + 1}`, callback_data: `open:${job.id}` }));
  const text = entries.map((entry, index) => `${index + 1}. ${entry.text}`).join('\n\n');
  return {
    text: `${folders[folder]} (${list.length})${total > 1 ? ` · Page ${page + 1}/${total}` : ''}`
      + (list.length ? `\n\n${text}` : folder === 'pending' ? '\n\nNo jobs to review.' : '\n\nNo jobs here yet.'),
    buttons: [
      ...[buttons.slice(0, 3), buttons.slice(3)].filter(row => row.length),
      ...paging(page, total, next => `list:${folder}:${next}`),
      Object.entries(folders).filter(([key]) => key !== folder)
        .map(([key, text]) => ({ text, callback_data: `list:${key}:0` })),
    ],
  };
}

export function createTelegramReview({ root, chatId, minScore, telegram }) {
  const stateFile = userFileWriteTarget(join(resolveWorkspaceRootFor(root), 'data', 'telegram-review.json'));
  const save = state => writeFileAtomic(stateFile, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  const allowed = (chat, user) => chat?.type === 'private' && chat.id === chatId && user?.id === chatId && !user.is_bot;

  async function transaction(run) {
    mkdirSync(dirname(stateFile), { recursive: true });
    const lock = await acquireDirLock(`${stateFile}.lock`, { timeoutMs: 10_000, retryMs: 50, staleMs: 60_000 });
    try {
      const state = readState(stateFile, chatId);
      return await run(readReviewJobs(root, minScore, state.jobs), state);
    } finally {
      releaseOrWarn(lock);
    }
  }

  async function show({ text, buttons }, messageId) {
    const payload = {
      chat_id: chatId, text, link_preview_options: { is_disabled: true },
      reply_markup: { inline_keyboard: buttons },
    };
    if (!messageId) return telegram('sendMessage', payload);
    try {
      return await telegram('editMessageText', { ...payload, message_id: messageId });
    } catch (error) {
      if (error.cannotEdit) return telegram('sendMessage', payload);
      if (!error.unchanged) throw error;
    }
  }

  return {
    async notify() {
      await transaction(async (jobs, state) => {
        if (!state.initialized) {
          for (const job of jobs.values()) state.jobs[job.id] ??= {};
          state.initialized = true;
          save(state);
          return;
        }
        const job = [...jobs.values()].reverse().find(candidate => candidate.eligible && !state.jobs[candidate.id]);
        if (!job) return;
        const screen = jobCard(job.open());
        // Save the attempt before sending. After an ambiguous delivery the job
        // is still in the inbox, and a restart cannot send a second alert.
        state.jobs[job.id] = {};
        save(state);
        try {
          await show(screen);
        } catch (error) {
          if (error.retryAfter !== undefined) {
            delete state.jobs[job.id];
            save(state);
          }
          throw error;
        }
      });
    },

    async handle(update) {
      const message = update.message;
      const command = /^\/(start|review|help)(?:@\w+)?\s*$/i.exec(message?.text ?? '')?.[1].toLowerCase();
      if (command && allowed(message?.chat, message?.from)) {
        return transaction(async (jobs, state) => {
          // Coalesce commands arriving together while keeping a fresh reply
          // visible at the bottom of the chat on a later visit.
          const now = Date.now();
          const last = state.commandMenu;
          const recent = last?.sentAt <= now && now - last.sentAt < MENU_REFRESH_MS ? last.id : undefined;
          const card = menuCard(jobs, state);
          if (command !== 'review') {
            card.text = [
              'Career Ops job review',
              `I alert you when a new job evaluation scores ${minScore}/5 or higher. Open a job to see fit, the description, and application history.`,
              'Tap Shortlist or Skip to save your decision. Use /review to return to the list.',
              card.text,
            ].join('\n\n');
          }
          const result = await show(card, recent);
          if (Number.isSafeInteger(result?.message_id) && result.message_id !== recent) {
            state.commandMenu = { id: result.message_id, sentAt: now };
            save(state);
          }
        });
      }
      const query = update.callback_query;
      if (!allowed(query?.message?.chat, query?.from)) return;
      await telegram('answerCallbackQuery', { callback_query_id: query.id }).catch(error => {
        if (!error.expiredCallback) throw error;
      });
      await transaction(async (jobs, state) => {
        const messageId = query.message.message_id;
        if (query.data === 'menu') return show(menuCard(jobs, state), messageId);
        const list = /^list:(pending|shortlist|skip):(\d{1,6})$/.exec(query.data);
        if (list) return show(menuCard(jobs, state, list[1], Number(list[2])), messageId);
        const open = /^open:([a-f\d]{24})$/.exec(query.data);
        const match = /^(job|fit|jd|history|pdf|shortlist|skip):([a-f\d]{24}):([a-f\d]{16}):(\d{1,6})$/.exec(query.data);
        if (!open && !match) return;
        const id = open?.[1] ?? match[2];
        const job = jobs.get(id)?.open();
        if (!job) return show({ text: 'This job is no longer in the review queue.', buttons: [[menu]] }, messageId);
        if (open) return show(jobCard(job, state.jobs[id]), messageId);
        const [, action, , version, page] = match;
        if (job.version !== version) {
          return show(jobCard(job, state.jobs[id], 'job', 0, 'The evaluation changed. Review the latest details.'), messageId);
        }
        if (action === 'pdf') {
          if (job.description.pdf) {
            try {
              return await telegram('sendDocument', { chat_id: chatId, document: job.description.pdf });
            } catch (error) {
              if (!error.permanent) throw error;
              return show(jobCard(job, state.jobs[id], 'jd', 0, 'Telegram could not send the archived PDF.'), messageId);
            }
          }
          return;
        }
        if (Object.hasOwn(decisions, action)) {
          const record = state.jobs[id] ??= {};
          if (!record.decision) {
            record.decision = action;
            record.decidedAt = new Date().toISOString();
            save(state);
          }
          return show(jobCard(job, record), messageId);
        }
        return show(jobCard(job, state.jobs[id], action, Number(page)), messageId);
      });
    },
  };
}
