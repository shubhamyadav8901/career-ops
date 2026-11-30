import { runCoreCli } from "@/lib/core-cli";
import { parseCliJson } from "@/lib/status-cli.mjs";
import { readOutreachRows } from "@/lib/core/outreach";

type ReplyReview = { tracker: number; currentStatus: string; suggestedStatuses: string[] };

export async function readApplicationAttention() {
  const [outreach, replies] = await Promise.all([
    readOutreachRows(),
    runCoreCli("reply-watch", ["--review-json"]),
  ]);
  const replyData = replies.code === 0 ? parseCliJson(replies.stdout) : null;
  return {
    outreach,
    replies: Array.isArray(replyData?.items) ? (replyData.items as ReplyReview[]) : null,
  };
}
