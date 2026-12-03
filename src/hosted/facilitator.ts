// /facilitator/{supported,quote,verify,settle} (rewritten to /api/facilitator?p=...).
// Only settles payments to this demo's merchant, so the gas wallet can't be used as a free relayer for anyone else.
import type { IncomingMessage, ServerResponse } from "node:http";
import { createFacilitator } from "../facilitator/facilitator.js";
import { readJson, sendJson } from "../server/util.js";
import { BASE } from "../protocol/chain.js";
import { MERCHANT, RPC, SETTLER, handleOptions, key } from "./common.js";

// Every payment is $0.01 to $0.05 in USDC, so nobody can push a large swap through the demo.
const MIN_AMOUNT = 10_000n, MAX_AMOUNT = 50_000n;
function amountError(amount: unknown, asset: unknown) {
  if (String(asset).toLowerCase() !== BASE.usdc.toLowerCase()) return "Only USDC-priced payments are settled here.";
  let a: bigint;
  try { a = BigInt(String(amount)); } catch { return "Invalid amount."; }
  if (a < MIN_AMOUNT || a > MAX_AMOUNT) return "Payments here are limited to $0.01–$0.05.";
  return null;
}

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
    if (op === "quote") {
      const err = amountError(body.amountOut, body.tokenOut);
      if (err) return sendJson(res, 400, { error: err });
      return sendJson(res, 200, await fac().quote(body));
    }
    if (op === "verify" || op === "settle") {
      const r = body.paymentRequirements ?? {};
      if (String(r.payTo).toLowerCase() !== MERCHANT.toLowerCase()) return sendJson(res, 403, { error: "This facilitator only settles payments to the demo merchant." });
      const err = amountError(r.amount, r.asset);
      if (err) return sendJson(res, 400, { error: err });
      return sendJson(res, 200, op === "verify" ? await fac().verify(body.paymentPayload, body.paymentRequirements) : await fac().settle(body.paymentPayload, body.paymentRequirements));
    }
    sendJson(res, 404, { error: "not_found" });
  } catch (e) {
    sendJson(res, 500, { error: (e as Error).message });
  }
}
