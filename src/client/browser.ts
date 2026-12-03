// Browser entry, bundled to web/sdk.js. Demo uses a local dev key; swap `signer` for an injected wallet in production.
import { createPublicClient, createWalletClient, http, formatUnits, maxUint256, type Address, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { chainById, erc20Abi } from "../protocol/chain.js";
import { fetchWithAnyToken, quoteFor, readPaymentRequired, type AnyTokenOptions } from "./anytoken.js";
import { SCHEME_EXACT_SWAP } from "../protocol/types.js";

export interface DemoConfig {
  rpcUrl: string;
  chainId: number;
  permit2: Address;
  merchant: Address;
  payerKey: Hex;
  tokens: { symbol: string; address: Address; decimals: number }[];
}

export function createDemoClient(cfg: DemoConfig) {
  const chain = { ...chainById(cfg.chainId).viemChain, rpcUrls: { default: { http: [cfg.rpcUrl] } } };
  const account = privateKeyToAccount(cfg.payerKey);
  const publicClient = createPublicClient({ chain, transport: http(cfg.rpcUrl) }) as PublicClient;
  const wallet = createWalletClient({ chain, account, transport: http(cfg.rpcUrl) });
  const signer = { address: account.address, signTypedData: (td: any) => account.signTypedData(td) };

  const read = (token: Address, fn: "balanceOf" | "allowance", args: any) =>
    publicClient.readContract({ address: token, abi: erc20Abi, functionName: fn, args } as any) as Promise<bigint>;

  return {
    address: account.address,
    async balances() {
      return Promise.all(
        cfg.tokens.map(async (t) => {
          const [bal, allowance] = await Promise.all([read(t.address, "balanceOf", [account.address]), read(t.address, "allowance", [account.address, cfg.permit2])]);
          return { ...t, balance: formatUnits(bal, t.decimals), approved: allowance > 0n };
        }),
      );
    },
    async merchantUsdc() {
      const usdc = cfg.tokens.find((t) => t.symbol === "USDC")!;
      return formatUnits(await read(usdc.address, "balanceOf", [cfg.merchant]), 6);
    },
    async approvePermit2(token: Address) {
      const hash = await wallet.writeContract({ address: token, abi: erc20Abi, functionName: "approve", args: [cfg.permit2, maxUint256] });
      await publicClient.waitForTransactionReceipt({ hash });
    },
    /** Hit the endpoint unpaid and return its 402 requirements + a quote for `token`. */
    async preview(url: string, token: Address) {
      const r = await fetch(url);
      const required = readPaymentRequired(r, await r.json());
      const req = required.accepts.find((a) => a.scheme === SCHEME_EXACT_SWAP)!;
      return { required, req, quote: await quoteFor(req, token) };
    },
    pay(url: string, token: Address, hooks: Pick<AnyTokenOptions, "onQuote" | "onSigned"> = {}) {
      return fetchWithAnyToken(url, {}, { signer, publicClient, chainId: cfg.chainId, payWith: token, ...hooks });
    },
    blockNumber: () => publicClient.getBlockNumber(),
    async inspect(url: string) {
      const r = await fetch(url);
      return { status: r.status, body: await r.json() };
    },
    async facilitatorStatus(facilitatorUrl: string) {
      const s = await (await fetch(facilitatorUrl + "/supported")).json();
      return { ok: true, scheme: s.kinds?.[0]?.scheme as string | undefined };
    },
    formatUnits,
  };
}
