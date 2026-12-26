/**
 * Making images with a plan that the person already pays for: ChatGPT, through OpenAI's
 * `codex` program, or Google, through Google's Antigravity program, `agy`.
 *
 * A web page cannot start programs, so whatever hosts the editor does that part, by giving
 * ImageToolsWorkspace an ISubscriptionHost. With none, the editor offers no plans at all.
 * The dev server's implementation is in vite-plugins/subscriptions; the page reaches it
 * through lib/httpSubscriptionHost.ts. Bloom answers the same HTTP calls, and says where in its
 * init message (`subscriptionsUrl` in services/host/BloomHostBridge.ts).
 */

export type SubscriptionProviderId = "chatgpt" | "google";

export type SubscriptionState =
  | "checking"
  | "not-installed"
  | "installing"
  | "signed-out"
  /** The person is signing in, in a browser. */
  | "signing-in"
  | "ready"
  | "error";

export type SubscriptionErrorCode =
  | "not-installed"
  | "not-signed-in"
  /** The person's plan does not include making images. */
  | "not-included-in-plan"
  | "limit-reached"
  | "bad-input"
  /** The provider answered, and the answer held no image. */
  | "no-image"
  /** This provider is already making an image; it makes one at a time. */
  | "busy"
  | "timeout"
  | "failed";

/** One of the plan's limits, as the provider reports it. */
export interface SubscriptionUsageLimit {
  /** What the limit is for, in the provider's words, when it is not for everything. */
  name?: string;
  usedPercent: number;
  /** How long the limit's period is, when the provider says. */
  periodMinutes?: number;
  /** When the used part goes back to zero, in milliseconds since 1970. */
  resetsAt?: number;
}

export interface SubscriptionFailure {
  code: SubscriptionErrorCode;
  /** In English. The editor has translated text for most codes, and shows this for the others. */
  message: string;
  /** What the program printed, for the person to look into. Never holds tokens or emails. */
  details?: string;
  /** For "limit-reached": when images can be made again, in milliseconds since 1970. */
  resetsAt?: number;
}

/** The account that the provider's program is signed in to, as far as the program says. */
export interface SubscriptionSignedInAccount {
  /** Only for showing to the person: not to be logged or saved. */
  email?: string;
  /** The plan's name, such as "Plus". */
  plan?: string;
  workspaceName?: string;
}

export interface SubscriptionStatus {
  providerId: SubscriptionProviderId;
  state: SubscriptionState;
  /** Whether `install` works on this computer. When not, the editor only links to instructions. */
  canInstall: boolean;
  /** While "installing": what the installer has printed so far. */
  log?: string[];
  /** While "installing": how much has been downloaded, when known. */
  downloadedBytes?: number;
  /** While "signing-in": the page to sign in on, when the host leaves opening it to the editor. */
  signInUrl?: string;
  /** When "ready": the plan's limits, for a provider that reports them. */
  usage?: SubscriptionUsageLimit[];
  /** Whenever the program is signed in, also when the plan makes no images. */
  account?: SubscriptionSignedInAccount;
  /** The host is looking at a "ready" provider again, so what stands here may change soon. */
  isRefreshing?: boolean;
  /** When "error": what went wrong, and which of the steps to do again. */
  error?: SubscriptionFailure & { during: "check" | "install" | "sign-in" };
}

export interface SubscriptionImageRequest {
  providerId: SubscriptionProviderId;
  /** Goes to the image model as it is. */
  prompt: string;
  /** Data URLs of PNG, JPEG or WebP images. The image being edited comes first. */
  images: string[];
  /** Such as "16:9". Absent when the image model is to choose the shape. */
  aspectRatio?: string;
}

export interface SubscriptionStatusOptions {
  recheck?: boolean;
  providerId?: SubscriptionProviderId;
}

export interface ISubscriptionHost {
  /**
   * How each provider stands. One that this host does not support is left out. Answers at
   * once, with "checking" for what is not known yet, and the editor asks again.
   *
   * `recheck` with a `providerId` looks at that provider afresh and leaves the others alone.
   * Without one it looks at them all, and then the host may pass over a provider that it found
   * ready a moment ago, because a look can start a slow program. The answer always tells of
   * every provider.
   */
  getStatuses(options?: SubscriptionStatusOptions): Promise<SubscriptionStatus[]>;
  /** Start installing the provider's program. The statuses then tell how it goes. */
  install(providerId: SubscriptionProviderId): Promise<void>;
  /** Start signing in. The statuses then tell how it goes. */
  signIn(providerId: SubscriptionProviderId): Promise<void>;
  /** Stop an install or a sign-in that is under way. */
  cancelSetup(providerId: SubscriptionProviderId): Promise<void>;
  /**
   * Make one image, and give it as a data URL. A host makes one attempt: it never asks the
   * provider again by itself. Rejects with a SubscriptionError, or with an AbortError when
   * `signal` stopped it.
   */
  makeImage(request: SubscriptionImageRequest, options: { signal: AbortSignal }): Promise<string>;
}

export class SubscriptionError extends Error {
  readonly providerId: SubscriptionProviderId;
  readonly code: SubscriptionErrorCode;
  readonly details?: string;
  readonly resetsAt?: number;
  constructor(providerId: SubscriptionProviderId, failure: SubscriptionFailure) {
    super(failure.message);
    this.name = "SubscriptionError";
    this.providerId = providerId;
    this.code = failure.code;
    this.details = failure.details;
    this.resetsAt = failure.resetsAt;
  }
}

/** Failures that every other image of the same run would meet too. */
const RUN_ENDING_CODES: readonly SubscriptionErrorCode[] = [
  "not-installed",
  "not-signed-in",
  "not-included-in-plan",
  "limit-reached",
];

/**
 * Whether a batch must stop at this failure instead of going on to its next image. Google's
 * free allowance is small and its terms leave no room for a program that keeps asking, so
 * there any failure ends the batch.
 */
export const subscriptionFailureEndsBatch = (error: unknown): error is SubscriptionError =>
  error instanceof SubscriptionError &&
  (error.providerId === "google" || RUN_ENDING_CODES.includes(error.code));
