// Saves cases.json as the person edits it: once typing pauses for
// AUTOSAVE_DELAY_MS, one save at a time, each against the version the last save
// returned, so that quick edits never trip the check that the file has not
// changed on disk. Edits that have errors are not written; they are saved once
// the errors are fixed. Kept apart from the page so that it can be tested
// without React.

/** How long typing pauses before an edit is saved. */
export const AUTOSAVE_DELAY_MS = 500;

export type AutosaveState =
  /** Every edit is in the file. */
  | { kind: "saved" }
  /** An edit waits for the typing to pause. */
  | { kind: "waiting" }
  | { kind: "saving" }
  /** The edits have errors, so they are not written. */
  | { kind: "blocked" }
  /** The last save was refused; the next edit tries again. */
  | { kind: "failed"; error: unknown };

/**
 * Whether closing the page now could lose an edit, so the browser should ask
 * first: an edit still waiting or being saved (the browser may cancel its
 * request as the page goes), or one that could not be saved.
 */
export const closingCouldLoseEdits = (state: AutosaveState): boolean =>
  state.kind === "waiting" ||
  state.kind === "saving" ||
  state.kind === "blocked" ||
  state.kind === "failed";

export interface AutosaverOptions<T> {
  /** What the file holds now, and its version. */
  saved: T;
  version: string;
  /** Writes `value` over the file at `baseVersion`; resolves to the file's new version. */
  save: (value: T, baseVersion: string) => Promise<string>;
  /** Whether `value` is free of the errors that stop a save. */
  canSave: (value: T) => boolean;
  onState: (state: AutosaveState) => void;
  delayMs?: number;
  same?: (a: T, b: T) => boolean;
}

export interface Autosaver<T> {
  /** Records an edit; it is saved once edits pause. */
  edit: (value: T) => void;
  /** Saves any edit now; resolves to whether every edit is in the file. */
  flush: () => Promise<boolean>;
  /** Starts over from what the file holds, after the page reads it again. */
  reset: (saved: T, version: string) => void;
  /** Stops the timer, for when the page goes away. */
  dispose: () => void;
}

export const createAutosaver = <T>(options: AutosaverOptions<T>): Autosaver<T> => {
  const delay = options.delayMs ?? AUTOSAVE_DELAY_MS;
  const same = options.same ?? ((a: T, b: T) => JSON.stringify(a) === JSON.stringify(b));
  let saved = options.saved;
  let version = options.version;
  let latest = options.saved;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | null = null;
  // Bumped by reset, so a save that was going when the file was read again
  // does not overwrite the version that the read returned.
  let generation = 0;

  const set = (state: AutosaveState) => options.onState(state);
  const stopTimer = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  const saveLatest = async (): Promise<void> => {
    while (inFlight) await inFlight;
    if (same(latest, saved)) {
      if (timer === undefined) set({ kind: "saved" });
      return;
    }
    if (!options.canSave(latest)) {
      set({ kind: "blocked" });
      return;
    }
    const value = latest;
    const myGeneration = generation;
    set({ kind: "saving" });
    const attempt = options.save(value, version);
    // What other saves wait on: it settles with the save, and never rejects.
    inFlight = attempt.then(
      () => undefined,
      () => undefined,
    );
    try {
      const next = await attempt;
      if (myGeneration !== generation) return;
      version = next;
      saved = value;
    } catch (error) {
      if (myGeneration === generation) set({ kind: "failed", error });
      return;
    } finally {
      inFlight = null;
    }
    // Edits made while this save was going wait for their own timer, unless
    // there is none (a flush), in which case they go now.
    if (timer !== undefined) set({ kind: "waiting" });
    else await saveLatest();
  };

  return {
    edit: (value) => {
      latest = value;
      stopTimer();
      if (same(latest, saved)) {
        if (!inFlight) set({ kind: "saved" });
        return;
      }
      if (!options.canSave(latest)) {
        set({ kind: "blocked" });
        return;
      }
      set({ kind: "waiting" });
      timer = setTimeout(() => {
        timer = undefined;
        void saveLatest();
      }, delay);
    },
    flush: async () => {
      stopTimer();
      await saveLatest();
      return same(latest, saved);
    },
    reset: (value, nextVersion) => {
      stopTimer();
      generation += 1;
      saved = value;
      latest = value;
      version = nextVersion;
      set({ kind: "saved" });
    },
    dispose: stopTimer,
  };
};
