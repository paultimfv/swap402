// Demo servers shared by the fork demo (run.ts) and the testnet demo (sepolia.ts):
// facilitator on :4021, paid API + web UI on :4020. Bound to localhost: /config.json hands the browser the payer key.
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { Address, Hex, PublicClient } from "viem";
import { CHAIN, type TokenInfo } from "../protocol/chain.js";
import { PERMIT2_ADDRESS } from "../protocol/permit2.js";
import { createFacilitator } from "../facilitator/facilitator.js";
import { facilitatorHandler } from "../facilitator/http.js";
import { paywall } from "../server/paywall.js";
import { sendJson } from "../server/util.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const API_PORT = 4020;
const FAC_PORT = 4021;
const HOST = "127.0.0.1";

export interface DemoServers {
  pub: PublicClient;
  rpcUrl: string;
  facilitatorKey: Hex;
  payerKey: Hex;
  settler: Address;
  merchant: Address;
  tokens: TokenInfo[];
  mode: string; // shown in the UI, e.g. "Live · fork" / "Live · testnet"
  log: (...a: unknown[]) => void;
}

export async function startDemoServers(o: DemoServers) {
  const facilitator = createFacilitator({ rpcUrl: o.rpcUrl, privateKey: o.facilitatorKey, settler: o.settler });
  createServer(facilitatorHandler(facilitator)).listen(FAC_PORT, HOST);
  o.log(`facilitator  http://localhost:${FAC_PORT}  (/supported /quote /verify /settle)`);

  const publicUrl = `http://localhost:${API_PORT}`;
  const facilitatorUrl = `http://localhost:${FAC_PORT}`;
  const { merchant, settler } = o;

  const fortune = paywall(
    { amount: "10000", payTo: merchant, facilitatorUrl, settler, publicUrl, description: "One fortune, $0.01" },
    (_req, res, { settlement }) => sendJson(res, 200, { fortune: pick(FORTUNES), paidWith: settlement.tokenIn, amountIn: settlement.amountIn, tx: settlement.transaction }),
  );
  const report = paywall(
    { amount: "250000", payTo: merchant, facilitatorUrl, settler, publicUrl, description: "Market report, $0.25" },
    async (_req, res, { settlement }) => {
      const block = await o.pub.getBlockNumber();
      sendJson(res, 200, { report: `Base block ${block}: vibes bullish, liquidity deep, fees low.`, paidWith: settlement.tokenIn, tx: settlement.transaction });
    },
  );

  await build({
    entryPoints: [join(ROOT, "src/client/browser.ts")],
    bundle: true, format: "esm", platform: "browser", target: "es2022",
    outfile: join(ROOT, "web/sdk.js"), logLevel: "warning",
  });

  const config = {
    rpcUrl: o.rpcUrl, chainId: CHAIN.chainId, network: CHAIN.network, explorer: CHAIN.explorer, mode: o.mode,
    settler, permit2: PERMIT2_ADDRESS, facilitatorUrl, apiUrl: publicUrl, merchant, payerKey: o.payerKey, tokens: o.tokens,
    endpoints: [
      { path: "/api/fortune", label: "Fortune cookie", price: "$0.01" },
      { path: "/api/report", label: "Market report", price: "$0.25" },
    ],
  };

  createServer(async (req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (req.method === "OPTIONS") {
      res.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET,POST" });
      return res.end();
    }
    if (path === "/api/fortune") return fortune(req, res);
    if (path === "/api/report") return report(req, res);
    if (path === "/config.json") return sendJson(res, 200, config);
    const file = path === "/" ? "index.html" : path.slice(1);
    const full = join(ROOT, "web", file);
    if (!full.startsWith(join(ROOT, "web")) || !existsSync(full)) return sendJson(res, 404, { error: "not_found" });
    res.writeHead(200, { "content-type": file.endsWith(".js") ? "text/javascript" : "text/html" });
    res.end(readFileSync(full));
  }).listen(API_PORT, HOST);

  o.log(`paid API     ${publicUrl}/api/fortune ($0.01)  ${publicUrl}/api/report ($0.25)`);
  o.log(`\x1b[1mopen ${publicUrl}\x1b[0m   or run: npm run demo:cli`);
}

const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];
const FORTUNES = [
  "The merchant wanted USDC. You paid in DEGEN. Both of you are happy.",
  "A swap in time saves nine approvals.",
  "Your bags will one day be useful. Today is that day.",
  "He who holds cbBTC need not hold USDC.",
  "The 402 you fear is the payment you were already able to make.",
];
