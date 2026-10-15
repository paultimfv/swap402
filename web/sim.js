// Simulation client. Same interface as the live SDK (src/client/browser.ts) but no chain or backend.
// Prices are a snapshot of real Uniswap V3 quotes taken from a Base mainnet fork (block 52,625,535).
// Used automatically when the page is served without the demo backend (e.g. static hosting).

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

export const simConfig = {
  simulated: true,
  chainId: 8453,
  network: "eip155:8453",
  settler: "0x51ce89cdd6a5e4b48a23ad3a4aa24457bb3d3e0e",
  permit2: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
  merchant: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
  apiUrl: "https://merchant.example",
  facilitatorUrl: "https://facilitator.example",
  tokens: [
    { symbol: "USDC", address: USDC, decimals: 6 },
    { symbol: "WETH", address: "0x4200000000000000000000000000000000000006", decimals: 18 },
    { symbol: "DEGEN", address: "0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed", decimals: 18 },
    { symbol: "cbBTC", address: "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf", decimals: 8 },
    { symbol: "AERO", address: "0x940181a94A35A4569E4529A3CDfB74e38FD98631", decimals: 18 },
    { symbol: "BRETT", address: "0x532f27101965dd16442E59d40670FaF5eBB142E4", decimals: 18 },
  ],
  endpoints: [
    { path: "/api/fortune", label: "Fortune cookie", price: "$0.01" },
    { path: "/api/report", label: "Market report", price: "$0.25" },
  ],
};

// Units of token per 1 USDC, and the route the facilitator picked on the fork.
const MARKET = {
  USDC: { perUsdc: 1, route: "USDC (direct)" },
  WETH: { perUsdc: 0.000420072576, route: "WETH -100-> USDC" },
  DEGEN: { perUsdc: 1054.19, route: "DEGEN -500-> WETH -100-> USDC" },
  cbBTC: { perUsdc: 0.00001228, route: "cbBTC -500-> USDC" },
  AERO: { perUsdc: 1.16275, route: "AERO -3000-> USDC" },
  BRETT: { perUsdc: 209.1669, route: "BRETT -3000-> WETH -100-> USDC" },
};

const START = { USDC: "25", WETH: "0.5", DEGEN: "250000", cbBTC: "0.01", AERO: "500", BRETT: "100000" };
const FORTUNES = [
  "The merchant wanted USDC. You paid in DEGEN. Both of you are happy.",
  "A swap in time saves nine approvals.",
  "Your bags will one day be useful. Today is that day.",
  "He who holds cbBTC need not hold USDC.",
  "The 402 you fear is the payment you were already able to make.",
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = (ms) => Math.round(ms * (0.75 + Math.random() * 0.5));
const hex = (bytes) => "0x" + Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");

function parseUnits(v, d) {
  const [i, f = ""] = String(v).split(".");
  return BigInt(i + f.padEnd(d, "0").slice(0, d));
}
function formatUnits(v, d) {
  const s = BigInt(v).toString().padStart(d + 1, "0");
  const out = (s.slice(0, -d) || "0") + "." + s.slice(-d);
  return d === 0 ? s : out.replace(/\.?0+$/, "");
}

export function createSimClient(cfg = simConfig) {
  const bySym = Object.fromEntries(cfg.tokens.map((t) => [t.symbol, t]));
  const sym = (a) => cfg.tokens.find((t) => t.address.toLowerCase() === a.toLowerCase()).symbol;
  const balances = Object.fromEntries(Object.entries(START).map(([s, v]) => [s, parseUnits(v, bySym[s].decimals)]));
  const approved = new Set(["USDC", "WETH", "DEGEN", "cbBTC", "AERO"]);
  let merchant = 0n;
  const t0 = Date.now();
  const priceOf = (e) => parseUnits(e.price.replace("$", ""), 6);

  function quote(tokenIn, amountOut) {
    const s = sym(tokenIn), t = bySym[s];
    const m = MARKET[s];
    const drift = s === "USDC" ? 1 : 1 + (Math.random() - 0.5) * 0.004; // ±0.2% so quotes feel live
    const amtIn = (Number(amountOut) / 1e6) * m.perUsdc * drift;
    const amountIn = parseUnits(amtIn.toFixed(t.decimals), t.decimals);
    const maxIn = s === "USDC" ? amountIn : (amountIn * 10100n) / 10000n + 1n;
    return { tokenIn, tokenOut: USDC, amountOut: amountOut.toString(), amountIn: amountIn.toString(), maxIn: maxIn.toString(), route: m.route };
  }

  function requirements(path) {
    const e = cfg.endpoints.find((x) => x.path === path);
    return {
      x402Version: 2,
      resource: { url: cfg.apiUrl + path, description: `${e.label}, ${e.price}`, mimeType: "application/json" },
      accepts: [{
        scheme: "exact-swap", network: cfg.network, amount: priceOf(e).toString(), asset: USDC, payTo: cfg.merchant, maxTimeoutSeconds: 120,
        extra: { settler: cfg.settler, permit2: cfg.permit2, facilitator: cfg.facilitatorUrl, assetSymbol: "USDC", assetDecimals: 6 },
      }],
    };
  }
  const pathOf = (url) => new URL(url, "https://x").pathname;

  return {
    simulated: true,
    address: "0x9aE1c3b0F4d2a6E85b7C19d3F0A2e4B6c8D1f357",
    async balances() {
      return cfg.tokens.map((t) => ({ ...t, balance: formatUnits(balances[t.symbol], t.decimals), approved: approved.has(t.symbol) }));
    },
    async merchantUsdc() { return formatUnits(merchant, 6); },
    async approvePermit2(token) { await sleep(jitter(1400)); approved.add(sym(token)); },
    async preview(url, token) {
      await sleep(jitter(220));
      const required = requirements(pathOf(url));
      const req = required.accepts[0];
      return { required, req, quote: quote(token, BigInt(req.amount)) };
    },
    async inspect(url) { await sleep(jitter(120)); return { status: 402, body: { ...requirements(pathOf(url)), error: undefined } }; },
    async facilitatorStatus() { return { ok: true, scheme: "exact-swap" }; },
    async blockNumber() { return 52625535n + BigInt(Math.floor((Date.now() - t0) / 2000)); },
    async pay(url, token, hooks = {}) {
      const path = pathOf(url);
      const s = sym(token);
      await sleep(jitter(140)); // 402
      const req = requirements(path).accepts[0];
      await sleep(jitter(380)); // quote
      const q = quote(token, BigInt(req.amount));
      if (balances[s] < BigInt(q.maxIn)) throw new Error(`insufficient ${s} balance`);
      if (!approved.has(s)) throw new Error(`${s} needs Permit2 approval`);
      if (hooks.onQuote && !(await hooks.onQuote(q, req))) throw new Error("cancelled");
      await sleep(jitter(90)); // sign
      const signature = hex(65);
      hooks.onSigned?.({ payload: { signature, permit: { nonce: BigInt(hex(31)).toString() } } });
      await sleep(jitter(1900)); // verify + settle (~1 Base block)
      balances[s] -= BigInt(q.amountIn);
      merchant += BigInt(req.amount);
      const transaction = hex(32);
      const body = path === "/api/report"
        ? { report: "Base liquidity deep, fees low, settlement latency one block.", tx: transaction }
        : { fortune: FORTUNES[Math.floor(Math.random() * FORTUNES.length)], tx: transaction };
      return {
        response: new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }),
        quote: q,
        settlement: { success: true, payer: this.address, transaction, network: cfg.network, tokenIn: token, amountIn: q.amountIn, simulated: true },
      };
    },
    formatUnits,
  };
}
