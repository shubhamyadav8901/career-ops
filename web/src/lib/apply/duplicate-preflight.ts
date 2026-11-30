import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { rootScript } from "@/lib/career-ops";
import { runCoreCli } from "@/lib/core-cli";
import { parseCliJson } from "@/lib/status-cli.mjs";

export type ApplyDuplicate = {
  num: number;
  company: string;
  role: string;
  status: string;
  detail: string;
  certainty: "confirmed" | "possible";
  previousApplication: boolean;
};

export type DuplicateReview = { candidates: ApplyDuplicate[]; token: string };
type SelectedApplication = { n: string; company: string; role: string; notes: string };

export async function readApplyDuplicates(url: string, app?: SelectedApplication | null): Promise<ApplyDuplicate[] | null> {
  const args = ["--json"];
  if (url) args.push(`--url=${url}`);
  if (app?.company && app.role) {
    args.push(`--company=${app.company}`, `--title=${app.role}`);
    if (app.notes) {
      try {
        const { extractReqNumber } = await import(
          /* webpackIgnore: true */ /* turbopackIgnore: true */ pathToFileURL(rootScript("tracker-parse")).href
        );
        const req = extractReqNumber(app.notes);
        if (req) args.push(`--req=${req}`);
      } catch {
        // Older engine checkouts can still compare the URL, company and role.
      }
    }
  }
  if (args.length === 1) return [];
  const result = await runCoreCli("precheck-duplicate", args);
  const data = result.code === 0 ? parseCliJson(result.stdout) : null;
  if (!Array.isArray(data?.candidates)) return null;
  return (data.candidates as ApplyDuplicate[]).filter(
    (row) => row.num !== Number(app?.n) || row.previousApplication,
  );
}

export function applyDuplicateReview(url: string, application: unknown, candidates: ApplyDuplicate[]): DuplicateReview {
  // Hash the exact evidence displayed to the user. A tracker change between
  // viewing the warning and continuing triggers a new review.
  const token = createHash("sha256").update(JSON.stringify([url, application ?? null, candidates])).digest("hex");
  return { candidates, token };
}
