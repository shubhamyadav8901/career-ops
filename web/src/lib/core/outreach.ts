import { pathToFileURL } from "node:url";
import { careerOpsRoot, rootScript } from "@/lib/career-ops";

export type OutreachOutcome = "sent" | "delivery-uncertain" | "replied" | "abandoned";
export type OutreachEntry = {
  id: string;
  tracker: number;
  recipient: string;
  channel: "email" | "linkedin";
  purpose: string;
  status: "drafted" | OutreachOutcome;
};
export type OutreachDraft = { subject: string; body: string };
export type OutreachRow = OutreachEntry & { outcomes: OutreachOutcome[] };

type OutreachCore = {
  readOutreachHistory: (root: string) => OutreachEntry[];
  availableOutreachStatuses: (status: OutreachEntry["status"]) => OutreachOutcome[];
  draftOutreach: (root: string, request: Record<string, unknown>) => Promise<{ created: boolean; entry: OutreachEntry }>;
  recordOutreach: (root: string, request: Record<string, unknown>) => Promise<unknown>;
  readOutreachDraft: (root: string, id: string) => OutreachDraft | null;
  saveOutreachDraft: (root: string, request: Record<string, unknown>) => Promise<OutreachDraft>;
};

export async function outreachCore() {
  const url = pathToFileURL(rootScript("lib/outreach-history")).href;
  const core: OutreachCore = await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ url);
  return { core, root: careerOpsRoot() };
}

export async function readOutreachRows(): Promise<OutreachRow[] | null> {
  try {
    const { core, root } = await outreachCore();
    return core.readOutreachHistory(root).map((entry) => ({
      ...entry,
      outcomes: core.availableOutreachStatuses(entry.status),
    }));
  } catch {
    return null;
  }
}
