"use client";

import { useId, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { OutreachDraft, OutreachOutcome, OutreachRow } from "@/lib/core/outreach";

const statusLabel = {
  drafted: "Draft",
  sent: "Sent",
  "delivery-uncertain": "Delivery uncertain",
  replied: "Replied",
  abandoned: "Abandoned",
};
const outcomeLabel: Record<OutreachOutcome, string> = {
  sent: "I sent this message",
  "delivery-uncertain": "I’m unsure whether it was sent",
  replied: "I received a reply",
  abandoned: "I confirmed this message was never sent",
};
const fieldClass = "w-full rounded-lg border border-border bg-background px-3 py-2 text-foreground";
const buttonClass = "rounded-full border border-border px-4 py-2 text-sm font-medium text-foreground hover:border-brand/40 focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-50";
const emptyDraft = { subject: "", body: "" };

async function outreachRequest(path = "", data?: object) {
  const response = await fetch(`/api/outreach${path}`, data && {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not update outreach.");
  return result;
}

export function OutreachPanel({ entries, applications }: {
  entries: OutreachRow[];
  applications: { n: string; company: string; role: string }[];
}) {
  const router = useRouter();
  const applicationId = useId();
  const editorId = useId();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<OutreachDraft>(emptyDraft);
  const [savedDraft, setSavedDraft] = useState<OutreachDraft>(emptyDraft);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const selected = entries.find((entry) => entry.id === selectedId);
  const dirty = Boolean(selected) && (draft.subject !== savedDraft.subject || draft.body !== savedDraft.body);

  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setNotice(null);
    try {
      await action();
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : "Could not update outreach.", error: true });
    } finally {
      setBusy(false);
    }
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = Object.fromEntries(new FormData(form));
    return perform(async () => {
      const result = await outreachRequest("", { action: "create", ...fields });
      form.reset();
      setNotice({ text: result.created ? "Outreach record created." : "This outreach is already tracked." });
      router.refresh();
    });
  }

  function view(id: string) {
    return perform(async () => {
      const result = await outreachRequest(`?id=${encodeURIComponent(id)}`);
      const content = result.draft ?? emptyDraft;
      setDraft(content);
      setSavedDraft(content);
      setSelectedId(id);
    });
  }

  return (
    <div className="grid gap-4">
      {applications.length > 0 && (
        <details className="rounded-xl border border-border bg-surface/40 px-4 py-3">
          <summary className="cursor-pointer font-medium text-foreground">Track outreach</summary>
          <form onSubmit={create} className="mt-4 grid max-w-2xl gap-3 text-sm">
            <div className="grid gap-1">
              <label htmlFor={applicationId}>Application</label>
              <select id={applicationId} name="tracker" required className={fieldClass} defaultValue="">
                <option value="" disabled>Select an application</option>
                {applications.map((app) => <option key={app.n} value={app.n}>#{app.n} · {app.company} · {app.role}</option>)}
              </select>
            </div>
            <div className="grid gap-3 sm:grid-cols-[9rem_minmax(0,1fr)]">
              <label className="grid gap-1">
                Channel
                <select name="channel" className={fieldClass}>
                  <option value="email">Email</option>
                  <option value="linkedin">LinkedIn</option>
                </select>
              </label>
              <label className="grid gap-1">
                Recipient
                <input name="recipient" className={fieldClass} required maxLength={512} placeholder="Email address or LinkedIn profile URL" />
              </label>
            </div>
            <label className="grid gap-1">
              Purpose
              <input name="purpose" className={fieldClass} defaultValue="intro" maxLength={64} pattern="[a-zA-Z0-9]+(-[a-zA-Z0-9]+)*" required />
            </label>
            <button className={`${buttonClass} justify-self-start`} disabled={busy}>Create outreach record</button>
          </form>
        </details>
      )}
      {entries.length > 0 && (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface/40">
          {entries.slice().reverse().map((entry) => (
            <li key={entry.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0 text-sm">
                <p className="font-medium text-foreground">Application #{entry.tracker}</p>
                <p className="break-all text-muted">{entry.recipient}</p>
                <p className="text-muted">{statusLabel[entry.status]} · {entry.purpose.replaceAll("-", " ")}</p>
              </div>
              <button type="button" onClick={() => void view(entry.id)} className={buttonClass} disabled={busy || dirty} aria-expanded={selectedId === entry.id}>
                View draft
              </button>
            </li>
          ))}
        </ul>
      )}
      {selected && (
        <div className="grid gap-4 rounded-xl border border-border bg-surface/40 p-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-medium text-foreground">{selected.channel === "email" ? "Email" : "LinkedIn"} draft</h3>
            <button type="button" className={buttonClass} disabled={busy || dirty} onClick={() => setSelectedId(null)}>Close draft</button>
          </div>
          <form className="grid max-w-2xl gap-3" onSubmit={(event) => {
            event.preventDefault();
            void perform(async () => {
              await outreachRequest("", { action: "save", id: selected.id, ...draft });
              setSavedDraft(draft);
              setNotice({ text: "Draft saved locally." });
            });
          }}>
            {selected.channel === "email" && (
              <label className="grid gap-1">
                Subject
                <input className={fieldClass} value={draft.subject} maxLength={200} readOnly={selected.status !== "drafted"} onChange={(event) => setDraft({ ...draft, subject: event.target.value })} />
              </label>
            )}
            <div className="grid gap-1">
              <label htmlFor={`${editorId}-message`}>Message</label>
              <textarea id={`${editorId}-message`} className={fieldClass} rows={7} value={draft.body} maxLength={20000} required readOnly={selected.status !== "drafted"} onChange={(event) => setDraft({ ...draft, body: event.target.value })} />
            </div>
            {selected.status === "drafted" && (
              <div className="flex flex-wrap gap-2">
                <button className={buttonClass} disabled={busy || !dirty}>Save draft locally</button>
                {dirty && <button type="button" className={buttonClass} disabled={busy} onClick={() => setDraft(savedDraft)}>Discard changes</button>}
              </div>
            )}
            {dirty && <p className="text-muted">Save or discard your changes before closing the draft or recording an outcome.</p>}
          </form>
          {selected.outcomes.length > 0 && (
            <form key={`${selected.id}:${selected.status}`} className="grid max-w-2xl gap-3 border-t border-border pt-3" onSubmit={(event) => {
              event.preventDefault();
              const status = new FormData(event.currentTarget).get("status");
              void perform(async () => {
                await outreachRequest("", { action: "record", id: selected.id, status, confirm: true });
                setNotice({ text: "Outcome recorded." });
                router.refresh();
              });
            }}>
              <div className="grid gap-1">
                <label htmlFor={`${editorId}-outcome`}>Outcome</label>
                <select id={`${editorId}-outcome`} name="status" className={fieldClass} required defaultValue="">
                  <option value="" disabled>Choose what happened</option>
                  {selected.outcomes.map((outcome) => <option key={outcome} value={outcome}>{outcomeLabel[outcome]}</option>)}
                </select>
              </div>
              <button className={`${buttonClass} justify-self-start`} disabled={busy || dirty}>Record outcome</button>
            </form>
          )}
        </div>
      )}
      {notice && <p role={notice.error ? "alert" : "status"} className="text-sm text-foreground">{notice.text}</p>}
    </div>
  );
}
