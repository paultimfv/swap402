// exact-swap facilitator: /supported, /quote, /verify, /settle.
// Same role as a normal x402 facilitator, plus a quote endpoint and a swap on settle.
import {
  createPublicClient,
  createWalletClient,
  http,
  verifyTypedData,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { BASE, erc20Abi, settlerAbi, DEMO_TOKENS } from "../protocol/chain.js";
import { buildTypedData, resourceHash } from "../protocol/permit2.js";
import { bestExactOutput, describeRoute, exactOutputPath } from "../protocol/router.js";
import {
  SCHEME_EXACT_SWAP,
  type ExactSwapExtra,
  type PaymentPayload,
  type PaymentRequirements,
  type QuoteRequest,
  type QuoteResponse,
  type SettleResponse,
  type VerifyResponse,
} from "../protocol/types.js";

export interface FacilitatorConfig {
  rpcUrl: string;
  privateKey: Hex;
  settler: Address;
  slippageBps?: number; // buffer added to quotes for maxIn
}

const symbolOf = (a: Address) => DEMO_TOKENS.find((t) => t.address.toLowerCase() === a.toLowerCase())?.symbol ?? a.slice(0, 8);
const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function createFacilitator(cfg: FacilitatorConfig) {
  const chain = { ...base, rpcUrls: { default: { http: [cfg.rpcUrl] } } };
  const pub = createPublicClient({ chain, transport: http(cfg.rpcUrl, { timeout: 300_000 }) }) as PublicClient;
  const account = privateKeyToAccount(cfg.privateKey);
  const wallet = createWalletClient({ chain, account, transport: http(cfg.rpcUrl) });
  const slippageBps = BigInt(cfg.slippageBps ?? 100);

  async function quote(q: QuoteRequest): Promise<QuoteResponse> {
    if (q.network !== BASE.network) throw new Error(`unsupported network ${q.network}`);
    const amountOut = BigInt(q.amountOut);
    if (eq(q.tokenIn, q.tokenOut)) {
      return { ...q, amountIn: q.amountOut, maxIn: q.amountOut, route: symbolOf(q.tokenIn) + " (direct)" };
    }
    const best = await bestExactOutput(pub, q.tokenIn, q.tokenOut, amountOut);
    const maxIn = (best.amountIn * (10_000n + slippageBps)) / 10_000n + 1n;
    return {
      ...q,
      amountIn: best.amountIn.toString(),
      maxIn: maxIn.toString(),
      route: describeRoute(best.route, symbolOf),
    };
  }

  /** Checks the signed payload against the merchant's requirements, then dry-runs settlement. */
  async function verify(payment: PaymentPayload, req: PaymentRequirements): Promise<VerifyResponse & { path?: Hex }> {
    const p = payment.payload;
    const fail = (invalidReason: string) => ({ isValid: false, invalidReason, payer: p?.payer });
    if (req.scheme !== SCHEME_EXACT_SWAP || payment.accepted?.scheme !== SCHEME_EXACT_SWAP) return fail("unsupported_scheme");
    if (req.network !== BASE.network) return fail("unsupported_network");
    const extra = req.extra as unknown as ExactSwapExtra;
    if (!eq(extra.settler, cfg.settler)) return fail("unknown_settler");

    // Witness must match exactly what the merchant asked for.
    if (!eq(p.witness.payTo, req.payTo)) return fail("payto_mismatch");
    if (!eq(p.witness.tokenOut, req.asset)) return fail("asset_mismatch");
    if (BigInt(p.witness.amountOut) !== BigInt(req.amount)) return fail("amount_mismatch");
    if (p.witness.resource !== resourceHash(payment.resource.url)) return fail("resource_mismatch");
    if (BigInt(p.permit.deadline) < BigInt(Math.floor(Date.now() / 1000)) + 6n) return fail("expired");

    const typed = buildTypedData(BASE.chainId, cfg.settler, p, extra.permit2);
    const sigOk = await verifyTypedData({ address: p.payer, signature: p.signature, ...typed });
    if (!sigOk) return fail("invalid_signature");

    const tokenIn = p.permit.permitted.token;
    const maxIn = BigInt(p.permit.permitted.amount);
    const [bal, allowance] = await Promise.all([
      pub.readContract({ address: tokenIn, abi: erc20Abi, functionName: "balanceOf", args: [p.payer] }),
      pub.readContract({ address: tokenIn, abi: erc20Abi, functionName: "allowance", args: [p.payer, extra.permit2] }),
    ]);
    if (bal < maxIn) return fail("insufficient_funds");
    if (allowance < maxIn) return fail("permit2_not_approved");

    // Re-route now (price may have moved since the client's quote) and simulate the real call.
    let path: Hex = "0x";
    if (!eq(tokenIn, req.asset)) {
      const best = await bestExactOutput(pub, tokenIn, req.asset, BigInt(req.amount));
      if (best.amountIn > maxIn) return fail("price_moved");
      path = exactOutputPath(best.route);
    }
    try {
      await pub.simulateContract({ account, address: cfg.settler, abi: settlerAbi, functionName: "settle", args: settleArgs(p, path) });
    } catch (e) {
      return fail("simulation_failed: " + shortErr(e));
    }
    return { isValid: true, payer: p.payer, path };
  }

  async function settle(payment: PaymentPayload, req: PaymentRequirements): Promise<SettleResponse> {
    const v = await verify(payment, req);
    if (!v.isValid) return { success: false, errorReason: v.invalidReason, payer: v.payer, network: req.network };
    const p = payment.payload;
    const hash = await wallet.writeContract({ address: cfg.settler, abi: settlerAbi, functionName: "settle", args: settleArgs(p, v.path!) });
    const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 300_000 });
    if (receipt.status !== "success") return { success: false, errorReason: "tx_reverted", transaction: hash, network: req.network };
    const ev = receipt.logs.find((l) => eq(l.address, cfg.settler));
    let amountIn: string | undefined;
    if (ev) {
      const { decodeEventLog } = await import("viem");
      const d = decodeEventLog({ abi: settlerAbi, ...ev });
      if (d.eventName === "Settled") amountIn = d.args.amountIn.toString();
    }
    return { success: true, payer: p.payer, transaction: hash, network: req.network, tokenIn: p.permit.permitted.token, amountIn };
  }

  return {
    supported: () => ({ kinds: [{ x402Version: 2, scheme: SCHEME_EXACT_SWAP, network: BASE.network }], settler: cfg.settler }),
    quote,
    verify: async (payment: PaymentPayload, req: PaymentRequirements): Promise<VerifyResponse> => {
      const { path: _path, ...rest } = await verify(payment, req);
      return rest;
    },
    settle,
  };
}

function settleArgs(p: PaymentPayload["payload"], path: Hex) {
  return [
    {
      permitted: { token: p.permit.permitted.token, amount: BigInt(p.permit.permitted.amount) },
      nonce: BigInt(p.permit.nonce),
      deadline: BigInt(p.permit.deadline),
    },
    p.payer,
    { payTo: p.witness.payTo, tokenOut: p.witness.tokenOut, amountOut: BigInt(p.witness.amountOut), resource: p.witness.resource },
    path,
    p.signature,
  ] as const;
}

function shortErr(e: unknown) {
  const m = (e as { shortMessage?: string; message?: string }).shortMessage ?? String(e);
  return m.split("\n")[0];
}
