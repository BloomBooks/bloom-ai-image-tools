import type {
  SubscriptionErrorCode,
  SubscriptionFailure,
  SubscriptionProviderId,
  SubscriptionStatus,
} from "../../lib/subscriptionHost.ts";

/** A failure that the page is told about. */
export class ProviderError extends Error {
  readonly failure: SubscriptionFailure;
  constructor(
    code: SubscriptionErrorCode,
    message: string,
    extra: { details?: string; resetsAt?: number } = {},
  ) {
    super(message);
    this.name = "ProviderError";
    this.failure = { code, message, ...extra };
  }
}

export const toFailure = (error: unknown): SubscriptionFailure =>
  error instanceof ProviderError
    ? error.failure
    : { code: "failed", message: error instanceof Error ? error.message : String(error) };

/**
 * What a provider's programs say when asked how things stand. "error" is for an account that
 * cannot be used, which the page should show together with the reason.
 */
export type CheckResult = Pick<SubscriptionStatus, "usage" | "account" | "error"> & {
  state: "not-installed" | "signed-out" | "ready" | "error";
};

export interface InputImage {
  bytes: Buffer;
  extension: "png" | "jpg" | "webp" | "gif";
}

export interface ProviderImageRequest {
  prompt: string;
  images: InputImage[];
  aspectRatio?: string;
}

/** Tells the page how a step goes. */
export type ReportProgress = (
  progress: Pick<SubscriptionStatus, "downloadedBytes" | "signInUrl"> & { logLine?: string },
) => void;

/** One company's program. Every method that fails throws, a ProviderError when it can say why. */
export interface PlanProvider {
  id: SubscriptionProviderId;
  canInstall: boolean;
  check(): Promise<CheckResult>;
  /** Resolves when the program is installed. */
  install?(signal: AbortSignal, report: ReportProgress): Promise<void>;
  /** Resolves when the person has signed in. */
  signIn(signal: AbortSignal, report: ReportProgress): Promise<void>;
  /** Asks for one image, once. */
  makeImage(request: ProviderImageRequest, signal: AbortSignal): Promise<Buffer>;
}

const startsWith = (bytes: Buffer, signature: number[]) =>
  signature.every((value, index) => bytes[index] === value);

/** What kind of image these bytes are, by their signature and never by a file name; else null. */
export const imageKind = (bytes: Buffer): InputImage["extension"] | null => {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])) return "png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "jpg";
  if (bytes.toString("latin1", 0, 4) === "GIF8") return "gif";
  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP")
    return "webp";
  return null;
};
