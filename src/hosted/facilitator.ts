// /facilitator/{supported,quote,verify,settle} (rewritten to /api/facilitator?p=...).
// Only settles payments to this demo's merchant, so the gas wallet can't be used as a free relayer for anyone else.
import type { IncomingMessage, ServerResponse } from "node:http";
import { createFacilitator } from "../facilitator/facilitator.js";
import { readJson, sendJson } from "../server/util.js";
import { MERCHANT, RPC, SETTLER, handleOptions, key } from "./common.js";

let f: ReturnType<typeof createFacilitator> | undefined;
const fac = () => (f ??= createFacilitator({ rpcUrl: RPC, privateKey: key("FACILITATOR_KEY"), settler: SETTLER }));

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (handleOptions(req, res)) return;
  try {
    const u = new URL(req.url ?? "/", "http://x");
    const op = u.searchParams.get("p") ?? u.pathname.split("/").filter(Boolean).pop();
    if (op === "supported") return sendJson(res, 200, fac().supported());
    if (req.method !== "POST") return sendJson(res, 404, { error: "not_found" });
    const body = await readJson(req);
    if (op === "quote") return sendJson(res, 200, await fac().quote(body));
    if (op === "verify" || op === "settle") {
      if (String(body.paymentRequirements?.payTo).toLowerCase() !== MERCHANT.toLowerCase()) return sendJson(res, 403, { error: "this facilitator only settles for the demo merchant" });
      return sendJson(res, 200, op === "verify" ? await fac().verify(body.paymentPayload, body.paymentRequirements) : await fac().settle(body.paymentPayload, body.paymentRequirements));
    }
    sendJson(res, 404, { error: "not_found" });
  } catch (e) {
    sendJson(res, 500, { error: (e as Error).message });
  }
}
