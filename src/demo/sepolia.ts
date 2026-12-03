// Testnet demo on Base Sepolia. Run with X402_CHAIN=base-sepolia (npm run demo:sepolia).
// First run sets up the chain: deploys the settler and three test tokens, seeds a Uniswap V3 pool for each
// against Circle's testnet USDC, funds the payer. State goes to .sepolia.json, so later runs reuse it and just
// start the facilitator (:4021) + paid API & web UI (:4020).
// Keys come from .env (SEPOLIA_FACILITATOR_KEY / SEPOLIA_PAYER_KEY / SEPOLIA_MERCHANT_KEY). Never commit them.
import { execSync } from "node:child_process";
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
  parseEther,
  parseUnits,
  formatEther,
  formatUnits,
  maxUint256,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { CHAIN, DEMO_TOKENS, erc20Abi, type TokenInfo } from "../protocol/chain.js";
import { PERMIT2_ADDRESS } from "../protocol/permit2.js";
import { startDemoServers } from "./serve.js";

if (CHAIN.chainId !== 84532) throw new Error("run with X402_CHAIN=base-sepolia (npm run demo:sepolia)");

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const STATE_FILE = join(ROOT, ".sepolia.json");
const RPC = process.env.SEPOLIA_RPC ?? "https://sepolia.base.org";
const NPM: Address = "0x27F971cb582BF9E50F397e4d29a5C7A34f11faA2"; // Uniswap V3 NonfungiblePositionManager, Base Sepolia
const FEE = 3000;
const TICK_SPACING = 60;
const RANGE_TICKS = 960; // ±~10% around the start price: thin USDC goes a long way at $0.01 a payment

// Test stand-ins for long-tail tokens, priced like their mainnet counterparts (units per 1 USDC).
const MOCKS = [
  { symbol: "tDEGEN", name: "Test DEGEN", decimals: 18, perUsdc: 1054.19, payer: "250000" },
  { symbol: "tAERO", name: "Test AERO", decimals: 18, perUsdc: 1.16275, payer: "500" },
  { symbol: "tBRETT", name: "Test BRETT", decimals: 18, perUsdc: 209.1669, payer: "100000" },
];
const SKIP_APPROVAL = new Set(["tBRETT"]); // left for the UI's one-time "Enable" step
const PAYER_USDC = parseUnits("1", 6);
const PAYER_ETH = parseEther("0.002"); // gas for the payer's one-time Permit2 approvals

const npmAbi = parseAbi([
  "function createAndInitializePoolIfNecessary(address token0, address token1, uint24 fee, uint160 sqrtPriceX96) payable returns (address pool)",
  "struct MintParams { address token0; address token1; uint24 fee; int24 tickLower; int24 tickUpper; uint256 amount0Desired; uint256 amount1Desired; uint256 amount0Min; uint256 amount1Min; address recipient; uint256 deadline; }",
  "function mint(MintParams params) payable returns (uint256 tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)",
]);
const factoryAbi = parseAbi(["function getPool(address,address,uint24) view returns (address)"]);
const poolAbi = parseAbi(["function liquidity() view returns (uint128)"]);
const mintAbi = parseAbi(["function mint(address to, uint256 amount)", "function transfer(address to, uint256 amount) returns (bool)"]);

interface State { settler?: Address; tokens: Record<string, Address> }
const log = (...a: unknown[]) => console.log("\x1b[35m[sepolia]\x1b[0m", ...a);

function loadKeys() {
  const env = existsSync(join(ROOT, ".env")) ? readFileSync(join(ROOT, ".env"), "utf8") : "";
  const get = (k: string) => (process.env[k] ?? env.match(new RegExp(`^${k}=(0x[0-9a-fA-F]{64})`, "m"))?.[1]) as Hex | undefined;
  const keys = { facilitator: get("SEPOLIA_FACILITATOR_KEY"), payer: get("SEPOLIA_PAYER_KEY"), merchant: get("SEPOLIA_MERCHANT_KEY") };
  for (const [k, v] of Object.entries(keys)) if (!v) throw new Error(`missing SEPOLIA_${k.toUpperCase()}_KEY in .env`);
  return keys as Record<keyof typeof keys, Hex>;
}

async function main() {
  const keys = loadKeys();
  const chain = { ...CHAIN.viemChain, rpcUrls: { default: { http: [RPC] } } };
  const pub = createPublicClient({ chain, transport: http(RPC, { retryCount: 5 }) }) as PublicClient;
  const fac = privateKeyToAccount(keys.facilitator);
  const payer = privateKeyToAccount(keys.payer);
  const merchant = privateKeyToAccount(keys.merchant).address;
  const facWallet = createWalletClient({ chain, account: fac, transport: http(RPC, { retryCount: 5 }) });
  const payerWallet = createWalletClient({ chain, account: payer, transport: http(RPC, { retryCount: 5 }) });
  const send = async (h: Promise<Hex>) => {
    const r = await pub.waitForTransactionReceipt({ hash: await h, timeout: 120_000 });
    if (r.status !== "success") throw new Error("tx reverted " + r.transactionHash);
    return r;
  };
  const bal = (token: Address, who: Address) => pub.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [who] });

  const state: State = existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, "utf8")) : { tokens: {} };
  const save = () => writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + "\n");

  const [eth, usdc] = await Promise.all([pub.getBalance({ address: fac.address }), bal(CHAIN.usdc, fac.address)]);
  log(`facilitator ${fac.address}  ${formatEther(eth)} ETH  ${formatUnits(usdc, 6)} USDC`);
  log(`payer       ${payer.address}`);
  log(`merchant    ${merchant}`);

  const needsSetup = !state.settler || MOCKS.some((m) => !state.tokens[m.symbol]);
  if (needsSetup && eth < parseEther("0.005")) {
    log("fund the facilitator first: ~0.05 Base Sepolia ETH (faucet) and 10+ USDC (faucet.circle.com, Base Sepolia). Then rerun.");
    process.exit(1);
  }

  // Contracts
  const art = (name: string) => {
    const p = join(ROOT, `contracts/out/${name}.sol/${name}.json`);
    if (!existsSync(p)) execSync("forge build", { cwd: join(ROOT, "contracts"), stdio: "inherit" });
    return JSON.parse(readFileSync(p, "utf8"));
  };
  if (!state.settler) {
    const a = art("AnyTokenSettler");
    log("deploying settler ...");
    const r = await send(facWallet.deployContract({ abi: a.abi, bytecode: a.bytecode.object, args: [PERMIT2_ADDRESS, CHAIN.swapRouter02] }));
    state.settler = r.contractAddress!;
    save();
  }
  log("settler", state.settler, `${CHAIN.explorer}/address/${state.settler}`);
  for (const m of MOCKS) {
    if (state.tokens[m.symbol]) continue;
    const a = art("TestToken");
    log(`deploying ${m.symbol} ...`);
    const r = await send(facWallet.deployContract({ abi: a.abi, bytecode: a.bytecode.object, args: [m.name, m.symbol, m.decimals] }));
    state.tokens[m.symbol] = r.contractAddress!;
    save();
  }

  // Pools: one MOCK/USDC 0.3% pool each, seeded with an equal share of the facilitator's USDC.
  const unseeded: typeof MOCKS = [];
  for (const m of MOCKS) {
    const pool = await pub.readContract({ address: CHAIN.v3Factory, abi: factoryAbi, functionName: "getPool", args: [state.tokens[m.symbol], CHAIN.usdc, FEE] });
    const liq = pool === zeroAddress ? 0n : await pub.readContract({ address: pool, abi: poolAbi, functionName: "liquidity" });
    if (liq === 0n) unseeded.push(m);
  }
  if (unseeded.length) {
    const payerUsdc = await bal(CHAIN.usdc, payer.address);
    const reserve = payerUsdc === 0n ? PAYER_USDC : 0n;
    const perPool = (usdc - reserve) / BigInt(unseeded.length);
    if (perPool < parseUnits("1", 6)) {
      log(`need at least ${unseeded.length + 1} USDC on the facilitator to seed pools (has ${formatUnits(usdc, 6)}). Get some at faucet.circle.com, then rerun.`);
      process.exit(1);
    }
    await ensureAllowance(CHAIN.usdc, NPM);
    for (const m of unseeded) {
      const token = state.tokens[m.symbol];
      const mockAmount = parseUnits((Number(formatUnits(perPool, 6)) * m.perUsdc * 2).toFixed(0), m.decimals);
      await send(facWallet.writeContract({ address: token, abi: mintAbi, functionName: "mint", args: [fac.address, mockAmount] }));
      await ensureAllowance(token, NPM);
      const usdcIs0 = CHAIN.usdc.toLowerCase() < token.toLowerCase();
      const [token0, token1] = usdcIs0 ? [CHAIN.usdc, token] : [token, CHAIN.usdc];
      // raw token1 per raw token0
      const rNum = BigInt(Math.round(m.perUsdc * 1e6)) * 10n ** BigInt(m.decimals - 6);
      const rDen = 10n ** 6n;
      const [num, den] = usdcIs0 ? [rNum, rDen] : [rDen, rNum];
      const sqrtPriceX96 = isqrt((num << 192n) / den);
      const tick = Math.floor(Math.log(Number(num) / Number(den)) / Math.log(1.0001));
      const mid = Math.round(tick / TICK_SPACING) * TICK_SPACING;
      log(`seeding ${m.symbol}/USDC with ${formatUnits(perPool, 6)} USDC ...`);
      await send(facWallet.writeContract({ address: NPM, abi: npmAbi, functionName: "createAndInitializePoolIfNecessary", args: [token0, token1, FEE, sqrtPriceX96] }));
      await send(facWallet.writeContract({
        address: NPM, abi: npmAbi, functionName: "mint",
        args: [{
          token0, token1, fee: FEE, tickLower: mid - RANGE_TICKS, tickUpper: mid + RANGE_TICKS,
          amount0Desired: usdcIs0 ? perPool : mockAmount, amount1Desired: usdcIs0 ? mockAmount : perPool,
          amount0Min: 0n, amount1Min: 0n, recipient: fac.address, deadline: BigInt(Math.floor(Date.now() / 1000) + 600),
        }],
      }));
    }
  }

  // Payer: gas for approvals, a bag of test tokens, 1 USDC, Permit2 approvals (except tBRETT).
  if ((await pub.getBalance({ address: payer.address })) < PAYER_ETH / 2n) {
    log("sending payer gas ...");
    await send(facWallet.sendTransaction({ to: payer.address, value: PAYER_ETH }));
  }
  if ((await bal(CHAIN.usdc, payer.address)) === 0n && (await bal(CHAIN.usdc, fac.address)) >= PAYER_USDC) {
    await send(facWallet.writeContract({ address: CHAIN.usdc, abi: mintAbi, functionName: "transfer", args: [payer.address, PAYER_USDC] }));
  }
  const tokens: TokenInfo[] = [
    { symbol: "USDC", address: CHAIN.usdc, decimals: 6 },
    ...MOCKS.map((m) => ({ symbol: m.symbol, address: state.tokens[m.symbol], decimals: m.decimals })),
  ];
  for (const m of MOCKS) {
    const token = state.tokens[m.symbol];
    const want = parseUnits(m.payer, m.decimals);
    const have = await bal(token, payer.address);
    if (have < want / 10n) {
      log(`minting ${m.payer} ${m.symbol} to payer ...`);
      await send(facWallet.writeContract({ address: token, abi: mintAbi, functionName: "mint", args: [payer.address, want - have] }));
    }
  }
  for (const t of tokens) {
    if (SKIP_APPROVAL.has(t.symbol)) continue;
    const allowance = await pub.readContract({ address: t.address, abi: erc20Abi, functionName: "allowance", args: [payer.address, PERMIT2_ADDRESS] });
    if (allowance === 0n) await send(payerWallet.writeContract({ address: t.address, abi: erc20Abi, functionName: "approve", args: [PERMIT2_ADDRESS, maxUint256] }));
  }
  for (const t of tokens) log(`payer ${t.symbol.padEnd(7)} ${formatUnits(await bal(t.address, payer.address), t.decimals)}`);

  DEMO_TOKENS.splice(0, DEMO_TOKENS.length, ...tokens); // facilitator uses this for route labels
  await startDemoServers({
    pub, rpcUrl: RPC, facilitatorKey: keys.facilitator, payerKey: keys.payer, settler: state.settler!,
    merchant, tokens, mode: "Live · testnet", log,
  });

  async function ensureAllowance(token: Address, spender: Address) {
    const a = await pub.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [fac.address, spender] });
    if (a < maxUint256 / 2n) await send(facWallet.writeContract({ address: token, abi: erc20Abi, functionName: "approve", args: [spender, maxUint256] }));
  }
}

function isqrt(n: bigint) {
  let x = BigInt(Math.floor(Math.sqrt(Number(n))));
  for (let i = 0; i < 100; i++) {
    const y = (x + n / x) >> 1n;
    if (y === x || y === x + 1n) break;
    x = y;
  }
  while (x * x > n) x--;
  while ((x + 1n) * (x + 1n) <= n) x++;
  return x;
}

main().catch((e) => { console.error(e); process.exit(1); });
