// POST /api/demo-pay {path, token}: pays a resource from the demo wallet (real tokens, real tx) so visitors
// can try a settlement without connecting a wallet. Same client SDK, same x402 flow; only the signer is server-side.
import type { IncomingMessage, ServerResponse } from "node:http";
import { createPublicClient, http, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { BASE } from "../protocol/chain.js";
import { fetchWithAnyToken } from "../client/anytoken.js";
import { readJson, sendJson } from "../server/util.js";
import { chain, DEMO_PAY_TOKENS, PUBLIC_URL, RPC, handleOptions, ip, key } from "./common.js";

const COOLDOWN_MS = 15_000; // per visitor
const HOURLY_CAP = 40; // demo-wallet payments per hour per instance: at $0.01 each, at most ~$0.40/hour
const last = new Map<string, number>();
let hour = 0, count = 0;
const pub = createPublicClient({ chain, transport: http(RPC) }) as PublicClient;

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (handleOptions(req, res)) return;
  if (req.method !== "POST") return sendJson(res, 405, { error: "POST only" });
  const who = ip(req);
  const wait = (last.get(who) ?? 0) + COOLDOWN_MS - Date.now();
  if (wait > 0) return sendJson(res, 429, { error: `Demo wallet cooldown: try again in ${Math.ceil(wait / 1000)}s, or connect your own wallet.` });
  const h = Math.floor(Date.now() / 3_600_000);
  if (h !== hour) { hour = h; count = 0; }
  if (count >= HOURLY_CAP) return sendJson(res, 429, { error: "The demo wallet has hit its hourly limit. Connect your own wallet to keep going." });
  try {
    const { path, token } = await readJson(req);
    if (path !== "/api/fortune") return sendJson(res, 400, { error: "The demo wallet pays the $0.01 endpoint. Connect a wallet to buy the others." });
    const t = DEMO_PAY_TOKENS.find((x) => x.address.toLowerCase() === String(token).toLowerCase());
    if (!t) return sendJson(res, 400, { error: "The demo wallet pays in " + DEMO_PAY_TOKENS.map((x) => x.symbol).join(" or ") });
    last.set(who, Date.now());
    count++;
    const account = privateKeyToAccount(key("DEMO_PAYER_KEY"));
    let signed: any;
    const { response, settlement, quote } = await fetchWithAnyToken(PUBLIC_URL + path, {}, {
      signer: { address: account.address, signTypedData: (td: any) => account.signTypedData(td) },
      publicClient: pub, chainId: BASE.chainId, payWith: t.address,
      onSigned: (p: any) => { signed = p; },
    });
    const body = await response.json();
    sendJson(res, 200, {
      status: response.status, body, settlement, quote,
      signed: signed && { signature: signed.payload.signature, nonce: signed.payload.permit.nonce },
    });
  } catch (e) {
    sendJson(res, 500, { error: (e as Error).message });
  }
}
