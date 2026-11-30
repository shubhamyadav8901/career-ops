import { outreachCore } from "@/lib/core/outreach";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function issue(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (/^(Give |Channel must |Tracker row |Use |Enter a message |Outreach record |Cannot change outreach|You can only edit )/.test(message)) {
    return Response.json({ error: message }, { status: 400 });
  }
  return Response.json({ error: "Could not access the local outreach files." }, { status: 500 });
}

export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get("id");
  if (!id) return Response.json({ error: "An outreach record is required." }, { status: 400 });
  try {
    const { core, root } = await outreachCore();
    return Response.json({ draft: await core.readOutreachDraft(root, id) }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return issue(error);
  }
}

export async function POST(req: Request) {
  const request = await readJsonObject(req);
  if (!request) return Response.json({ error: "Invalid outreach request." }, { status: 400 });
  try {
    const { core, root } = await outreachCore();
    switch (request.action) {
      case "create": {
        const { tracker, recipient, channel, purpose } = request;
        return Response.json(await core.draftOutreach(root, { tracker, recipient, channel, purpose }));
      }
      case "save": {
        const { id, subject, body } = request;
        return Response.json({ draft: await core.saveOutreachDraft(root, { id, subject, body }) });
      }
      case "record": {
        const { id, status, confirm } = request;
        return Response.json(await core.recordOutreach(root, { id, status, confirm }));
      }
      default:
        return Response.json({ error: "Unknown outreach action." }, { status: 400 });
    }
  } catch (error) {
    return issue(error);
  }
}
