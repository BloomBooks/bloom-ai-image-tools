import { describe, expect, it } from "vitest";
import { findReasonToRefuse } from "../requestGuard";

const fromTheApp = {
  method: "POST",
  socket: { remoteAddress: "127.0.0.1" },
  headers: {
    host: "localhost:3000",
    origin: "http://localhost:3000",
    "content-type": "application/json",
    "sec-fetch-site": "same-origin",
    "x-bloom-subscriptions": "1",
  },
};
const withHeaders = (headers: Record<string, string | undefined>) => ({
  ...fromTheApp,
  headers: { ...fromTheApp.headers, ...headers },
});

describe("findReasonToRefuse", () => {
  it("lets the app's own page through", () => {
    expect(findReasonToRefuse(fromTheApp)).toBeNull();
    expect(
      findReasonToRefuse({
        ...withHeaders({ host: "[::1]:3000", origin: "http://[::1]:3000" }),
        socket: { remoteAddress: "::1" },
      }),
    ).toBeNull();
  });

  it.each([
    ["another computer", { ...fromTheApp, socket: { remoteAddress: "192.168.1.20" } }],
    ["no address", { ...fromTheApp, socket: {} }],
    [
      "a site whose name points at this computer",
      withHeaders({ host: "evil.example:3000", origin: "http://evil.example:3000" }),
    ],
    [
      "a name that starts like localhost",
      withHeaders({ host: "localhost.evil.example", origin: "http://localhost.evil.example" }),
    ],
    ["another site", withHeaders({ origin: "https://evil.example" })],
    ["another program's page on this computer", withHeaders({ origin: "http://localhost:5173" })],
    ["a page without an origin", withHeaders({ origin: "null" })],
    ["no Origin header", withHeaders({ origin: undefined })],
    ["a browser that says it is cross-site", withHeaders({ "sec-fetch-site": "cross-site" })],
    ["a form", withHeaders({ "content-type": "text/plain" })],
    ["no custom header", withHeaders({ "x-bloom-subscriptions": undefined })],
    ["a GET", { ...fromTheApp, method: "GET" }],
  ])("refuses %s", (_name, request) => {
    expect(findReasonToRefuse(request)).toEqual(expect.any(String));
  });
});
