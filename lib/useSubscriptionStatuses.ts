import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ISubscriptionHost,
  SubscriptionProviderId,
  SubscriptionState,
  SubscriptionStatus,
  SubscriptionStatusOptions,
} from "./subscriptionHost";

/** The states that end by themselves, so that the host has to be asked again. */
const PASSING_STATES: readonly SubscriptionState[] = ["checking", "installing", "signing-in"];
const POLL_MS = 1000;
/** Someone who comes back to the page after this long finds the limits looked at again. */
const LOOK_AGAIN_AFTER_MS = 10 * 60_000;

export interface SubscriptionKnowledge {
  /** One for each provider that the host supports; null until the host has answered. */
  statuses: SubscriptionStatus[] | null;
  /** Whether it is known which plans are ready. True as well when the host does not answer. */
  isSettled: boolean;
}

const NOTHING_KNOWN: SubscriptionKnowledge = { statuses: null, isSettled: false };

/**
 * Asks the host how its providers stand, and asks again while one of them is in a passing state.
 * `onChange` hears only of an answer that differs from the one before, so that the workspace
 * does not render again for nothing.
 */
export const followSubscriptionStatuses = (
  host: Pick<ISubscriptionHost, "getStatuses">,
  onChange: (knowledge: SubscriptionKnowledge) => void,
) => {
  let known = NOTHING_KNOWN;
  // Only the newest question's answer counts, so a slow answer cannot undo a newer one.
  let newestQuestion = 0;
  let lookedAtAllAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const learn = (next: SubscriptionKnowledge) => {
    if (JSON.stringify(next) !== JSON.stringify(known)) {
      known = next;
      onChange(next);
    }
    if (known.statuses?.some((s) => s.isRefreshing || PASSING_STATES.includes(s.state))) {
      timer = setTimeout(() => void ask(), POLL_MS);
    }
  };

  const ask = async (options?: SubscriptionStatusOptions) => {
    clearTimeout(timer);
    const question = ++newestQuestion;
    if (options?.recheck && !options.providerId) lookedAtAllAt = Date.now();
    try {
      const statuses = await host.getStatuses(options);
      if (question !== newestQuestion) return;
      learn({ statuses, isSettled: statuses.every((status) => status.state !== "checking") });
    } catch (error) {
      console.warn("[subscriptions] The host did not say how the plans stand.", error);
      if (question !== newestQuestion) return;
      // With no answer so far there is nothing to wait for: the next recheck asks again.
      learn(known.statuses ? known : { statuses: null, isSettled: true });
    }
  };

  return {
    ask,
    /** Never on a timer alone: Google asks programs not to read its quota with nobody there. */
    onPageShown: () => {
      if (Date.now() - lookedAtAllAt >= LOOK_AGAIN_AFTER_MS) void ask({ recheck: true });
    },
    stop: () => {
      newestQuestion++;
      clearTimeout(timer);
    },
  };
};

export interface SubscriptionSetup extends SubscriptionKnowledge {
  /** Look afresh at one provider, or at all of them. */
  recheck: (providerId?: SubscriptionProviderId) => void;
  install: (providerId: SubscriptionProviderId) => void;
  signIn: (providerId: SubscriptionProviderId) => void;
  cancelSetup: (providerId: SubscriptionProviderId) => void;
}

/** Follows how the host's providers stand, and passes on what the person asks of them. */
export const useSubscriptionStatuses = (
  host: ISubscriptionHost | null | undefined,
): SubscriptionSetup => {
  const [knowledge, setKnowledge] = useState(NOTHING_KNOWN);
  const followerRef = useRef<ReturnType<typeof followSubscriptionStatuses> | null>(null);

  useEffect(() => {
    setKnowledge(NOTHING_KNOWN);
    if (!host) return;
    const follower = followSubscriptionStatuses(host, setKnowledge);
    followerRef.current = follower;
    void follower.ask();
    const onVisible = () => {
      if (!document.hidden) follower.onPageShown();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      follower.stop();
      followerRef.current = null;
    };
  }, [host]);

  return useMemo(() => {
    const doThenAsk = (action: Promise<void> | undefined) =>
      void Promise.resolve(action)
        .catch((error: unknown) => console.warn("[subscriptions]", error))
        .then(() => followerRef.current?.ask());
    return {
      statuses: knowledge.statuses,
      // With no host there is nothing to find out.
      isSettled: !host || knowledge.isSettled,
      recheck: (providerId) =>
        void followerRef.current?.ask({ recheck: true, ...(providerId ? { providerId } : {}) }),
      install: (providerId) => doThenAsk(host?.install(providerId)),
      signIn: (providerId) => doThenAsk(host?.signIn(providerId)),
      cancelSetup: (providerId) => doThenAsk(host?.cancelSetup(providerId)),
    };
  }, [knowledge, host]);
};
