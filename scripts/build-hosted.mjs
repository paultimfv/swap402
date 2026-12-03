// Bundles the hosted functions into web/api/*.mjs (self-contained: Vercel deploys web/ only) and the browser SDK into web/sdk.js.
import { build } from "esbuild";
const fns = ["config", "fortune", "report", "facilitator", "demo-pay"];
await build({
  entryPoints: Object.fromEntries(fns.map((f) => [f, `src/hosted/${f}.ts`])),
  outdir: "web/api", outExtension: { ".js": ".mjs" },
  bundle: true, format: "esm", platform: "node", target: "node20", logLevel: "warning",
});
await build({
  entryPoints: ["src/client/browser.ts"], outfile: "web/sdk.js",
  bundle: true, format: "esm", platform: "browser", target: "es2022", minify: true, logLevel: "warning",
});
console.log("built web/api/*.mjs + web/sdk.js");
