#!/usr/bin/env node

import { parseArgs } from 'node:util';
import {
  checkOutreach, draftOutreach, readOutreachDraft, readOutreachHistory, recordOutreach, saveOutreachDraft,
} from './lib/outreach-history.mjs';
import { getCareerOpsRoot } from './path-resolver.mjs';

const usage = `Usage:
  node outreach-history.mjs list
  node outreach-history.mjs <check|draft> --tracker <row> --recipient <address-or-profile> --channel <email|linkedin> --purpose <slug>
  node outreach-history.mjs show-draft --id <uuid>
  node outreach-history.mjs save-draft --id <uuid>  # reads {"subject":"...","body":"..."} from stdin
  node outreach-history.mjs record --id <uuid> --status <sent|delivery-uncertain|replied|abandoned> --confirm

Mark a draft abandoned when you decide against sending it. For a delivery-uncertain entry,
first verify that the message was not sent. The original entry remains in the list.`;

const identityOptions = {
  tracker: { type: 'string' }, recipient: { type: 'string' }, channel: { type: 'string' }, purpose: { type: 'string' },
};
const idOption = { id: { type: 'string' } };

async function readDraftInput() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 128 * 1024) throw new Error('Draft input is too large.');
    chunks.push(chunk);
  }
  let draft;
  try {
    draft = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Error('Pass JSON containing subject and body on stdin.');
  }
  if (!draft || Array.isArray(draft) || typeof draft !== 'object') {
    throw new Error('Pass JSON containing subject and body on stdin.');
  }
  return draft;
}

const commands = {
  list: { options: {}, run: root => ({ entries: readOutreachHistory(root) }) },
  check: { options: identityOptions, run: checkOutreach },
  draft: { options: identityOptions, run: draftOutreach },
  'show-draft': { options: idOption, run: (root, { id }) => ({ draft: readOutreachDraft(root, id) }) },
  'save-draft': { options: idOption, run: async (root, { id }) => {
    const { subject, body } = await readDraftInput();
    return { draft: await saveOutreachDraft(root, { id, subject, body }) };
  } },
  record: {
    options: { id: { type: 'string' }, status: { type: 'string' }, confirm: { type: 'boolean' } },
    run: recordOutreach,
  },
};

try {
  const [command, ...args] = process.argv.slice(2);
  if (command === '--help' || command === '-h') {
    console.log(usage);
  } else {
    if (!Object.hasOwn(commands, command)) throw new Error(usage);
    const { options, run } = commands[command];
    const { values } = parseArgs({ args, options });
    console.log(JSON.stringify(await run(getCareerOpsRoot(), values)));
  }
} catch (error) {
  console.error(`outreach-history: ${error.message}`);
  process.exitCode = 1;
}
