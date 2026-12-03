import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as yaml from 'js-yaml';
import { findDuplicateCandidates, loadTrackerRows } from '../../precheck-duplicate.mjs';
import { resolveTrackerPath } from '../../path-resolver.mjs';
import { extractReqNumber, parseScore } from '../../tracker-parse.mjs';
import {
  containedReportTarget, loadCanonicalStates, pathIsInside, reportUrlTokenFromText,
  resolveCanonicalStateId, resolveWorkspaceRootFor,
} from '../../tracker-utils.mjs';
import { JD_HEADING_RE, NEXT_REPORT_SECTION_RE } from '../jd-archive-section.mjs';
import { machineSummaryStart } from '../machine-summary-section.mjs';

const states = loadCanonicalStates(fileURLToPath(new URL('../../templates/states.yml', import.meta.url)));
const archivePointer = /^See jds\/([^/\\\s()]+\.(?:md|pdf)) for the full archive(?: \(archive-posting\.mjs --report=(\d+)\))?\.?$/i;

function digest(value, length) {
  return createHash('sha256').update(value).digest('hex').slice(0, length);
}

function containedFile(directory, path) {
  if (!path || !pathIsInside(path, directory)) return null;
  try {
    const actual = realpathSync(path);
    return pathIsInside(actual, realpathSync(directory)) && statSync(actual).isFile() ? actual : null;
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) return null;
    throw error;
  }
}

function readDescription(markdown, summaryStart, root, reportName) {
  const heading = JD_HEADING_RE.exec(markdown);
  if (!heading || /\b(?:not archived|paraphrased)\b/i.test(heading[0])) return {};
  const start = heading.index + heading[0].length;
  const rest = markdown.slice(start);
  const next = summaryStart > start ? summaryStart - start : rest.search(NEXT_REPORT_SECTION_RE);
  const text = (next === -1 ? rest : rest.slice(0, next)).trim();
  const pointer = archivePointer.exec(text);
  if (!pointer) return { text };

  const [, filename, pointerNumber] = pointer;
  const reportNumber = Number(/^\d+(?=-)/.exec(reportName)?.[0]);
  if (!reportNumber || Number(/^\d+(?=-)/.exec(filename)?.[0]) !== reportNumber
      || (pointerNumber && Number(pointerNumber) !== reportNumber)) return {};
  const directory = join(root, 'jds');
  const capture = containedFile(directory, join(directory, filename));
  if (!capture) return {};
  return /\.pdf$/i.test(filename)
    ? { pdf: capture, signature: digest(readFileSync(capture), 32) }
    : { text: readFileSync(capture, 'utf8').trim() };
}

function summaryFor(markdown, start) {
  if (start < 0) return {};
  const body = markdown.slice(start).match(
    /^##[^\n]*\n+\x60{3}(?:yaml|yml|json)?[ \t]*\n([\s\S]*?)\n\x60{3}/i,
  )?.[1];
  if (!body) return {};
  try {
    const data = yaml.load(body);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

function postingUrl(row, markdown) {
  const header = markdown.split(/^##\s/m, 1)[0];
  try {
    const url = new URL(row.url || reportUrlTokenFromText(header));
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {
    return '';
  }
  return '';
}

export function readReviewJobs(root, minScore, savedJobs) {
  const tracker = resolveTrackerPath(root);
  const workspace = resolveWorkspaceRootFor(root);
  const directory = join(workspace, 'reports');
  const rows = (loadTrackerRows(tracker) ?? []).map(row => {
    const target = containedReportTarget(row.report, workspace);
    const report = containedFile(directory, target);
    if (!report) return row;
    const markdown = readFileSync(report, 'utf8').replace(/\r\n/g, '\n');
    return { ...row, url: postingUrl(row, markdown), markdown, reportName: basename(target) };
  });

  const jobs = new Map();
  for (const row of [...rows].sort((a, b) => b.num - a.num)) {
    const score = parseScore(row.score) || null;
    if (!row.markdown) continue;
    const id = digest(row.reportName, 24);
    if (jobs.has(id)) continue;
    const eligible = Number.isFinite(score) && score >= minScore && score <= 5
      && resolveCanonicalStateId(row.status, states) === 'evaluated';
    if (!eligible && !savedJobs[id]?.decision) continue;

    // A repost can leave several dates in Notes. Use the most recent one.
    const postedDate = Array.from(
      (row.notes ?? '').matchAll(/(?:^|[;|])[ \t]*posted(?::[ \t]*|[ \t]+)(20\d{2}-\d{2}-\d{2})\b/gim),
      match => match[1],
    ).sort().at(-1) ?? '';
    const entry = { id, eligible, title: row.role, company: row.company, score, postedDate };
    jobs.set(id, {
      ...entry,
      open() {
        const summaryStart = machineSummaryStart(row.markdown);
        const summary = summaryFor(row.markdown, summaryStart);
        const description = readDescription(row.markdown, summaryStart, workspace, row.reportName);
        const matches = findDuplicateCandidates(rows, {
          company: row.company, title: row.role, req: extractReqNumber(row.notes), url: row.url,
        }).filter(match => match.num !== row.num || match.previousApplication);
        // Hash the snapshot without serializing unchecked YAML.
        const version = digest(JSON.stringify([row.raw, row.markdown, description.text, description.signature, matches]), 16);
        return {
          ...entry, version, summary, description, matches, status: row.status, url: row.url,
          location: typeof summary.posting_location === 'string' ? summary.posting_location : row.location,
          pay: typeof summary.advertised_comp === 'string' ? summary.advertised_comp : '',
        };
      },
    });
  }
  return jobs;
}
