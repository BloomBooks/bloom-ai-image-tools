import { writeFile } from "node:fs/promises";
import path from "node:path";
import { type ImageFileType, sniffImageType } from "../../lib/imageSignature.ts";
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

/** The kinds of image that the page can show, which are the ones that go in and out. */
const WEB_IMAGE_TYPES = ["png", "jpeg", "webp", "gif"] as const satisfies ImageFileType[];
export type WebImageType = (typeof WEB_IMAGE_TYPES)[number];

/** What kind of image these bytes are; null for a kind that the page cannot show. */
export const webImageType = (bytes: Buffer): WebImageType | null => {
  const type = sniffImageType(bytes);
  return WEB_IMAGE_TYPES.find((candidate) => candidate === type) ?? null;
};

export interface InputImage {
  bytes: Buffer;
  type: WebImageType;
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

export type SetupWork = (signal: AbortSignal, report: ReportProgress) => Promise<void>;

/** One company's program. Every method that fails throws, a ProviderError when it can say why. */
export interface PlanProvider {
  id: SubscriptionProviderId;
  check(): Promise<CheckResult>;
  /** Resolves when the program is installed. Absent where it cannot be installed from here. */
  install?: SetupWork;
  /** Resolves when the person has signed in. */
  signIn: SetupWork;
  /** Asks for one image, once. */
  makeImage(request: ProviderImageRequest, signal: AbortSignal): Promise<Buffer>;
  /** Stops every program that it has running, before returning. */
  dispose(): void;
}

/** Writes the input images of a request into its folder, and gives their paths in order. */
export const writeInputImages = async (folder: string, images: InputImage[]): Promise<string[]> => {
  const paths: string[] = [];
  for (const [index, { bytes, type }] of images.entries()) {
    const file = path.join(folder, `input-${index + 1}.${type === "jpeg" ? "jpg" : type}`);
    await writeFile(file, bytes);
    paths.push(file);
  }
  return paths;
};
