import React, { useEffect, useState } from "react";
import { Button, ButtonBase } from "@mui/material";
import { useL10n } from "../lib/localization";
import { findNextReset, findTightestLimit, percentLeft } from "../lib/planLimits";
import type { SubscriptionStatus } from "../lib/subscriptionHost";
import { theme } from "../themes";
import { CreditsMeter, showCreditsMeterDetails } from "./CreditsMeter";
import { PLAN_NAMES } from "./describeSubscriptionError";
import {
  describeAccount,
  describeGoogleQuota,
  describeLimitLeft,
  describeLimitName,
} from "./planLimitText";

/** Below this much left, the meter takes the color of a warning. */
const LOW_PERCENT = 10;

/** The time now, brought up to date when one of the limits starts afresh. */
const useNowUntilReset = (usage: SubscriptionStatus["usage"], onReset: () => void): number => {
  const [now, setNow] = useState(() => Date.now());
  const onResetRef = React.useRef(onReset);
  onResetRef.current = onReset;
  useEffect(() => {
    setNow(Date.now());
    const next = findNextReset(usage, Date.now());
    // A longer wait than this overflows the browser's timer, which then fires at once.
    if (next === null || next - Date.now() > 2 ** 31 - 1000) return;
    const timer = setTimeout(
      () => {
        setNow(Date.now());
        onResetRef.current();
      },
      next - Date.now() + 1000,
    );
    return () => clearTimeout(timer);
  }, [usage]);
  return now;
};

export interface PlanHeaderProps {
  status: Pick<SubscriptionStatus, "providerId"> & Partial<SubscriptionStatus>;
  onOpenSettings: () => void;
  /** A limit has started afresh, so the figures need another look. */
  onLimitReset: () => void;
}

/**
 * The header's word on the person's own plan, while that makes the images: which plan it is, and
 * what is left of the limit that will stop them first, when the plan reports limits.
 */
export const PlanHeader: React.FC<PlanHeaderProps> = ({ status, onOpenSettings, onLimitReset }) => {
  const l10n = useL10n();
  const { providerId, state, usage, account } = status;
  const now = useNowUntilReset(usage, onLimitReset);
  const plan = PLAN_NAMES[providerId];
  const isReady = state === "ready";
  const tightest = isReady ? findTightestLimit(usage, now) : null;
  const inUse = l10n("AiImageEditor.Plan.InUse", "Using your {0} plan", plan);

  if (!tightest) {
    return (
      <Button
        type="button"
        variant="text"
        onClick={onOpenSettings}
        data-testid="plan-in-use"
        sx={{ color: isReady ? theme.colors.textPrimary : theme.colors.danger, fontWeight: 400 }}
      >
        {isReady ? inUse : l10n("AiImageEditor.Plan.NotReady", "Your {0} plan is not ready", plan)}
      </Button>
    );
  }

  const left = percentLeft(tightest);
  const isLow = left < LOW_PERCENT;
  // The time matters only when nothing is left; otherwise it is in the tooltip.
  const leftText = describeLimitLeft(
    l10n,
    left ? { ...tightest, resetsAt: undefined } : tightest,
    now,
  );
  const text =
    providerId === "google"
      ? l10n("AiImageEditor.Plan.Google.Quota", "Antigravity quota: {0}", leftText)
      : leftText;
  const tooltipLines = [
    ...(usage ?? []).map(
      (limit) => `${describeLimitName(l10n, limit)}: ${describeLimitLeft(l10n, limit, now)}`,
    ),
    ...(providerId === "google" ? [describeGoogleQuota(l10n)] : []),
    ...describeAccount(l10n, account),
  ];

  return (
    <ButtonBase
      disableRipple
      onClick={onOpenSettings}
      data-testid="plan-in-use"
      aria-label={[inUse, text, ...tooltipLines].join(". ")}
      sx={{ borderRadius: 1, ...showCreditsMeterDetails }}
    >
      <CreditsMeter
        label={inUse}
        labelColor={isLow ? theme.colors.danger : theme.colors.textMuted}
        text={text}
        fractionLeft={left / 100}
        progressProps={{
          role: "progressbar",
          "aria-valuemin": 0,
          "aria-valuemax": 100,
          "aria-valuenow": left,
        }}
        borderColor={isLow ? theme.colors.danger : theme.colors.border}
        trackBackground={isLow ? theme.colors.dangerSubtle : theme.colors.surfaceAlt}
        fillColor={isLow ? theme.colors.danger : theme.colors.accent}
        tooltipLines={tooltipLines}
      />
    </ButtonBase>
  );
};
