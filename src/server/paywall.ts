// Resource-server middleware: 402 with exact-swap requirements, then verify + settle via the facilitator.
// The merchant only ever names the asset it wants (USDC). Which token the payer uses is not its problem.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Address } from "viem";
import { CHAIN } from "../protocol/chain.js";
import { PERMIT2_ADDRESS } from "../protocol/permit2.js";
import {
  HEADER_PAYMENT,
  HEADER_PAYMENT_LEGACY,
  HEADER_PAYMENT_REQUIRED,
  HEADER_PAYMENT_RESPONSE,
  SCHEME_EXACT_SWAP,
  X402_VERSION,
  decodeHeader,
  encodeHeader,
  type ExactSwapExtra,
  type PaymentPayload,
  type PaymentRequired,
  type PaymentRequirements,
  type SettleResponse,
} from "../protocol/types.js";
import { CORS_HEADERS, sendJson } from "./util.js";

export interface PaywallOptions {
  amount: string; // atomic units of asset, e.g. "10000" = $0.01 USDC
  payTo: Address;
  facilitatorUrl: string;
  settler: Address;
  publicUrl: string; // base URL clients see; resource = publicUrl + path
  description?: string;
  mimeType?: string;
  asset?: Address;
}

type Handler = (req: IncomingMessage, res: ServerResponse, ctx: { settlement: SettleResponse }) => unknown;

export function paywall(opts: PaywallOptions, handler: Handler) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    const resource = { url: opts.publicUrl + path, description: opts.description, mimeType: opts.mimeType ?? "application/json" };
    const extra: ExactSwapExtra = {
      settler: opts.settler,
      permit2: PERMIT2_ADDRESS,
      facilitator: opts.facilitatorUrl,
      assetSymbol: "USDC",
      assetDecimals: 6,
    };
    const requirements: PaymentRequirements = {
      scheme: SCHEME_EXACT_SWAP,
      network: CHAIN.network,
      amount: opts.amount,
      asset: opts.asset ?? CHAIN.usdc,
      payTo: opts.payTo,
      maxTimeoutSeconds: 120,
      extra: extra as unknown as Record<string, unknown>,
    };
    const required = (error?: string): PaymentRequired => ({ x402Version: X402_VERSION, error, resource, accepts: [requirements] });
    const send402 = (error?: string) => {
      const body = required(error);
      sendJson(res, 402, body, { ...CORS_HEADERS, [HEADER_PAYMENT_REQUIRED]: encodeHeader(body) });
    };

    const header = req.headers[HEADER_PAYMENT.toLowerCase()] ?? req.headers[HEADER_PAYMENT_LEGACY.toLowerCase()];
    if (!header || Array.isArray(header)) return send402();

    let payment: PaymentPayload;
    try {
      payment = decodeHeader<PaymentPayload>(header);
    } catch {
      return send402("malformed_payment_header");
    }

    // Settle before serving. (Alternative: verify, serve, then settle — faster, but the merchant eats failures.)
    const r = await fetch(opts.facilitatorUrl + "/settle", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ x402Version: X402_VERSION, paymentPayload: payment, paymentRequirements: requirements }),
    });
    const settlement = (await r.json()) as SettleResponse;
    if (!settlement.success) return send402(settlement.errorReason ?? "settlement_failed");

    res.setHeader(HEADER_PAYMENT_RESPONSE, encodeHeader(settlement));
    for (const [k, v] of Object.entries(CORS_HEADERS)) res.setHeader(k, v);
    return handler(req, res, { settlement });
  };
}
