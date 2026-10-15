// HTTP surface for the facilitator (POST JSON in, JSON out).
import type { IncomingMessage, ServerResponse } from "node:http";
import { createFacilitator } from "./facilitator.js";
import { readJson, sendJson } from "../server/util.js";

export function facilitatorHandler(f: ReturnType<typeof createFacilitator>) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const url = new URL(req.url ?? "/", "http://x");
      if (req.method === "OPTIONS") {
        res.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET,POST" });
        return res.end();
      }
      if (req.method === "GET" && url.pathname === "/supported") return sendJson(res, 200, f.supported());
      if (req.method !== "POST") return sendJson(res, 404, { error: "not_found" });
      const body = await readJson(req);
      switch (url.pathname) {
        case "/quote":
          return sendJson(res, 200, await f.quote(body));
        case "/verify":
          return sendJson(res, 200, await f.verify(body.paymentPayload, body.paymentRequirements));
        case "/settle":
          return sendJson(res, 200, await f.settle(body.paymentPayload, body.paymentRequirements));
      }
      sendJson(res, 404, { error: "not_found" });
    } catch (e) {
      sendJson(res, 500, { error: (e as Error).message });
    }
  };
}
