import React from "react";
import {
  handleHeadlessRequest,
  HeadlessRefusalError,
  type HeadlessRefusal,
  type HeadlessReply,
  type HeadlessRequest,
} from "../lib/headlessRuns";
import { createHttpHostFiles } from "../services/host/BloomHostBridge";

export type HeadlessStatus =
  | { state: "running"; done: number; total: number }
  | { state: "done"; reply: HeadlessReply }
  | { state: "failed"; error: string; reason?: HeadlessRefusal["reason"] };

/**
 * What a host that loads the app with `?mode=bloom-headless` finds on `window`. It is made
 * for a host that can only evaluate scripts in the page: `start` returns at once, and the
 * host then reads `statusJson` until the state is "done" or "failed".
 */
export interface HeadlessApi {
  start: (request: HeadlessRequest) => void;
  /** A HeadlessStatus as JSON. */
  statusJson: () => string;
}

declare global {
  interface Window {
    bloomAiImageToolsHeadless?: HeadlessApi;
  }
}

/** Makes the API for a host. One request at a time. */
const createHeadlessApi = (): HeadlessApi => {
  let status: HeadlessStatus | null = null;
  return {
    start(request) {
      if (status?.state === "running") throw new Error("A request is already running.");
      status = { state: "running", done: 0, total: 0 };
      const { httpBase, sessionToken } = request.init;
      handleHeadlessRequest(
        request,
        createHttpHostFiles(() => ({ httpBase, sessionToken })),
        (done, total) => {
          status = { state: "running", done, total };
        },
      ).then(
        (reply) => {
          status = { state: "done", reply };
        },
        (error: unknown) => {
          status = {
            state: "failed",
            error: error instanceof Error ? error.message : String(error),
            reason: error instanceof HeadlessRefusalError ? error.reason : undefined,
          };
        },
      );
    },
    statusJson: () => JSON.stringify(status),
  };
};

/** The app with no interface: it only offers window.bloomAiImageToolsHeadless to the host. */
export const HeadlessHost: React.FunctionComponent = () => {
  React.useEffect(() => {
    window.bloomAiImageToolsHeadless = createHeadlessApi();
    return () => {
      delete window.bloomAiImageToolsHeadless;
    };
  }, []);
  return null;
};
