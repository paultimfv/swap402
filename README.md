# Swap402

**Pay any x402 endpoint in any token.**

Token abstraction for [x402](https://x402.org). The merchant prices in USDC; the payer pays with **any ERC-20 they hold**. It takes one off-chain signature, needs no swap step and no gas from the payer, and the merchant gets exactly what it asked for.

**Live on Base mainnet.** The settler is deployed at [`0x96a0…3483`](https://basescan.org/address/0x96a0beb306911588bd3a8dc7ce6abee639e53483), and these payments went through the full x402 flow with real tokens:

| Paid with | Payer spent | Route | Merchant received | Tx |
|---|---|---|---|---|
| AERO | 0.0260 AERO | AERO → USDC (0.3%) | 0.01 USDC exact | [0xadb6…4256](https://basescan.org/tx/0xadb6d980d6584bfba1e7c3ba3581eff6ab424e16daed035497f64b520b134256) |
| VVV | 0.000427 VVV | VVV → WETH → USDC | 0.01 USDC exact | [0x02ef…7d23](https://basescan.org/tx/0x02efeca3b19df9a8eb1ae623853cc25d7ae42042b3ad8cc6b54f3de6d0e77d23) |

The payer signed once off-chain for each payment. The facilitator submitted and paid the gas for both settlements (`npm run demo:mainnet`, script in `src/demo/mainnet.ts`).

**Try it live:** https://swap402.paultimofeev.com settles real payments on Base mainnet. Click *Authorize & settle* to pay from the demo wallet (real AERO or VVV, no wallet needed), or connect your own wallet to pay with whatever you hold. The facilitator and paid API run as Vercel functions (`src/hosted/`). `?sim` gives the offline simulation, which replays a snapshot of real Uniswap V3 quotes. Run it locally (below) to settle for real against a Base mainnet fork, or on Base Sepolia (`npm run demo:sepolia`).

```
client                         resource server                  facilitator                 chain
  │ GET /api/fortune ─────────────▶│
  │◀──── 402 PAYMENT-REQUIRED ─────│  accepts: [{ scheme: "exact-swap", asset: USDC, amount: 10000, payTo, extra: { settler, facilitator } }]
  │ POST /quote {DEGEN → 10000 USDC} ─────────────────────────────▶│  best Uniswap route + slippage → maxIn
  │ sign Permit2 witness (token=DEGEN, max=maxIn, witness={payTo, USDC, 10000, resource})
  │ GET + PAYMENT-SIGNATURE ──────▶│ POST /settle ─────────────────▶│ verify sig/witness, re-route, simulate
  │                                │                                │ AnyTokenSettler.settle ────▶│ pull ≤maxIn DEGEN (Permit2)
  │                                │                                │                             │ exactOutput → 10000 USDC to payTo
  │                                │                                │                             │ refund leftover DEGEN to payer
  │◀──── 200 + PAYMENT-RESPONSE ───│◀───────── {success, tx} ───────│
```

## Why it matters

x402 settles in one asset, which in practice means USDC on Base. That is fine for merchants and a tax on payers: an agent or wallet that holds ETH, AERO, cbBTC or a memecoin has to swap first, which takes a separate transaction, gas, a DEX UI and a second decision. Agents are funded from treasuries, grants and trading PnL, not only from stablecoin top-ups, so a single-asset rail leaves payers out at exactly the point where paying should be automatic.

Token abstraction removes that step without asking the merchant to change anything about pricing or accounting. Three things follow:

- **Wider payer base for every x402 endpoint.** In proxy mode (below), any existing USDC-priced service becomes payable in any liquid Base token, with no merchant integration.
- **A fee slot for facilitators.** Today facilitators compete on a free `exact` settlement. A swap is a natural place for a small spread or an explicit `fee` field in the signed witness, which gives facilitators a business model beyond subsidised gas.
- **Order flow for DEX liquidity.** Every non-USDC payment is a small exact-output swap into USDC. At agent-payment volumes that is a new, steady, price-insensitive source of flow for Base pools, and whoever routes it chooses the venue.

The open questions are economic, not technical: how much of x402 payer volume holds non-USDC balances, whether swap cost at $0.01–$1 sizes stays below what payers will tolerate (fine on Base V3 pools for majors, harder for long-tail tokens), and who captures the routing margin: facilitators, wallets or aggregators.

## Why this shape

- **New scheme, not a new protocol.** `exact-swap` is just another entry in `accepts[]`, next to `exact`. Merchants keep pricing in one asset; clients that don't understand it ignore it.
- **Permit2 witness = one signature for any token.** EIP-3009 (what `exact` uses) only exists on USDC-like tokens. Permit2 works for every ERC-20, and the witness binds the signature to *this merchant, this asset, this amount, this resource*, so the facilitator can't redirect funds or reuse it.
- **Facilitator picks the route; the contract enforces the outcome.** Payer is protected by `maxIn` + `deadline`. Merchant is protected by `exactOutput` delivering `amountOut` to `payTo`, or the tx reverts. The path is validated on-chain (`tokenOut … tokenIn`), so a bad route can't pay the merchant in the wrong asset.
- **Leftover input is refunded** in the same tx.

## Layout

```
contracts/src/AnyTokenSettler.sol   Permit2 witness pull → Uniswap exactOutput → refund
src/protocol/                       wire types (x402 v2 shape), Permit2 typed data, chain consts, routing
src/facilitator/                    /supported /quote /verify /settle
src/server/paywall.ts               merchant middleware: 402 → settle via facilitator → serve
src/client/anytoken.ts              payer SDK: fetchWithAnyToken(url, init, { signer, payWith })
src/client/browser.ts               browser bundle entry (→ web/sdk.js)
src/demo/run.ts                     one-command demo on an Anvil fork of Base
src/demo/cli.ts                     pays the same endpoint with every token; doubles as the e2e test
web/index.html                      demo UI
```

## Run the demo

Needs Node 20+ and Foundry (`anvil`, `forge`).

```bash
npm install
npm run demo            # forks Base, deploys settler, funds a payer with DEGEN/cbBTC/AERO/BRETT/USDC, starts servers
open http://localhost:4020
npm run demo:cli        # in another terminal: pay $0.01 with each token
npm run demo:cli degen  # just one
```

The first run is slow (a few minutes): Anvil pulls Base state over a public RPC on demand. The fork block is pinned in `.fork-block`, so Foundry caches that state and later runs are fast. Set `FORK_RPC` to a private RPC (Alchemy, QuickNode…) to speed it up. Delete `.fork-block` to re-fork at the latest block.

Everything happens on the local fork, so no real funds are involved. The keys are Anvil's public dev keys. Never use them anywhere real. (Fun fact: on Base mainnet those accounts are EIP-7702-delegated to sweeper contracts, so the demo clears their code on the fork; otherwise Permit2 treats the payer as a smart wallet and signature checks fail.)

Served without the backend (e.g. static hosting, or `?sim` in the URL), `web/index.html` switches to `web/sim.js`, a self-contained simulation with the same client interface.

### On Base Sepolia (real transactions)

```bash
# .env: SEPOLIA_FACILITATOR_KEY, SEPOLIA_PAYER_KEY, SEPOLIA_MERCHANT_KEY (fresh testnet keys only)
# fund the facilitator: ~0.05 Base Sepolia ETH + 10 testnet USDC (faucet.circle.com)
npm run demo:sepolia
```

The first run deploys the settler and three test tokens (tDEGEN, tAERO, tBRETT), seeds a Uniswap V3 pool for each against Circle's testnet USDC and funds the payer. Later runs reuse `.sepolia.json`. Every payment is a real transaction with a Basescan link in the UI.

BRETT is left un-approved on purpose, which shows the one-time Permit2 approval (the "Enable" button).

## Merchant integration

```ts
import { paywall } from "./src/server/paywall";

const handler = paywall(
  { amount: "10000", payTo: MERCHANT, facilitatorUrl, settler, publicUrl },
  (req, res, { settlement }) => res.end(JSON.stringify({ data: "…" })),
);
```

## Client integration

```ts
const { response, settlement } = await fetchWithAnyToken(url, {}, {
  signer, publicClient, chainId: 8453,
  payWith: DEGEN,                       // or: candidates: [DEGEN, AERO, USDC] → first one that works
  onQuote: (q) => confirm(`Pay ≤ ${q.maxIn} via ${q.route}?`),
});
```

## What's scaffolding vs. real

| | Status |
|---|---|
| Settler contract, Permit2 witness, path validation, refunds | real: deployed on Base mainnet and settled real AERO and VVV payments (above) |
| Wire format | x402 v2 shape (`PAYMENT-REQUIRED` / `PAYMENT-SIGNATURE` / `PAYMENT-RESPONSE`, CAIP-2 networks). Accepts `X-PAYMENT` too. Not yet run against the official `@x402/*` packages |
| Routing | Uniswap V3 only, direct or one hop via WETH/USDC. Swap `src/protocol/router.ts` for an aggregator to cover long-tail tokens |
| Facilitator fee | none. The natural place is a `fee` field in the witness, paid from input |

## Next steps

1. **Proxy mode for unmodified x402 services.** A gateway re-advertises any upstream `exact` (USDC) 402 as `exact-swap` with itself as `payTo`, settles the swap into its own float, then pays upstream with a normal EIP-3009 signature. Every existing x402 endpoint becomes payable in any token with no merchant changes.
2. **Remove the one-time approval.** Use EIP-2612 `permit` where the token supports it, or EIP-7702 batching, so the very first payment in a new token is also gasless.
3. **Aggregator routing** (0x / Odos / 1inch / Uniswap UniversalRouter) with calldata validated by balance-delta checks instead of path parsing.
4. **Cross-chain**: payer's token on chain A, merchant on Base. Relay/Across intents fit the same witness model.
5. **Foundry tests** for the settler (fork tests: wrong path, expired deadline, replayed nonce, fee-on-transfer tokens).
6. **Contribute the scheme spec** to coinbase/x402 as `schemes/exact-swap`.
