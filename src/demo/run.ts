// One-command demo: Anvil fork of Base -> deploy settler -> fund payer with random tokens -> start
// facilitator (:4021) + paid API & web UI (:4020).
import { spawn, execSync } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  http,
  parseEther,
  parseUnits,
  maxUint256,
  formatUnits,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { BASE, DEMO_TOKENS, erc20Abi } from "../protocol/chain.js";
import { PERMIT2_ADDRESS } from "../protocol/permit2.js";
import { deal } from "./deal.js";
import { createFacilitator } from "../facilitator/facilitator.js";
import { facilitatorHandler } from "../facilitator/http.js";
import { paywall } from "../server/paywall.js";
import { sendJson } from "../server/util.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const FORK_RPC = process.env.FORK_RPC ?? "https://mainnet.base.org";
const RPC = "http://127.0.0.1:8545";
const API_PORT = 4020;
const FAC_PORT = 4021;

// Anvil's well-known dev keys. Never use these anywhere real.
const KEYS = {
  facilitator: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  payer: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  merchant: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
} as const satisfies Record<string, Hex>;

// Tokens the payer starts with (written straight into balance storage). BRETT is left un-approved to demo the one-time Permit2 step.
const FUNDING: Record<string, string> = { USDC: "25", DEGEN: "250000", cbBTC: "0.01", AERO: "500", BRETT: "100000" };
const SKIP_APPROVAL = new Set(["BRETT"]);

const chain = { ...base, rpcUrls: { default: { http: [RPC] } } };
const log = (...a: unknown[]) => console.log("\x1b[36m[demo]\x1b[0m", ...a);

async function main() {
  // 1. Anvil fork
  // Pin the fork block so Anvil caches fetched state in ~/.foundry/cache: first run is slow, reruns are fast.
  const blockFile = join(ROOT, ".fork-block");
  const forkBlock = process.env.FORK_BLOCK ?? (existsSync(blockFile) ? readFileSync(blockFile, "utf8").trim() : String((await createPublicClient({ transport: http(FORK_RPC) }).getBlockNumber()) - 10n));
  writeFileSync(blockFile, forkBlock);
  log(`forking Base @ ${forkBlock} from ${FORK_RPC} (first run fetches state over RPC, takes a few minutes) ...`);
  const anvil = spawn("anvil", ["--fork-url", FORK_RPC, "--fork-block-number", forkBlock, "--port", "8545", "--silent", "--retries", "10", "--timeout", "60000"], { stdio: "inherit" });
  process.on("exit", () => anvil.kill());
  process.on("SIGINT", () => process.exit(0));
  const pub = createPublicClient({ chain, transport: http(RPC, { timeout: 600_000 }) }) as PublicClient;
  for (let i = 0; ; i++) {
    try { await pub.getBlockNumber(); break; } catch { if (i > 60) throw new Error("anvil did not start"); await sleep(500); }
  }
  const testClient = createTestClient({ chain, mode: "anvil", transport: http(RPC) });

  // Anvil's dev accounts are public keys, so on Base mainnet they're EIP-7702-delegated to sweeper contracts.
  // Clear that code on the fork or Permit2 treats them as smart wallets (EIP-1271) and signatures fail.
  for (const k of Object.values(KEYS)) await testClient.setCode({ address: privateKeyToAccount(k).address, bytecode: "0x" });

  // 2. Deploy settler
  const artifactPath = join(ROOT, "contracts/out/AnyTokenSettler.sol/AnyTokenSettler.json");
  if (!existsSync(artifactPath)) execSync("forge build", { cwd: join(ROOT, "contracts"), stdio: "inherit" });
  const artifact = JSON.parse(readFileSync(artifactPath, "utf8"));
  const facAccount = privateKeyToAccount(KEYS.facilitator);
  const facWallet = createWalletClient({ chain, account: facAccount, transport: http(RPC) });
  log("deploying settler ...");
  const deployHash = await facWallet.deployContract({
    abi: artifact.abi,
    bytecode: artifact.bytecode.object,
    args: [PERMIT2_ADDRESS, BASE.swapRouter02],
  });
  const settler = (await pub.waitForTransactionReceipt({ hash: deployHash, timeout: 600_000 })).contractAddress!;
  log("AnyTokenSettler deployed at", settler);

  // 3. Fund payer: ETH -> WETH -> swap into a bag of tokens; approve Permit2 (one-time, per token)
  const payer = privateKeyToAccount(KEYS.payer);
  const payerWallet = createWalletClient({ chain, account: payer, transport: http(RPC) });
  await testClient.setBalance({ address: payer.address, value: parseEther("100") });
  await wait(pub, payerWallet.writeContract({ address: BASE.weth, abi: erc20Abi, functionName: "deposit", value: parseEther("5") }));
  for (const [symbol, amount] of Object.entries(FUNDING)) {
    const t = DEMO_TOKENS.find((x) => x.symbol === symbol)!;
    log(`funding payer with ${amount} ${symbol} ...`);
    await deal(pub, testClient, t.address, payer.address, parseUnits(amount, t.decimals));
  }
  for (const t of DEMO_TOKENS) {
    if (SKIP_APPROVAL.has(t.symbol)) continue;
    await wait(pub, payerWallet.writeContract({ address: t.address, abi: erc20Abi, functionName: "approve", args: [PERMIT2_ADDRESS, maxUint256] }));
  }
  for (const t of DEMO_TOKENS) {
    const bal = await pub.readContract({ address: t.address, abi: erc20Abi, functionName: "balanceOf", args: [payer.address] });
    log(`payer ${t.symbol.padEnd(6)} ${formatUnits(bal, t.decimals)}`);
  }

  // 4. Facilitator
  const facilitator = createFacilitator({ rpcUrl: RPC, privateKey: KEYS.facilitator, settler });
  createServer(facilitatorHandler(facilitator)).listen(FAC_PORT);
  log(`facilitator  http://localhost:${FAC_PORT}  (/supported /quote /verify /settle)`);

  // 5. Paid API + web UI
  const merchant = privateKeyToAccount(KEYS.merchant).address;
  const publicUrl = `http://localhost:${API_PORT}`;
  const facilitatorUrl = `http://localhost:${FAC_PORT}`;

  const fortune = paywall(
    { amount: "10000", payTo: merchant, facilitatorUrl, settler, publicUrl, description: "One fortune, $0.01" },
    (_req, res, { settlement }) => sendJson(res, 200, { fortune: pick(FORTUNES), paidWith: settlement.tokenIn, amountIn: settlement.amountIn, tx: settlement.transaction }),
  );
  const report = paywall(
    { amount: "250000", payTo: merchant, facilitatorUrl, settler, publicUrl, description: "Market report, $0.25" },
    async (_req, res, { settlement }) => {
      const block = await pub.getBlockNumber();
      sendJson(res, 200, { report: `Base block ${block}: vibes bullish, liquidity deep, fees low.`, paidWith: settlement.tokenIn, tx: settlement.transaction });
    },
  );

  await build({
    entryPoints: [join(ROOT, "src/client/browser.ts")],
    bundle: true, format: "esm", platform: "browser", target: "es2022",
    outfile: join(ROOT, "web/sdk.js"), logLevel: "warning",
  });

  const config = {
    rpcUrl: RPC, chainId: BASE.chainId, network: BASE.network, settler, permit2: PERMIT2_ADDRESS,
    facilitatorUrl, apiUrl: publicUrl, merchant, payerKey: KEYS.payer, tokens: DEMO_TOKENS,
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
  }).listen(API_PORT);

  log(`paid API     ${publicUrl}/api/fortune ($0.01)  ${publicUrl}/api/report ($0.25)`);
  log(`\x1b[1mopen ${publicUrl}\x1b[0m   or run: npm run demo:cli`);
}

async function wait(pub: PublicClient, h: Promise<Hex>) {
  const r = await pub.waitForTransactionReceipt({ hash: await h, timeout: 600_000 });
  if (r.status !== "success") throw new Error("tx reverted " + r.transactionHash);
  return r;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];
const FORTUNES = [
  "The merchant wanted USDC. You paid in DEGEN. Both of you are happy.",
  "A swap in time saves nine approvals.",
  "Your bags will one day be useful. Today is that day.",
  "He who holds cbBTC need not hold USDC.",
  "The 402 you fear is the payment you were already able to make.",
];

main().catch((e) => { console.error(e); process.exit(1); });

export type { Address };
