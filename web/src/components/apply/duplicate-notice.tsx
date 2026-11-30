import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import type { ApplyDuplicate } from "@/lib/apply/duplicate-preflight";

export function ApplyDuplicateNotice({ candidates }: { candidates: ApplyDuplicate[] | null }) {
  if (candidates?.length === 0) return null;
  if (candidates === null) {
    return <p className="mt-4 text-sm text-muted">Couldn’t check the tracker for duplicates.</p>;
  }
  return (
    <section aria-labelledby="apply-duplicate-heading" className="mt-4 max-w-2xl rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3.5">
      <h2 id="apply-duplicate-heading" className="flex items-center gap-2 text-sm font-medium text-amber-800 dark:text-amber-300">
        <AlertTriangle className="size-4 shrink-0" aria-hidden /> Check previous applications
      </h2>
      <ul className="mt-2 space-y-2 pl-6">
        {candidates.map((row) => (
          <li key={row.num} className="text-sm">
            <Link href={`/pipeline/${row.num}`} className="font-medium text-brand-text hover:underline">
              #{row.num} {row.company} — {row.role}
            </Link>
            <p className="text-xs text-muted">
              {row.certainty === "confirmed" ? "Confirmed match" : "Possible match"} · {row.status} · {row.detail}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
