// Browser entry, bundled to web/sdk.js. Three payers share one client shape:
//  - createDemoClient:     local demos, signs with a dev key from /config.json
//  - createHostedClient:   hosted page, pays from the server-side demo wallet via /api/demo-pay (real mainnet tx)
//  - createInjectedClient: the visitor's own wallet (window.ethereum), signs the Permit2 witness itself
import { createPublicClient, createWalletClient, custom, http, formatUnits, maxUint256, type Address, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { chainById, erc20Abi } from "../protocol/chain.js";
import { fetchWithAnyToken, quoteFor, readPaymentRequired, type AnyTokenOptions, type Signer } from "./anytoken.js";
import { SCHEME_EXACT_SWAP } from "../protocol/types.js";

type Token = { symbol: string; address: Address; decimals: number };
export interface DemoConfig {
  rpcUrl: string;
  chainId: number;
  permit2: Address;
  merchant: Address;
  usdc?: Address;
  payerKey?: Hex;
  demoPayer?: Address;
  demoTokens?: Token[];
  apiUrl?: string;
  tokens: Token[];
}
type Hooks = Pick<AnyTokenOptions, "onQuote" | "onSigned">;

function base(cfg: DemoConfig, address: Address, tokens: Token[]) {
  const chain = { ...chainById(cfg.chainId).viemChain, rpcUrls: { default: { http: [cfg.rpcUrl] } } };
  const publicClient = createPublicClient({ chain, transport: http(cfg.rpcUrl) }) as PublicClient;
  const read = (token: Address, fn: "balanceOf" | "allowance", args: any) =>
    publicClient.readContract({ address: token, abi: erc20Abi, functionName: fn, args } as any) as Promise<bigint>;
  const usdc = cfg.usdc ?? cfg.tokens.find((t) => t.symbol === "USDC")!.address;
  return {
    chain,
    publicClient,
    address,
    async balances() {
      return Promise.all(
        tokens.map(async (t) => {
          const [bal, allowance] = await Promise.all([read(t.address, "balanceOf", [address]), read(t.address, "allowance", [address, cfg.permit2])]);
          return { ...t, balance: formatUnits(bal, t.decimals), approved: allowance > 0n };
        }),
      );
    },
    async merchantUsdc() {
      return formatUnits(await read(usdc, "balanceOf", [cfg.merchant]), 6);
    },
    /** Hit the endpoint unpaid and return its 402 requirements + a quote for `token`. */
    async preview(url: string, token: Address) {
      const r = await fetch(url);
      const required = readPaymentRequired(r, await r.json());
      const req = required.accepts.find((a) => a.scheme === SCHEME_EXACT_SWAP)!;
      return { required, req, quote: await quoteFor(req, token) };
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

function withSigner(cfg: DemoConfig, b: ReturnType<typeof base>, signer: Signer, approve: (token: Address) => Promise<Hex>) {
  return {
    ...b,
    async approvePermit2(token: Address) {
      await b.publicClient.waitForTransactionReceipt({ hash: await approve(token) });
    },
    pay(url: string, token: Address, hooks: Hooks = {}) {
      return fetchWithAnyToken(url, {}, { signer, publicClient: b.publicClient, chainId: cfg.chainId, payWith: token, ...hooks });
    },
  };
}

export function createDemoClient(cfg: DemoConfig) {
  const account = privateKeyToAccount(cfg.payerKey!);
  const b = base(cfg, account.address, cfg.tokens);
  const wallet = createWalletClient({ chain: b.chain, account, transport: http(cfg.rpcUrl) });
  return withSigner(cfg, b, { address: account.address, signTypedData: (td: any) => account.signTypedData(td) },
    (token) => wallet.writeContract({ address: token, abi: erc20Abi, functionName: "approve", args: [cfg.permit2, maxUint256] }));
}

export function createHostedClient(cfg: DemoConfig) {
  const b = base(cfg, cfg.demoPayer!, cfg.demoTokens ?? []);
  return {
    ...b,
    kind: "demo" as const,
    async approvePermit2() {
      throw new Error("The demo wallet is already approved for its tokens.");
    },
    async pay(url: string, token: Address, hooks: Hooks = {}) {
      const r = await fetch((cfg.apiUrl ?? "") + "/api/demo-pay", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path: new URL(url).pathname, token }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      if (j.quote) await hooks.onQuote?.(j.quote, undefined as any);
      if (j.signed) hooks.onSigned?.({ payload: { signature: j.signed.signature, permit: { nonce: j.signed.nonce } } } as any);
      return { response: new Response(JSON.stringify(j.body), { status: j.status }), settlement: j.settlement, quote: j.quote };
    },
  };
}

export async function createInjectedClient(cfg: DemoConfig) {
  const eth = (globalThis as any).ethereum;
  if (!eth) throw new Error("No browser wallet found. Install MetaMask, Rabby or Coinbase Wallet.");
  const [address] = (await eth.request({ method: "eth_requestAccounts" })) as Address[];
  const hexId = "0x" + cfg.chainId.toString(16);
  if ((await eth.request({ method: "eth_chainId" })) !== hexId) {
    try {
      await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hexId }] });
    } catch (e: any) {
      if (e?.code !== 4902) throw e;
      await eth.request({ method: "wallet_addEthereumChain", params: [{ chainId: hexId, chainName: "Base", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: ["https://mainnet.base.org"], blockExplorerUrls: ["https://basescan.org"] }] });
    }
  }
  const b = base(cfg, address, cfg.tokens);
  const wallet = createWalletClient({ chain: b.chain, account: address, transport: custom(eth) });
  return {
    ...withSigner(cfg, b, { address, signTypedData: (td: any) => wallet.signTypedData({ account: address, ...td }) },
      (token) => wallet.writeContract({ address: token, abi: erc20Abi, functionName: "approve", args: [cfg.permit2, maxUint256] })),
    kind: "wallet" as const,
  };
}
