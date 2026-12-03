// Shared config for the hosted (Vercel) deployment on Base mainnet. Keys come from Vercel env vars, never the repo.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Address, Hex } from "viem";
import { BASE, DEMO_TOKENS } from "../protocol/chain.js";

export const PUBLIC_URL = process.env.PUBLIC_URL ?? "https://swap402.paultimofeev.com";
export const RPC = process.env.BASE_RPC ?? "https://mainnet.base.org";
export const SETTLER: Address = "0x96a0beb306911588bd3a8dc7ce6abee639e53483";
export const MERCHANT: Address = "0x7b01102368d53D2607bEADD4E8D29669b9758eCF";
export const DEMO_PAYER: Address = "0x5Bc30039dEe1e7B9bcD0E229692F23F894C68584";
export const FACILITATOR_URL = PUBLIC_URL + "/facilitator";

const bySymbol = (s: string) => DEMO_TOKENS.find((t) => t.symbol === s)!;
/** What the demo wallet holds and has approved for Permit2. */
export const DEMO_PAY_TOKENS = ["AERO", "VVV"].map(bySymbol);
/** Shown when a visitor connects their own wallet. */
export const WALLET_TOKENS = ["USDC", "WETH", "AERO", "VVV", "cbBTC", "DEGEN", "BRETT"].map(bySymbol);

export const ENDPOINTS = [
  { path: "/api/fortune", label: "Fortune cookie", price: "$0.01", amount: "10000" },
  { path: "/api/report", label: "Market report", price: "$0.05", amount: "50000" },
];

export function key(name: string): Hex {
  const v = process.env[name];
  if (!v || !/^0x[0-9a-fA-F]{64}$/.test(v)) throw new Error(`server misconfigured: ${name}`);
  return v as Hex;
}

export const chain = { ...BASE.viemChain, rpcUrls: { default: { http: [RPC] } } };

export function ip(req: IncomingMessage) {
  return String(req.headers["x-forwarded-for"] ?? req.socket?.remoteAddress ?? "?").split(",")[0].trim();
}

export function handleOptions(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== "OPTIONS") return false;
  res.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET,POST", "access-control-expose-headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-PAYMENT-RESPONSE" });
  res.end();
  return true;
}
