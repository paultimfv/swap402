// x402 v2-shaped wire types, plus the `exact-swap` scheme this repo adds.
import type { Address, Hex } from "viem";

export const X402_VERSION = 2;

// v2 header names (v1 used X-PAYMENT / X-PAYMENT-RESPONSE; we accept both on the way in).
export const HEADER_PAYMENT_REQUIRED = "PAYMENT-REQUIRED";
export const HEADER_PAYMENT = "PAYMENT-SIGNATURE";
export const HEADER_PAYMENT_LEGACY = "X-PAYMENT";
export const HEADER_PAYMENT_RESPONSE = "PAYMENT-RESPONSE";

export const SCHEME_EXACT_SWAP = "exact-swap";

export interface ResourceInfo {
  url: string;
  description?: string;
  mimeType?: string;
}

export interface PaymentRequirements {
  scheme: string;
  network: string; // CAIP-2, e.g. "eip155:8453"
  amount: string; // atomic units of `asset`
  asset: Address; // what the merchant receives
  payTo: Address;
  maxTimeoutSeconds: number;
  extra?: Record<string, unknown>;
}

/** `extra` for scheme "exact-swap": where to settle and where to get a quote. */
export interface ExactSwapExtra {
  settler: Address;
  permit2: Address;
  facilitator: string; // base URL; client calls `${facilitator}/quote`
  assetSymbol?: string;
  assetDecimals?: number;
}

export interface PaymentRequired {
  x402Version: number;
  error?: string;
  resource: ResourceInfo;
  accepts: PaymentRequirements[];
}

/** What the payer signs for exact-swap: a Permit2 PermitWitnessTransferFrom. */
export interface ExactSwapPayload {
  payer: Address;
  signature: Hex;
  permit: {
    permitted: { token: Address; amount: string }; // amount = maxIn
    nonce: string;
    deadline: string;
  };
  witness: {
    payTo: Address;
    tokenOut: Address;
    amountOut: string;
    resource: Hex; // keccak256(resource.url)
  };
}

export interface PaymentPayload<T = ExactSwapPayload> {
  x402Version: number;
  resource: ResourceInfo;
  accepted: PaymentRequirements;
  payload: T;
}

export interface SettleResponse {
  success: boolean;
  errorReason?: string;
  payer?: Address;
  transaction?: Hex;
  network?: string;
  // exact-swap extras
  tokenIn?: Address;
  amountIn?: string;
}

export interface VerifyResponse {
  isValid: boolean;
  invalidReason?: string;
  payer?: Address;
}

export interface QuoteRequest {
  network: string;
  tokenIn: Address;
  tokenOut: Address;
  amountOut: string;
}

export interface QuoteResponse {
  tokenIn: Address;
  tokenOut: Address;
  amountOut: string;
  amountIn: string; // expected
  maxIn: string; // expected + slippage buffer; what the payer should sign
  route: string; // human-readable, e.g. "DEGEN -3000-> WETH -500-> USDC"
}

// base64(JSON) header codec. Works in node and browsers.
export function encodeHeader(obj: unknown): string {
  const json = JSON.stringify(obj);
  return typeof Buffer !== "undefined"
    ? Buffer.from(json, "utf8").toString("base64")
    : btoa(String.fromCharCode(...new TextEncoder().encode(json)));
}

export function decodeHeader<T>(b64: string): T {
  const json =
    typeof Buffer !== "undefined"
      ? Buffer.from(b64, "base64").toString("utf8")
      : new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
  return JSON.parse(json) as T;
}
