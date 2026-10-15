// Payer SDK. Wraps fetch: on a 402 offering exact-swap, pay with whichever token you hold.
// Works in node and the browser (bundled to web/sdk.js by the demo runner).
import type { Address, Hex, PublicClient } from "viem";
import { erc20Abi } from "../protocol/chain.js";
import { buildTypedData, randomNonce, resourceHash } from "../protocol/permit2.js";
import {
  HEADER_PAYMENT,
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
  type QuoteResponse,
  type SettleResponse,
} from "../protocol/types.js";

export interface Signer {
  address: Address;
  signTypedData: (td: ReturnType<typeof buildTypedData>) => Promise<Hex>;
}

export interface AnyTokenOptions {
  signer: Signer;
  publicClient: PublicClient;
  chainId: number;
  /** Token to pay with. If omitted, the first of `candidates` with enough balance + Permit2 allowance wins. */
  payWith?: Address;
  candidates?: Address[];
  /** Hook to show the quote / ask for confirmation. Return false to abort. */
  onQuote?: (q: QuoteResponse, req: PaymentRequirements) => boolean | Promise<boolean>;
  /** Called with the signed payload just before it is sent. */
  onSigned?: (p: PaymentPayload) => void;
}

export interface PaidResponse {
  response: Response;
  settlement?: SettleResponse;
  quote?: QuoteResponse;
}

export function readPaymentRequired(res: Response, body?: unknown): PaymentRequired {
  const h = res.headers.get(HEADER_PAYMENT_REQUIRED);
  return h ? decodeHeader<PaymentRequired>(h) : (body as PaymentRequired);
}

export async function quoteFor(req: PaymentRequirements, tokenIn: Address): Promise<QuoteResponse> {
  const extra = req.extra as unknown as ExactSwapExtra;
  const r = await fetch(extra.facilitator + "/quote", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ network: req.network, tokenIn, tokenOut: req.asset, amountOut: req.amount }),
  });
  const q = await r.json();
  if (!r.ok) throw new Error(q.error ?? "quote failed");
  return q as QuoteResponse;
}

/** Build + sign the exact-swap payload for one set of requirements. */
export async function createPayment(
  opts: AnyTokenOptions,
  required: PaymentRequired,
  req: PaymentRequirements,
  quote: QuoteResponse,
): Promise<PaymentPayload> {
  const extra = req.extra as unknown as ExactSwapExtra;
  const deadline = BigInt(Math.floor(Date.now() / 1000) + req.maxTimeoutSeconds);
  const unsigned = {
    permit: {
      permitted: { token: quote.tokenIn, amount: quote.maxIn },
      nonce: randomNonce().toString(),
      deadline: deadline.toString(),
    },
    witness: {
      payTo: req.payTo,
      tokenOut: req.asset,
      amountOut: req.amount,
      resource: resourceHash(required.resource.url),
    },
  };
  const signature = await opts.signer.signTypedData(buildTypedData(opts.chainId, extra.settler, unsigned, extra.permit2));
  return {
    x402Version: X402_VERSION,
    resource: required.resource,
    accepted: req,
    payload: { payer: opts.signer.address, signature, ...unsigned },
  };
}

async function pickToken(opts: AnyTokenOptions, req: PaymentRequirements): Promise<QuoteResponse> {
  const extra = req.extra as unknown as ExactSwapExtra;
  const list = opts.payWith ? [opts.payWith] : (opts.candidates ?? [req.asset]);
  const errors: string[] = [];
  for (const token of list) {
    try {
      const q = await quoteFor(req, token);
      const [bal, allowance] = await Promise.all([
        opts.publicClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [opts.signer.address] }),
        opts.publicClient.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [opts.signer.address, extra.permit2] }),
      ]);
      if (bal < BigInt(q.maxIn)) { errors.push(`${token}: balance`); continue; }
      if (allowance < BigInt(q.maxIn)) { errors.push(`${token}: needs Permit2 approval`); continue; }
      return q;
    } catch (e) {
      errors.push(`${token}: ${(e as Error).message}`);
    }
  }
  throw new Error("no payable token: " + errors.join("; "));
}

/** fetch() that transparently pays exact-swap 402s. */
export async function fetchWithAnyToken(input: string, init: RequestInit, opts: AnyTokenOptions): Promise<PaidResponse> {
  const first = await fetch(input, init);
  if (first.status !== 402) return { response: first };

  const required = readPaymentRequired(first, await first.clone().json().catch(() => undefined));
  const req = required.accepts.find((a) => a.scheme === SCHEME_EXACT_SWAP);
  if (!req) return { response: first }; // nothing we can abstract over

  const quote = await pickToken(opts, req);
  if (opts.onQuote && !(await opts.onQuote(quote, req))) return { response: first, quote };

  const payment = await createPayment(opts, required, req, quote);
  opts.onSigned?.(payment);
  const headers = new Headers(init.headers);
  headers.set(HEADER_PAYMENT, encodeHeader(payment));
  const response = await fetch(input, { ...init, headers });
  const sh = response.headers.get(HEADER_PAYMENT_RESPONSE);
  return { response, quote, settlement: sh ? decodeHeader<SettleResponse>(sh) : undefined };
}
