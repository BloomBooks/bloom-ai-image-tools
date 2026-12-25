import type { IncomingMessage } from "node:http";
import { SUBSCRIPTIONS_HEADER } from "../../lib/httpSubscriptionHost.ts";

const LOOPBACK_ADDRESSES = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];
const LOCAL_HOSTNAMES = ["localhost", "127.0.0.1", "[::1]"];

const hostnameOf = (host: string): string | null => {
  try {
    return new URL(`http://${host}`).hostname;
  } catch {
    return null;
  }
};

/**
 * Why a request must be refused, or null when it may go on. These requests start programs, and
 * the dev server listens on the whole network, so only the app's own page, open on this same
 * computer, may make them:
 *
 *  - the address keeps out other computers
 *  - the Host header keeps out a site whose name was made to point at this computer
 *  - the Origin header keeps out the other pages that are open in the person's browser. Vite
 *    lets pages of other programs on this computer send any header, so the custom header alone
 *    would not do.
 */
export const findReasonToRefuse = (
  request: Pick<IncomingMessage, "method" | "headers"> & {
    socket: { remoteAddress?: string | undefined };
  },
): string | null => {
  const { headers } = request;
  if (!LOOPBACK_ADDRESSES.includes(request.socket.remoteAddress ?? "")) {
    return "Only this computer may use the plans.";
  }
  const host = headers.host ?? "";
  if (!LOCAL_HOSTNAMES.includes(hostnameOf(host) ?? "")) {
    return "Open the app as localhost to use the plans.";
  }
  if (headers.origin !== `http://${host}` && headers.origin !== `https://${host}`) {
    return "Only the app's own page may use the plans.";
  }
  const site = headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin") {
    return "Only the app's own page may use the plans.";
  }
  if (request.method !== "POST") return "Only POST is accepted.";
  if (!/^application\/json\b/i.test(headers["content-type"] ?? "")) return "Only JSON is accepted.";
  if (headers[SUBSCRIPTIONS_HEADER.toLowerCase()] !== "1") return "A header is missing.";
  return null;
};
