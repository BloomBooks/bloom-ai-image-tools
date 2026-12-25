import { randomUUID } from "node:crypto";
import type { SubscriptionImageJob } from "../../lib/httpSubscriptionHost.ts";
import type { SubscriptionStatus } from "../../lib/subscriptionHost.ts";
import {
  imageKind,
  type InputImage,
  type PlanProvider,
  ProviderError,
  type ReportProgress,
  toFailure,
} from "./provider.ts";

const IMAGE_TIMEOUT_MS = 8 * 60_000;
/** A page that is still there asks about its image every second, or every minute when hidden. */
const FORGOTTEN_AFTER_MS = 3 * 60_000;

type SetupStep = NonNullable<SubscriptionStatus["error"]>["during"];

interface ProviderEntry {
  provider: PlanProvider;
  status: SubscriptionStatus;
  /** The install or sign-in that is under way. */
  setup: AbortController | null;
  checking: Promise<void> | null;
  isMakingImage: boolean;
}

interface Job {
  answer: SubscriptionImageJob;
  controller: AbortController;
  lastAskedAt: number;
}

const isAbort = (error: unknown) => (error as { name?: string } | null)?.name === "AbortError";

const MIME_TYPES: Record<InputImage["extension"], string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

const decodeImage = (dataUrl: unknown): InputImage => {
  const base64 =
    typeof dataUrl === "string" ? /^data:image\/[\w.+-]+;base64,(.+)$/s.exec(dataUrl)?.[1] : null;
  const bytes = Buffer.from(base64 ?? "", "base64");
  const extension = imageKind(bytes);
  if (!extension) {
    throw new ProviderError("bad-input", "An input image is not a PNG, JPEG, GIF or WebP image.");
  }
  return { bytes, extension };
};

/**
 * Keeps how each provider stands, and runs what the page asks for: one setup step and one image
 * at a time for each provider. It never repeats a request that failed.
 */
export class SubscriptionService {
  private readonly entries: ProviderEntry[];
  private readonly jobs = new Map<string, Job>();
  private readonly log: (message: string) => void;
  private readonly watch: NodeJS.Timeout;

  constructor(providers: PlanProvider[], log: (message: string) => void = () => {}) {
    this.log = log;
    this.entries = providers.map((provider) => ({
      provider,
      status: { providerId: provider.id, canInstall: provider.canInstall, state: "checking" },
      setup: null,
      checking: null,
      isMakingImage: false,
    }));
    this.watch = setInterval(() => this.dropForgottenJobs(), 30_000);
    this.watch.unref();
  }

  private entry(providerId: unknown): ProviderEntry {
    const entry = this.entries.find(({ provider }) => provider.id === providerId);
    if (!entry) throw new ProviderError("bad-input", "There is no such provider.");
    return entry;
  }

  private setStatus(entry: ProviderEntry, status: Partial<SubscriptionStatus>) {
    const { id, canInstall } = entry.provider;
    entry.status = { providerId: id, canInstall, state: entry.status.state, ...status };
  }

  private setError(entry: ProviderEntry, during: SetupStep, error: unknown) {
    const failure = isAbort(error)
      ? { code: "timeout" as const, message: "The program did not answer in time." }
      : toFailure(error);
    this.log(`${entry.provider.id}: ${during} failed: ${failure.message} ${failure.details ?? ""}`);
    this.setStatus(entry, { state: "error", error: { ...failure, during } });
  }

  private check(entry: ProviderEntry): Promise<void> {
    entry.checking ??= (async () => {
      // A provider that is ready stays so while it is asked again, for the page not to flicker.
      if (entry.status.state !== "ready") this.setStatus(entry, { state: "checking" });
      try {
        this.setStatus(entry, await entry.provider.check());
      } catch (error) {
        this.setError(entry, "check", error);
      } finally {
        entry.checking = null;
      }
    })();
    return entry.checking;
  }

  getStatuses({ recheck = false } = {}): SubscriptionStatus[] {
    for (const entry of this.entries) {
      if (entry.setup || entry.isMakingImage) continue;
      if (recheck || entry.status.state === "checking") void this.check(entry);
    }
    return this.entries.map(({ status, checking }) =>
      checking && status.state === "ready" ? { ...status, isRefreshing: true } : status,
    );
  }

  private startSetup(
    entry: ProviderEntry,
    step: "install" | "sign-in",
    work: (signal: AbortSignal, report: ReportProgress) => Promise<void>,
  ) {
    if (entry.setup) throw new ProviderError("busy", "This is already under way.");
    const controller = new AbortController();
    entry.setup = controller;
    const lines: string[] = [];
    this.log(`${entry.provider.id}: ${step} started`);
    this.setStatus(entry, { state: step === "install" ? "installing" : "signing-in" });
    const report: ReportProgress = ({ logLine, ...progress }) => {
      if (controller.signal.aborted || entry.setup !== controller) return;
      if (logLine) {
        lines.push(logLine);
        this.log(`${entry.provider.id}: ${logLine}`);
      }
      this.setStatus(entry, {
        ...entry.status,
        ...progress,
        ...(lines.length ? { log: lines.slice(-100) } : {}),
      });
    };
    void (async () => {
      try {
        // A check that began before must not write its answer over this step's progress.
        await entry.checking;
        if (step === "install") this.setStatus(entry, { state: "installing" });
        else this.setStatus(entry, { state: "signing-in" });
        controller.signal.throwIfAborted();
        await work(controller.signal, report);
        entry.setup = null;
        this.setStatus(entry, { state: "checking" });
        await this.check(entry);
        this.log(`${entry.provider.id}: ${step} ended, now ${entry.status.state}`);
      } catch (error) {
        entry.setup = null;
        if (controller.signal.aborted) {
          this.log(`${entry.provider.id}: ${step} cancelled`);
          this.setStatus(entry, { state: "checking" });
          await this.check(entry);
        } else {
          this.setError(entry, step, error);
        }
      }
    })();
  }

  install(providerId: unknown) {
    const entry = this.entry(providerId);
    const { provider } = entry;
    if (!provider.install || !provider.canInstall) {
      throw new ProviderError("bad-input", "This program cannot be installed from here.");
    }
    this.startSetup(entry, "install", (signal, report) => provider.install!(signal, report));
  }

  signIn(providerId: unknown) {
    const entry = this.entry(providerId);
    this.startSetup(entry, "sign-in", (signal, report) => entry.provider.signIn(signal, report));
  }

  cancelSetup(providerId: unknown) {
    this.entry(providerId).setup?.abort();
  }

  /** Starts making an image, and gives the id to ask about it with. */
  startImage(request: {
    providerId?: unknown;
    prompt?: unknown;
    images?: unknown;
    aspectRatio?: unknown;
  }): string {
    const entry = this.entry(request.providerId);
    const { prompt, images, aspectRatio } = request;
    if (typeof prompt !== "string" || !prompt.trim() || !Array.isArray(images)) {
      throw new ProviderError("bad-input", "An image request needs a prompt and a list of images.");
    }
    if (
      aspectRatio !== undefined &&
      !(typeof aspectRatio === "string" && /^\d{1,2}:\d{1,2}$/.test(aspectRatio))
    ) {
      throw new ProviderError("bad-input", "The aspect ratio must look like 16:9.");
    }
    if (entry.isMakingImage) {
      throw new ProviderError("busy", "This provider is still making another image.");
    }
    const inputs = images.map(decodeImage);

    const jobId = randomUUID();
    const controller = new AbortController();
    const job: Job = { answer: { state: "running" }, controller, lastAskedAt: Date.now() };
    this.jobs.set(jobId, job);
    entry.isMakingImage = true;
    let isTimedOut = false;
    const timer = setTimeout(() => {
      isTimedOut = true;
      controller.abort();
    }, IMAGE_TIMEOUT_MS);
    const startedAt = Date.now();
    this.log(`${entry.provider.id}: making an image (${inputs.length} input images)`);
    void entry.provider
      .makeImage({ prompt, images: inputs, aspectRatio }, controller.signal)
      .then((bytes) => {
        const kind = imageKind(bytes);
        if (!kind) throw new ProviderError("no-image", "The provider's file is not an image.");
        const image = `data:${MIME_TYPES[kind]};base64,${bytes.toString("base64")}`;
        job.answer = { state: "done", image };
        this.log(`${entry.provider.id}: image made in ${Date.now() - startedAt} ms`);
      })
      .catch((error: unknown) => {
        const failure = isTimedOut
          ? { code: "timeout" as const, message: "No image arrived in the time allowed." }
          : isAbort(error)
            ? { code: "failed" as const, message: "Cancelled." }
            : toFailure(error);
        job.answer = { state: "failed", error: failure };
        this.log(
          `${entry.provider.id}: no image: ${failure.code}: ${failure.message} ` +
            ("details" in failure ? (failure.details ?? "") : ""),
        );
      })
      .finally(() => {
        clearTimeout(timer);
        entry.isMakingImage = false;
      });
    return jobId;
  }

  getJob(jobId: unknown): SubscriptionImageJob {
    const job = this.jobs.get(String(jobId));
    if (!job) throw new ProviderError("failed", "There is no such image request.");
    job.lastAskedAt = Date.now();
    if (job.answer.state !== "running") this.jobs.delete(String(jobId));
    return job.answer;
  }

  cancelJob(jobId: unknown) {
    this.jobs.get(String(jobId))?.controller.abort();
    this.jobs.delete(String(jobId));
  }

  private dropForgottenJobs(now = Date.now()) {
    for (const [jobId, job] of this.jobs) {
      if (now - job.lastAskedAt > FORGOTTEN_AFTER_MS) this.cancelJob(jobId);
    }
  }

  /** Stops everything that this service started. */
  dispose() {
    clearInterval(this.watch);
    for (const entry of this.entries) entry.setup?.abort();
    for (const jobId of this.jobs.keys()) this.cancelJob(jobId);
  }
}
