// What the dev server's own JSON APIs have in common (vite-plugins/subscriptions and
// tests/model-evals/manager/server).
import type { ServerResponse } from "node:http";

const LOOPBACK_ADDRESSES = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];

/** Whether a request came from this computer. The dev server listens on the whole network. */
export const isFromThisComputer = (request: {
  socket: { remoteAddress?: string | undefined };
}): boolean => LOOPBACK_ADDRESSES.includes(request.socket.remoteAddress ?? "");

export const sendJson = (res: ServerResponse, status: number, body: unknown) => {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
};
