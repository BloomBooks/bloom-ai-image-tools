// Lets the app in `vp dev` make images with the developer's own ChatGPT or Google plan. It
// answers the calls of lib/httpSubscriptionHost.ts by running the companies' own programs on
// this computer. It exists only in the dev server; no build includes it.
//
// BLOOM_AI_PLANS=off turns it off. BLOOM_AI_PLANS_STAND_INS names a folder with stand-ins for
// the programs, for tests (tests/subscriptions.spec.ts); nothing in a request can choose one.
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { Plugin } from "vite";
import { DEV_SUBSCRIPTIONS_PATH } from "../../lib/httpSubscriptionHost.ts";
import { createAntigravityProvider } from "./antigravity.ts";
import { createCodexProvider } from "./codex.ts";
import { type PlanProvider, ProviderError, toFailure } from "./provider.ts";
import { findReasonToRefuse } from "./requestGuard.ts";
import { SubscriptionService } from "./service.ts";
import { createStandInProviders } from "./standIns.ts";

/** Room for a run with many pictures. */
const MAX_BODY_BYTES = 200 * 1024 * 1024;

const readBody = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new ProviderError("bad-input", "The pictures are too large.");
    chunks.push(chunk as Buffer);
  }
  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (body && typeof body === "object") return body as Record<string, unknown>;
  } catch {
    // Reported below.
  }
  throw new ProviderError("bad-input", "The request body is not a JSON object.");
};

const sendJson = (res: ServerResponse, status: number, body: unknown) => {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
};

const answer = (
  service: SubscriptionService,
  route: string,
  body: Record<string, unknown>,
): unknown => {
  switch (route) {
    case "status":
      return { statuses: service.getStatuses({ recheck: body.recheck === true }) };
    case "install":
      service.install(body.providerId);
      return {};
    case "sign-in":
      service.signIn(body.providerId);
      return {};
    case "cancel-setup":
      service.cancelSetup(body.providerId);
      return {};
    case "images":
      return { jobId: service.startImage(body) };
    case "images/status":
      return service.getJob(body.jobId);
    case "images/cancel":
      service.cancelJob(body.jobId);
      return {};
    default:
      throw new ProviderError("bad-input", "There is no such call.");
  }
};

export const subscriptionsPlugin = (): Plugin => {
  const isOff = process.env.BLOOM_AI_PLANS === "off" || Boolean(process.env.VITEST);
  return {
    name: "subscriptions",
    apply: "serve",
    // Tells the page that these calls are answered here (see App.tsx).
    config: () =>
      isOff ? {} : { define: { "import.meta.env.VITE_DEV_SERVER_RUNS_PLANS": "true" } },
    configureServer(server) {
      if (isOff) return;
      const standIns = process.env.BLOOM_AI_PLANS_STAND_INS;
      const scriptsFolder = path.join(server.config.root, "vite-plugins", "subscriptions");
      const providers: PlanProvider[] = standIns
        ? createStandInProviders(standIns, scriptsFolder)
        : [createCodexProvider(), createAntigravityProvider({ scriptsFolder })];
      const service = new SubscriptionService(providers, (message) =>
        server.config.logger.info(`[plans] ${message}`, { timestamp: true }),
      );
      const dispose = () => service.dispose();
      server.httpServer?.once("close", dispose);

      server.middlewares.use((req, res, next) => {
        const { pathname } = new URL(req.url ?? "/", "http://localhost");
        if (!pathname.startsWith(`${DEV_SUBSCRIPTIONS_PATH}/`)) return next();
        const reason = findReasonToRefuse(req);
        if (reason) {
          return sendJson(res, 403, { error: { code: "failed", message: reason } });
        }
        readBody(req)
          .then((body) =>
            sendJson(
              res,
              200,
              answer(service, pathname.slice(DEV_SUBSCRIPTIONS_PATH.length + 1), body),
            ),
          )
          .catch((error: unknown) => sendJson(res, 400, { error: toFailure(error) }));
      });
    },
  };
};
