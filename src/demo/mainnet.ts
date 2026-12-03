// Base mainnet run: real tokens, real money (cents). Deploys the settler once, then pays the $0.01 endpoint
// with each token in PAY_WITH through the full x402 flow (402 -> quote -> Permit2 signature -> facilitator settles).
// Keys live in .env: MAINNET_KEY (payer, holds the tokens + ETH). Facilitator and merchant keys are created on
// first run and appended to .env, so the merchant's USDC stays recoverable. State goes to .mainnet.json.
import { execSync } from "node:child_process";
import { readFileSync, existsSync, writeFileSync, appendFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createPublicClient, createWalletClient, http, parseEther, formatEther, formatUnits, maxUint256, type Address, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { BASE, CHAIN, DEMO_TOKENS, erc20Abi } from "../protocol/chain.js";
import { PERMIT2_ADDRESS } from "../protocol/permit2.js";
import { fetchWithAnyToken } from "../client/anytoken.js";
import { startDemoServers } from "./serve.js";

if (CHAIN.chainId !== 8453) throw new Error("mainnet run uses Base mainnet; unset X402_CHAIN");

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const ENV_FILE = join(ROOT, ".env");
const STATE_FILE = join(ROOT, ".mainnet.json");
const RPC = process.env.MAINNET_RPC ?? "https://mainnet.base.org";
const PAY_WITH = (process.env.PAY_WITH ?? "AERO,VVV").split(",");
const FACILITATOR_ETH = parseEther("0.0004"); // gas for deploy + a handful of settlements on Base

const log = (...a: unknown[]) => console.log("\x1b[35m[mainnet]\x1b[0m", ...a);
const tx = (h: string) => `${BASE.explorer}/tx/${h}`;

function envKey(name: string, create = false): Hex {
  const env = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8") : "";
  const found = env.match(new RegExp(`^${name}=(0x[0-9a-fA-F]{64})`, "m"))?.[1] as Hex | undefined;
  if (found) return found;
  if (!create) throw new Error(`missing ${name} in .env`);
  const k = generatePrivateKey();
  appendFileSync(ENV_FILE, `${env.endsWith("\n") ? "" : "\n"}${name}=${k}\n`);
  return k;
}

async function main() {
  const chain = { ...BASE.viemChain, rpcUrls: { default: { http: [RPC] } } };
  const pub = createPublicClient({ chain, transport: http(RPC, { timeout: 120_000, retryCount: 5 }) }) as PublicClient;
  const payerKey = envKey("MAINNET_KEY");
  const facKey = envKey("MAINNET_FACILITATOR_KEY", true);
  const merchant = privateKeyToAccount(envKey("MAINNET_MERCHANT_KEY", true)).address;
  const payer = privateKeyToAccount(payerKey);
  const fac = privateKeyToAccount(facKey);
  const payerWallet = createWalletClient({ chain, account: payer, transport: http(RPC) });
  const facWallet = createWalletClient({ chain, account: fac, transport: http(RPC) });
  const send = async (h: Promise<Hex>) => {
    const r = await pub.waitForTransactionReceipt({ hash: await h, timeout: 120_000 });
    if (r.status !== "success") throw new Error("tx reverted " + r.transactionHash);
    return r;
  };
  const state: { settler?: Address; deployTx?: string; payments: any[] } = existsSync(STATE_FILE)
    ? JSON.parse(readFileSync(STATE_FILE, "utf8"))
    : { payments: [] };
  const save = () => writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));

  log(`payer       ${payer.address}  ${formatEther(await pub.getBalance({ address: payer.address }))} ETH`);
  log(`facilitator ${fac.address}`);
  log(`merchant    ${merchant}`);

  // 1. Facilitator gas (the payer never pays gas for a payment; only for the one-time Permit2 approval).
  if ((await pub.getBalance({ address: fac.address })) < FACILITATOR_ETH / 2n) {
    log("funding facilitator with", formatEther(FACILITATOR_ETH), "ETH ...");
    await send(payerWallet.sendTransaction({ to: fac.address, value: FACILITATOR_ETH }));
  }

  // 2. Settler, deployed once.
  if (!state.settler) {
    const artifactPath = join(ROOT, "contracts/out/AnyTokenSettler.sol/AnyTokenSettler.json");
    if (!existsSync(artifactPath)) execSync("forge build", { cwd: join(ROOT, "contracts"), stdio: "inherit" });
    const artifact = JSON.parse(readFileSync(artifactPath, "utf8"));
    log("deploying AnyTokenSettler ...");
    const r = await send(facWallet.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode.object, args: [PERMIT2_ADDRESS, BASE.swapRouter02] }));
    state.settler = r.contractAddress!;
    state.deployTx = r.transactionHash;
    save();
    log("settler", state.settler, tx(r.transactionHash));
  } else log("settler", state.settler, "(existing)");

  // 3. One-time Permit2 approval per token, from the payer.
  const tokens = PAY_WITH.map((s) => {
    const t = DEMO_TOKENS.find((x) => x.symbol.toUpperCase() === s.toUpperCase());
    if (!t) throw new Error("unknown token " + s);
    return t;
  });
  for (const t of tokens) {
    const a = await pub.readContract({ address: t.address, abi: erc20Abi, functionName: "allowance", args: [payer.address, PERMIT2_ADDRESS] });
    if (a === 0n) {
      log(`approving Permit2 for ${t.symbol} (one-time) ...`);
      await send(payerWallet.writeContract({ address: t.address, abi: erc20Abi, functionName: "approve", args: [PERMIT2_ADDRESS, maxUint256] }));
    }
  }

  // 4. Full stack on localhost against Base mainnet, then pay through it.
  const usdc = DEMO_TOKENS.find((t) => t.symbol === "USDC")!;
  await startDemoServers({
    pub, rpcUrl: RPC, facilitatorKey: facKey, payerKey, settler: state.settler!, merchant,
    tokens: [usdc, ...tokens], mode: "Live · Base mainnet", log,
  });

  const signer = { address: payer.address, signTypedData: (td: any) => payer.signTypedData(td) };
  const merchantUsdc = () => pub.readContract({ address: usdc.address, abi: erc20Abi, functionName: "balanceOf", args: [merchant] });
  for (const t of tokens) {
    const before = await merchantUsdc();
    const { response, quote, settlement } = await fetchWithAnyToken("http://localhost:4020/api/fortune", {}, {
      signer, publicClient: pub, chainId: BASE.chainId, payWith: t.address,
    });
    const body = await response.json();
    if (response.status !== 200 || !settlement?.transaction) {
      log(`✗ ${t.symbol}: ${response.status} ${JSON.stringify(body)}`);
      continue;
    }
    await new Promise((r) => setTimeout(r, 3000)); // public RPC can lag a block behind
    const after = await merchantUsdc();
    const spent = settlement.amountIn ? formatUnits(BigInt(settlement.amountIn), t.decimals) : "?";
    log(`✓ ${t.symbol}: spent ${spent} ${t.symbol} via ${quote?.route} -> merchant +${formatUnits(after - before, 6)} USDC`);
    log(`  ${tx(settlement.transaction)}`);
    state.payments.push({ token: t.symbol, amountIn: spent, route: quote?.route, merchantReceived: formatUnits(after - before, 6), tx: settlement.transaction, at: new Date().toISOString() });
    save();
  }
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
