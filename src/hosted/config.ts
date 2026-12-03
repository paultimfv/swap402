// GET /config.json (rewritten here). The page switches to live mode when this answers.
import type { IncomingMessage, ServerResponse } from "node:http";
import { BASE } from "../protocol/chain.js";
import { PERMIT2_ADDRESS } from "../protocol/permit2.js";
import { sendJson } from "../server/util.js";
import { DEMO_PAY_TOKENS, DEMO_PAYER, ENDPOINTS, FACILITATOR_URL, MERCHANT, PUBLIC_URL, RPC, SETTLER, WALLET_TOKENS } from "./common.js";

export default function handler(_req: IncomingMessage, res: ServerResponse) {
  sendJson(res, 200, {
    hosted: true,
    mode: "Live · Base mainnet",
    rpcUrl: RPC,
    chainId: BASE.chainId,
    network: BASE.network,
    explorer: BASE.explorer,
    settler: SETTLER,
    permit2: PERMIT2_ADDRESS,
    facilitatorUrl: FACILITATOR_URL,
    apiUrl: PUBLIC_URL,
    merchant: MERCHANT,
    usdc: BASE.usdc,
    demoPayer: DEMO_PAYER,
    demoTokens: DEMO_PAY_TOKENS,
    tokens: WALLET_TOKENS,
    endpoints: ENDPOINTS.map(({ path, label, price }) => ({ path, label, price })),
  }, { "cache-control": "public, max-age=60" });
}
