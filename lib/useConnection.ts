import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type ConnectionFacts,
  type ConnectionId,
  isConnectionReady,
  loadChosenConnection,
  resolveConnection,
  saveChosenConnection,
} from "./connections";
import type { ISubscriptionHost, SubscriptionProviderId } from "./subscriptionHost";
import { type SubscriptionSetup, useSubscriptionStatuses } from "./useSubscriptionStatuses";

export interface ConnectionInUse {
  /** The one connection that the tools make images with; null when there is none yet. */
  connection: ConnectionId | null;
  /** The plan that makes the images; null when it is OpenRouter or nothing. */
  planInUse: SubscriptionProviderId | null;
  facts: ConnectionFacts;
  /**
   * The OpenRouter key that tools may use. Everything that asks OpenRouter for work gets its key
   * from here, so while a plan is in use nothing can: not a tool, and not a tool's helper call
   * for text.
   */
  toolApiKey: string;
  /** For the settings, where what the person sets up becomes the chosen connection. */
  setup: SubscriptionSetup;
  /** Looks at the plans again without the person having asked, and so without choosing one. */
  recheck: SubscriptionSetup["recheck"];
  choose: (connection: ConnectionId) => void;
  /** The person has connected OpenRouter, which chooses it, unless an image is being made. */
  chooseConnectedOpenRouter: () => void;
}

/** Keeps which connection the person chose (see lib/connections.ts), and how it stands. */
export const useConnection = ({
  host,
  openRouterKey,
  isMakingImage,
}: {
  /** Without a host for plans there is no choice, and the connection is OpenRouter. */
  host: ISubscriptionHost | null;
  openRouterKey: string;
  /** Images belong to the connection that they started on, so it does not change meanwhile. */
  isMakingImage: boolean;
}): ConnectionInUse => {
  const plans = useSubscriptionStatuses(host);
  const { statuses } = plans;
  const [chosen, setChosen] = useState(loadChosenConnection);
  const hasOpenRouterKey = Boolean(openRouterKey);
  const facts = useMemo<ConnectionFacts>(
    () => ({ hasOpenRouterKey, statuses }),
    [hasOpenRouterKey, statuses],
  );
  const resolved = host ? resolveConnection(chosen, facts) : "openrouter";
  // Before any choice, another plan's becoming ready can change which one that is.
  const connectionOfImageRef = useRef(resolved);
  if (!isMakingImage) connectionOfImageRef.current = resolved;
  const connection = isMakingImage ? connectionOfImageRef.current : resolved;
  const planInUse = connection === "openrouter" ? null : connection;

  // A plan that the person sets up is meant to be used, so it becomes the chosen one as soon as
  // it is ready.
  const settingUpRef = useRef<SubscriptionProviderId | null>(null);
  const choose = useCallback((next: ConnectionId) => {
    settingUpRef.current = null;
    setChosen(next);
    saveChosenConnection(next);
  }, []);
  useEffect(() => {
    const provider = settingUpRef.current;
    if (provider && !isMakingImage && isConnectionReady(provider, facts)) choose(provider);
  }, [facts, isMakingImage, choose]);

  const setup = useMemo<SubscriptionSetup>(() => {
    const settingUp =
      (action: (providerId: SubscriptionProviderId) => void) =>
      (providerId: SubscriptionProviderId) => {
        settingUpRef.current = providerId;
        action(providerId);
      };
    return {
      ...plans,
      recheck: (providerId) => {
        if (providerId) settingUpRef.current = providerId;
        plans.recheck(providerId);
      },
      install: settingUp(plans.install),
      signIn: settingUp(plans.signIn),
      cancelSetup: (providerId) => {
        settingUpRef.current = null;
        plans.cancelSetup(providerId);
      },
    };
  }, [plans]);

  const chooseConnectedOpenRouter = () => {
    if (host && !isMakingImage) choose("openrouter");
  };

  return {
    connection,
    planInUse,
    facts,
    toolApiKey: planInUse ? "" : openRouterKey,
    setup,
    recheck: plans.recheck,
    choose,
    chooseConnectedOpenRouter,
  };
};
