// Paid endpoints, one per Vercel function (fortune.ts / report.ts re-export these).
import { createPublicClient, http, type PublicClient } from "viem";
import { paywall } from "../server/paywall.js";
import { sendJson } from "../server/util.js";
import { chain, ENDPOINTS, FACILITATOR_URL, MERCHANT, PUBLIC_URL, RPC, SETTLER, handleOptions } from "./common.js";
import type { IncomingMessage, ServerResponse } from "node:http";

const FORTUNES = [
  "The merchant wanted USDC. You paid in something else. Both of you are happy.",
  "A swap in time saves nine approvals.",
  "Your bags will one day be useful. Today is that day.",
  "He who holds AERO need not hold USDC.",
  "The 402 you fear is the payment you were already able to make.",
];
const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];
const pub = createPublicClient({ chain, transport: http(RPC) }) as PublicClient;

function make(path: string, body: () => Promise<Record<string, unknown>>) {
  const e = ENDPOINTS.find((x) => x.path === path)!;
  const pw = paywall(
    { amount: e.amount, payTo: MERCHANT, facilitatorUrl: FACILITATOR_URL, settler: SETTLER, publicUrl: PUBLIC_URL, description: `${e.label}, ${e.price}` },
    async (_req, res, { settlement }) => sendJson(res, 200, { ...(await body()), paidWith: settlement.tokenIn, amountIn: settlement.amountIn, tx: settlement.transaction }),
  );
  return (req: IncomingMessage, res: ServerResponse) => {
    if (handleOptions(req, res)) return;
    req.url = path; // resource URL must match what the 402 advertised, whatever rewrites did
    return pw(req, res);
  };
}

export const fortune = make("/api/fortune", async () => ({ fortune: pick(FORTUNES) }));
export const report = make("/api/report", async () => {
  const block = await pub.getBlockNumber();
  return { report: `Base block ${block}: settled on mainnet, paid in whatever you had.` };
});
