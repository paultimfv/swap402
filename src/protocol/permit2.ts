// EIP-712 typed data for the exact-swap Permit2 witness. Must match AnyTokenSettler.WITNESS_TYPE_STRING.
import { keccak256, toHex, type Address } from "viem";
import type { ExactSwapPayload } from "./types.js";

export const PERMIT2_ADDRESS: Address = "0x000000000022D473030F116dDEE9F6B43aC78BA3";

export const permitWitnessTypes = {
  PermitWitnessTransferFrom: [
    { name: "permitted", type: "TokenPermissions" },
    { name: "spender", type: "address" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
    { name: "witness", type: "Payment" },
  ],
  TokenPermissions: [
    { name: "token", type: "address" },
    { name: "amount", type: "uint256" },
  ],
  Payment: [
    { name: "payTo", type: "address" },
    { name: "tokenOut", type: "address" },
    { name: "amountOut", type: "uint256" },
    { name: "resource", type: "bytes32" },
  ],
} as const;

export function permit2Domain(chainId: number, permit2: Address = PERMIT2_ADDRESS) {
  return { name: "Permit2", chainId, verifyingContract: permit2 } as const;
}

export function resourceHash(url: string) {
  return keccak256(toHex(url));
}

/** Typed data the payer signs. `spender` is the settler contract. */
export function buildTypedData(
  chainId: number,
  settler: Address,
  p: Omit<ExactSwapPayload, "payer" | "signature">,
  permit2: Address = PERMIT2_ADDRESS,
) {
  return {
    domain: permit2Domain(chainId, permit2),
    types: permitWitnessTypes,
    primaryType: "PermitWitnessTransferFrom" as const,
    message: {
      permitted: { token: p.permit.permitted.token, amount: BigInt(p.permit.permitted.amount) },
      spender: settler,
      nonce: BigInt(p.permit.nonce),
      deadline: BigInt(p.permit.deadline),
      witness: {
        payTo: p.witness.payTo,
        tokenOut: p.witness.tokenOut,
        amountOut: BigInt(p.witness.amountOut),
        resource: p.witness.resource,
      },
    },
  };
}

/** Permit2 nonces are an unordered bitmap; a random 248-bit word+bit is fine. */
export function randomNonce(): bigint {
  const b = new Uint8Array(31);
  crypto.getRandomValues(b);
  return BigInt("0x" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join(""));
}
