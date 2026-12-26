import {
  type ISubscriptionHost,
  SubscriptionError,
  type SubscriptionFailure,
  type SubscriptionImageRequest,
  type SubscriptionProviderId,
  type SubscriptionStatus,
} from "./subscriptionHost.ts"; // With its extension, since vite.config.ts loads this file in Node.

/** Where the dev server answers (vite-plugins/subscriptions/plugin.ts). */
export const DEV_SUBSCRIPTIONS_PATH = "/__subscriptions";

/**
 * Sent with every request. A browser asks a server's consent before it lets another site's page
 * send this, so a form or a link on such a page can never make one of these requests.
 */
export const SUBSCRIPTIONS_HEADER = "X-Bloom-Subscriptions";

export type SubscriptionImageJob =
  | { state: "running" }
  | { state: "done"; image: string }
  | { state: "failed"; error: SubscriptionFailure };

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish);
  });

/**
 * An ISubscriptionHost that is reached over HTTP. Every call is a POST of JSON, answered with
 * JSON; a call that fails is answered with an HTTP error status and `{ error: SubscriptionFailure }`:
 *
 *   status         SubscriptionStatusOptions      -> { statuses: SubscriptionStatus[] }
 *   install        { providerId }                 -> {}
 *   sign-in        { providerId }                 -> {}
 *   cancel-setup   { providerId }                 -> {}
 *   images         SubscriptionImageRequest       -> { jobId: string }
 *   images/status  { jobId }                      -> SubscriptionImageJob
 *   images/cancel  { jobId }                      -> {}
 *
 * SubscriptionStatusOptions is `{ recheck?: boolean, providerId?: "chatgpt" | "google" }`; see
 * getStatuses of ISubscriptionHost for what a host does with it.
 */
export const createHttpSubscriptionHost = (
  baseUrl: string,
  { headers = {}, pollMs = 1000 }: { headers?: Record<string, string>; pollMs?: number } = {},
): ISubscriptionHost => {
  const call = async <T>(
    route: string,
    body: object,
    providerId: SubscriptionProviderId = "chatgpt",
  ): Promise<T> => {
    let response: Response;
    try {
      response = await fetch(`${baseUrl}/${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", [SUBSCRIPTIONS_HEADER]: "1", ...headers },
        body: JSON.stringify(body),
      });
    } catch (error) {
      throw new SubscriptionError(providerId, {
        code: "failed",
        message: "The program that runs this page did not answer. Is it still running?",
        details: String(error),
      });
    }
    const answer = (await response.json().catch(() => null)) as
      | (T & { error?: SubscriptionFailure })
      | null;
    if (response.ok && answer) return answer;
    throw new SubscriptionError(
      providerId,
      answer?.error ?? { code: "failed", message: `The request failed (${response.status}).` },
    );
  };

  const makeImage = async (
    request: SubscriptionImageRequest,
    { signal }: { signal: AbortSignal },
  ): Promise<string> => {
    const throwIfAborted = () => {
      if (signal.aborted) throw new DOMException("Generation cancelled.", "AbortError");
    };
    throwIfAborted();
    const { providerId } = request;
    const { jobId } = await call<{ jobId: string }>("images", request, providerId);
    try {
      for (;;) {
        throwIfAborted();
        const job = await call<SubscriptionImageJob>("images/status", { jobId }, providerId);
        throwIfAborted();
        if (job.state === "done") return job.image;
        if (job.state === "failed") throw new SubscriptionError(providerId, job.error);
        await wait(pollMs, signal);
      }
    } finally {
      if (signal.aborted) {
        await call("images/cancel", { jobId }, providerId).catch(() => {});
      }
    }
  };

  return {
    getStatuses: async (options) =>
      (await call<{ statuses: SubscriptionStatus[] }>("status", options ?? {}, options?.providerId))
        .statuses,
    install: (providerId) => call("install", { providerId }, providerId),
    signIn: (providerId) => call("sign-in", { providerId }, providerId),
    cancelSetup: (providerId) => call("cancel-setup", { providerId }, providerId),
    makeImage,
  };
};
