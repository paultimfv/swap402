// End-to-end check against a running `npm run demo`: pay the same $0.01 endpoint with every token.
import { createPublicClient, http, formatUnits, type Address, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { chainById, erc20Abi } from "../protocol/chain.js";
import { fetchWithAnyToken } from "../client/anytoken.js";

const API = process.env.API ?? "http://localhost:4020";

async function main() {
  const cfg = await (await fetch(API + "/config.json")).json();
  const chain = { ...chainById(cfg.chainId).viemChain, rpcUrls: { default: { http: [cfg.rpcUrl] } } };
  const pub = createPublicClient({ chain, transport: http(cfg.rpcUrl) }) as PublicClient;
  const account = privateKeyToAccount(cfg.payerKey);
  const signer = { address: account.address, signTypedData: (td: any) => account.signTypedData(td) };
  const usdc = cfg.tokens.find((t: any) => t.symbol === "USDC").address as Address;
  const merchantBal = () => pub.readContract({ address: usdc, abi: erc20Abi, functionName: "balanceOf", args: [cfg.merchant] });

  const only = process.argv[2]?.toUpperCase();
  for (const t of cfg.tokens as { symbol: string; address: Address; decimals: number }[]) {
    if (only && t.symbol.toUpperCase() !== only) continue;
    const before = await merchantBal();
    try {
      const { response, quote, settlement } = await fetchWithAnyToken(API + "/api/fortune", {}, {
        signer, publicClient: pub, chainId: cfg.chainId, payWith: t.address,
      });
      const body = await response.json();
      const after = await merchantBal();
      if (response.status !== 200) {
        console.log(`✗ ${t.symbol.padEnd(6)} ${response.status} ${body.error ?? ""}`);
        continue;
      }
      const spent = settlement?.amountIn ? formatUnits(BigInt(settlement.amountIn), t.decimals) : "?";
      console.log(`✓ ${t.symbol.padEnd(6)} spent ${spent} ${t.symbol} via ${quote?.route} -> merchant +${formatUnits(after - before, 6)} USDC  tx ${settlement?.transaction?.slice(0, 12)}…`);
      console.log(`  "${body.fortune}"`);
    } catch (e) {
      console.log(`✗ ${t.symbol.padEnd(6)} ${(e as Error).message}`);
    }
  }
}

main();
