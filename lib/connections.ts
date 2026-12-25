import type { ToolDefinition } from "../types";
import type { SubscriptionProviderId, SubscriptionStatus } from "./subscriptionHost";
import { SUBSCRIPTION_MODELS } from "./subscriptionModels";

/**
 * What the tools make their images with: one of the person's own plans, or OpenRouter. The
 * person chooses one in the settings, and nothing is ever spent from the others. There is a
 * choice only where the host can use plans (ISubscriptionHost); elsewhere it is OpenRouter.
 */
export type ConnectionId = SubscriptionProviderId | "openrouter";

/** In the order that the settings list them. */
export const CONNECTION_IDS: readonly ConnectionId[] = ["chatgpt", "google", "openrouter"];

/**
 * In the browser's own storage, and not in the saved editor state: inside Bloom that state is a
 * file of the book, and travels to other people with it.
 */
const STORAGE_KEY = "bloom-ai-image-tools:connection";

export const loadChosenConnection = (): ConnectionId | null => {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    return CONNECTION_IDS.find((id) => id === saved) ?? null;
  } catch {
    return null;
  }
};

export const saveChosenConnection = (connection: ConnectionId) => {
  try {
    window.localStorage.setItem(STORAGE_KEY, connection);
  } catch {
    // Without storage the choice lasts until the page closes.
  }
};

const isPlanReady = (
  provider: SubscriptionProviderId,
  statuses: readonly SubscriptionStatus[] | null,
) => Boolean(statuses?.some((s) => s.providerId === provider && s.state === "ready"));

export interface ConnectionFacts {
  hasOpenRouterKey: boolean;
  /** How the plans stand; null while that is not known. */
  statuses: readonly SubscriptionStatus[] | null;
}

export const isConnectionReady = (
  connection: ConnectionId,
  { hasOpenRouterKey, statuses }: ConnectionFacts,
): boolean => (connection === "openrouter" ? hasOpenRouterKey : isPlanReady(connection, statuses));

/**
 * The connection in use. The person's choice stands even while it is not ready, because moving
 * to another one would spend from a connection that they did not choose. Before any choice it is
 * OpenRouter when there is a key, else a plan that is ready, else none (null).
 */
export const resolveConnection = (
  chosen: ConnectionId | null,
  facts: ConnectionFacts,
): ConnectionId | null =>
  chosen ??
  (facts.hasOpenRouterKey
    ? "openrouter"
    : (SUBSCRIPTION_MODELS.map((model) => model.subscriptionProvider).find((provider) =>
        isPlanReady(provider, facts.statuses),
      ) ?? null));

/** Why the connection in use cannot run a tool. */
export type ConnectionProblem =
  /** It has no engine that is good at this tool's job. */
  | "no-engine"
  | "not-ready"
  /** The host is still finding out whether it is ready. */
  | "checking";

/** Null when the tool can run on this connection, or runs without any. */
export const findConnectionProblem = (
  tool: ToolDefinition,
  connection: ConnectionId,
  facts: ConnectionFacts,
  /** Whether the tool offers an engine now. */
  hasEngine: boolean,
): ConnectionProblem | null => {
  if (tool.localOnly || tool.id === "remove_background") return null;
  if (!hasEngine) return "no-engine";
  if (isConnectionReady(connection, facts)) return null;
  if (connection === "openrouter") return "not-ready";
  const state = facts.statuses?.find((s) => s.providerId === connection)?.state;
  return state === undefined || state === "checking" ? "checking" : "not-ready";
};
