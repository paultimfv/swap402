// Route finding over Uniswap V3 on Base: direct pool or one hop via WETH/USDC, all fee tiers.
// Swap this file for an aggregator (0x, 1inch, Odos, Relay...) to cover more liquidity.
import { concat, numberToHex, parseAbi, zeroAddress, type Address, type Hex, type PublicClient } from "viem";
import { CHAIN, quoterV2Abi } from "./chain.js";

const factoryAbi = parseAbi(["function getPool(address,address,uint24) view returns (address)"]);
const poolAbi = parseAbi(["function liquidity() view returns (uint128)"]);

const FEES = [100, 500, 3000, 10000];
// Quotes are batched to avoid hammering the RPC (matters a lot on a cold Anvil fork).
const BATCH = 8;
const HUBS: Address[] = [CHAIN.weth, CHAIN.usdc];

export interface Route {
  tokens: Address[]; // in swap order: tokenIn ... tokenOut
  fees: number[];
}

export function encodePath(tokens: Address[], fees: number[]): Hex {
  const parts: Hex[] = [tokens[0]];
  fees.forEach((f, i) => parts.push(numberToHex(f, { size: 3 }), tokens[i + 1]));
  return concat(parts);
}

/** Exact-output paths are reversed: tokenOut first. */
export function exactOutputPath(r: Route): Hex {
  return encodePath([...r.tokens].reverse(), [...r.fees].reverse());
}

// Fee tiers with a live (deployed, nonzero-liquidity) pool for a pair. Cached: pools don't disappear.
const poolCache = new Map<string, Promise<number[]>>();
function liveFees(client: PublicClient, a: Address, b: Address): Promise<number[]> {
  const key = [a, b].map((x) => x.toLowerCase()).sort().join("-");
  if (!poolCache.has(key)) {
    poolCache.set(key, Promise.all(FEES.map(async (fee) => {
      const pool = await client.readContract({ address: CHAIN.v3Factory, abi: factoryAbi, functionName: "getPool", args: [a, b, fee] });
      if (pool === zeroAddress) return null;
      const liq = await client.readContract({ address: pool, abi: poolAbi, functionName: "liquidity" });
      return liq > 0n ? fee : null;
    })).then((fs) => fs.filter((f): f is number => f !== null)));
  }
  return poolCache.get(key)!;
}

async function candidates(client: PublicClient, tokenIn: Address, tokenOut: Address): Promise<Route[]> {
  const out: Route[] = (await liveFees(client, tokenIn, tokenOut)).map((f) => ({ tokens: [tokenIn, tokenOut], fees: [f] }));
  for (const hub of HUBS) {
    if (eq(hub, tokenIn) || eq(hub, tokenOut)) continue;
    const [f1s, f2s] = await Promise.all([liveFees(client, tokenIn, hub), liveFees(client, hub, tokenOut)]);
    for (const f1 of f1s) for (const f2 of f2s) out.push({ tokens: [tokenIn, hub, tokenOut], fees: [f1, f2] });
  }
  return out;
}

const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Cheapest route that delivers exactly `amountOut`. */
export async function bestExactOutput(client: PublicClient, tokenIn: Address, tokenOut: Address, amountOut: bigint) {
  const routes = await candidates(client, tokenIn, tokenOut);
  const results = await mapBatched(routes, async (r) => {
      try {
        const [amountIn] = await client.readContract({
          address: CHAIN.quoterV2,
          abi: quoterV2Abi,
          functionName: "quoteExactOutput",
          args: [exactOutputPath(r), amountOut],
        });
        return { route: r, amountIn };
      } catch {
        return null; // pool missing or no liquidity
      }
    });
  const ok = results.filter((x): x is { route: Route; amountIn: bigint } => !!x && x.amountIn > 0n);
  if (!ok.length) throw new Error(`no route ${tokenIn} -> ${tokenOut}`);
  return ok.reduce((a, b) => (b.amountIn < a.amountIn ? b : a));
}

/** Best exact-input route; used by demo setup to fund the payer wallet. */
export async function bestExactInput(client: PublicClient, tokenIn: Address, tokenOut: Address, amountIn: bigint) {
  const routes = await candidates(client, tokenIn, tokenOut);
  const results = await mapBatched(routes, async (r) => {
      try {
        const [amountOut] = await client.readContract({
          address: CHAIN.quoterV2,
          abi: quoterV2Abi,
          functionName: "quoteExactInput",
          args: [encodePath(r.tokens, r.fees), amountIn],
        });
        return { route: r, amountOut };
      } catch {
        return null;
      }
    });
  const ok = results.filter((x): x is { route: Route; amountOut: bigint } => !!x && x.amountOut > 0n);
  if (!ok.length) throw new Error(`no route ${tokenIn} -> ${tokenOut}`);
  return ok.reduce((a, b) => (b.amountOut > a.amountOut ? b : a));
}

export function describeRoute(r: Route, symbolOf: (a: Address) => string) {
  return r.tokens.map((t, i) => (i === 0 ? symbolOf(t) : ` -${r.fees[i - 1]}-> ${symbolOf(t)}`)).join("");
}

async function mapBatched<T, R>(items: T[], fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += BATCH) out.push(...(await Promise.all(items.slice(i, i + BATCH).map(fn))));
  return out;
}
