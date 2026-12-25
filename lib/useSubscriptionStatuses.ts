import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ISubscriptionHost,
  SubscriptionProviderId,
  SubscriptionState,
  SubscriptionStatus,
} from "./subscriptionHost";

/** The states that end by themselves, so that the host has to be asked again. */
const PASSING_STATES: readonly SubscriptionState[] = ["checking", "installing", "signing-in"];
const POLL_MS = 1000;
/** Someone who comes back to the page after this long finds the limits looked at again. */
const LOOK_AGAIN_AFTER_MS = 10 * 60_000;

export interface SubscriptionSetup {
  /** One for each provider that the host supports; null until the host has answered. */
  statuses: SubscriptionStatus[] | null;
  /** Whether it is known which plans are ready. True as well when there is no host to ask. */
  isSettled: boolean;
  /** Look at everything afresh. `providerId` says which plan the person asked about, if any. */
  recheck: (providerId?: SubscriptionProviderId) => void;
  install: (providerId: SubscriptionProviderId) => void;
  signIn: (providerId: SubscriptionProviderId) => void;
  cancelSetup: (providerId: SubscriptionProviderId) => void;
}

/** Follows how the host's providers stand, and passes on what the person asks of them. */
export const useSubscriptionStatuses = (
  host: ISubscriptionHost | null | undefined,
): SubscriptionSetup => {
  const [statuses, setStatuses] = useState<SubscriptionStatus[] | null>(null);
  const [didNotAnswer, setDidNotAnswer] = useState(false);
  // Only the newest question's answer counts, so a slow answer cannot undo a newer one.
  const questionRef = useRef(0);
  const recheckedAtRef = useRef(Date.now());

  const ask = useCallback(
    async (options?: { recheck?: boolean }) => {
      if (!host) return;
      const question = ++questionRef.current;
      if (options?.recheck) recheckedAtRef.current = Date.now();
      try {
        const answer = await host.getStatuses(options);
        if (question !== questionRef.current) return;
        setStatuses(answer);
        setDidNotAnswer(false);
      } catch (error) {
        console.warn("[subscriptions] The host did not say how the plans stand.", error);
        if (question !== questionRef.current) return;
        // A new array, so that the wait for a passing state goes on. With no answer so far, the
        // next recheck asks again.
        setStatuses((prev) => prev && [...prev]);
        setDidNotAnswer(true);
      }
    },
    [host],
  );

  useEffect(() => {
    setStatuses(null);
    void ask();
    return () => {
      questionRef.current++;
    };
  }, [ask]);

  useEffect(() => {
    if (!statuses?.some((s) => s.isRefreshing || PASSING_STATES.includes(s.state))) return;
    const timer = setTimeout(() => void ask(), POLL_MS);
    return () => clearTimeout(timer);
  }, [statuses, ask]);

  // Never on a timer alone: Google asks programs not to read its quota with nobody there.
  useEffect(() => {
    const onVisible = () => {
      if (document.hidden || Date.now() - recheckedAtRef.current < LOOK_AGAIN_AFTER_MS) return;
      void ask({ recheck: true });
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [ask]);

  return useMemo(() => {
    const doThenAsk = (action: Promise<void> | undefined) =>
      void Promise.resolve(action)
        .catch((error: unknown) => console.warn("[subscriptions]", error))
        .then(() => ask());
    return {
      statuses,
      isSettled:
        !host ||
        (statuses ? statuses.every((status) => status.state !== "checking") : didNotAnswer),
      recheck: () => void ask({ recheck: true }),
      install: (providerId) => doThenAsk(host?.install(providerId)),
      signIn: (providerId) => doThenAsk(host?.signIn(providerId)),
      cancelSetup: (providerId) => doThenAsk(host?.cancelSetup(providerId)),
    };
  }, [statuses, didNotAnswer, ask, host]);
};
