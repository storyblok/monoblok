import { beforeEach, vi } from "vitest";
import { vol } from "memfs";
import type { RegionCode } from "../src/constants";
import { resetTelemetryRun } from "../src/lib/telemetry/run";
import type { SessionState } from "../src/session";

vi.mock("node:fs");
vi.mock("node:fs/promises");

// Keeps command tests from prompting for consent when run from a terminal.
process.env.DO_NOT_TRACK = "1";

export const loggedOutSessionState = (): SessionState => ({
  isLoggedIn: false,
});
export const loggedInSessionState = (): SessionState => ({
  isLoggedIn: true,
  password: "valid-token",
  region: "eu",
  envLogin: false,
  authType: 'pat',
});
const sessionApi = {
  state: loggedInSessionState(),
  initializeSession: vi.fn(() => {
    sessionApi.state = loggedInSessionState();
  }),
  updateSession: vi.fn((login: string, password: string, region: RegionCode) => {
    sessionApi.state.isLoggedIn = true;
    sessionApi.state.login = login;
    sessionApi.state.password = password;
    sessionApi.state.region = region;
  }),
  persistCredentials: vi.fn().mockResolvedValue(undefined),
  clearOAuthSession: vi.fn().mockResolvedValue(undefined),
};

vi.mock("../src/session.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/session")>();
  return {
    ...actual,
    session: () => sessionApi,
  };
});

vi.mock("../src/lib/config/store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/config/store")>();
  // Disable the rate limiter in tests so per-second throttling does not slow down fake-timer tests.
  actual.setActiveConfig({
    ...actual.getActiveConfig(),
    api: { ...actual.getActiveConfig().api, rateLimit: -1 },
  });
  return {
    ...actual,
    setActiveConfig: (config: import("../src/lib/config/types").ResolvedCliConfig) =>
      actual.setActiveConfig({ ...config, api: { ...config.api, rateLimit: -1 } }),
  };
});

beforeEach(() => {
  vol.reset();
  process.exitCode = undefined;
  resetTelemetryRun();
});
