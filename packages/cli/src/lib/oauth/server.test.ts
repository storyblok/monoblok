import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { startCallbackServer } from "./server";

const PATH = "/oauth/callback";
const STATE = "state-abc";
// Like a browser arriving after consent, retry until the callback server listens.
const callback = async (port: number, query: string, retries = 50): Promise<Response> => {
  try {
    return await fetch(`http://127.0.0.1:${port}${PATH}${query}`);
  } catch (error) {
    if (retries === 0) {
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    return callback(port, query, retries - 1);
  }
};

describe("startCallbackServer", () => {
  it("should resolve with code and state and serve a 200 success page", async () => {
    const pending = (await startCallbackServer(4917, PATH, STATE, "us")).callback;
    const response = await callback(4917, "?code=auth-code&state=state-abc");

    expect(response.status).toBe(200);
    await expect(pending).resolves.toEqual({ code: "auth-code", state: "state-abc" });
  });

  it("should send the user back to the terminal without claiming the login is complete", async () => {
    const pending = (await startCallbackServer(4925, PATH, STATE, "us")).callback;
    const page = await (await callback(4925, "?code=auth-code&state=state-abc")).text();
    await pending;

    // The CLI still exchanges the code after this page is served, and that can fail.
    expect(page).toMatch(/return to the terminal/i);
    expect(page).not.toMatch(/received|success|complete/i);
  });

  it("should serve a non-200 page and reject when the callback carries an error", async () => {
    // Attach the rejection assertion before triggering the callback so the
    // rejection is handled the moment it settles.
    const rejected = expect(
      (await startCallbackServer(4918, PATH, STATE, "us")).callback,
    ).rejects.toThrow(/access_denied.*Run `storyblok login --oauth --region us` again/);
    const response = await callback(
      4918,
      "?error=access_denied&error_description=denied&state=state-abc",
    );

    expect(response.status).toBe(400);
    await rejected;
  });

  it("should explain which process blocks the callback port when it is already in use", async () => {
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(4920, "127.0.0.1", resolve));

    try {
      // The holder lookup shells out to lsof/netstat, which may be unavailable in CI, so the
      // assertion covers the always-present parts: the port, the cause, and the way out.
      await expect(startCallbackServer(4920, PATH, STATE, "us")).rejects.toThrow(
        /Port 4920 is already in use .*run `storyblok login --oauth --region us` again/s,
      );
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });

  it.for([
    ["every address", undefined],
    ["the IPv6 loopback address", "::1"],
  ])(
    "should explain which process blocks the callback port when it listens on %s",
    async ([, host], context) => {
      const blocker = createServer();
      const listening = await new Promise<boolean>((resolve) => {
        blocker.once("error", () => resolve(false));
        blocker.listen(4927, host, () => resolve(true));
      });
      if (!listening) {
        context.skip("this host has no IPv6 loopback address");
      }

      try {
        // A browser resolving localhost to ::1 would reach the blocker, so the login would
        // wait for a callback that never arrives.
        await expect(startCallbackServer(4927, PATH, STATE, "us", 1000)).rejects.toThrow(
          /Port 4927 is already in use/,
        );
      } finally {
        await new Promise<void>((resolve) => blocker.close(() => resolve()));
      }
    },
  );

  it("should serve a non-200 page and reject when code or state is missing", async () => {
    const rejected = expect(
      (await startCallbackServer(4919, PATH, STATE, "us")).callback,
    ).rejects.toThrow(
      /without an authorization code.*Run `storyblok login --oauth --region us` again/,
    );
    const response = await callback(4919, "?state=state-abc");

    expect(response.status).toBe(400);
    await rejected;
  });

  it.each([
    ["an error for another state", 4921, "?error=access_denied&state=forged"],
    ["a code for another state", 4923, "?code=forged-code&state=forged"],
    ["no state", 4924, "?error=access_denied"],
  ])("should ignore a callback with %s and keep waiting for its own", async (_, port, query) => {
    const pending = (await startCallbackServer(port, PATH, STATE, "us")).callback;

    expect((await callback(port, query)).status).toBe(400);
    await callback(port, "?code=auth-code&state=state-abc");

    await expect(pending).resolves.toEqual({ code: "auth-code", state: "state-abc" });
  });

  it("should strip terminal control sequences from the reported error", async () => {
    const pending = (await startCallbackServer(4922, PATH, STATE, "us")).callback.then(
      () => undefined,
      (error: Error) => error,
    );
    const description = encodeURIComponent("\u001b[2J\u001b]0;pwned\u0007\rdenied\b");
    await callback(4922, `?error=access_denied&error_description=${description}&state=state-abc`);

    const error = await pending;
    expect(error?.message).toContain("denied");
    const controlCharacters = [...(error?.message ?? "")].filter((char) => char < " ");
    expect(controlCharacters).toEqual([]);
  });

  it("should tell the user how to retry when no callback arrives in time", async () => {
    await expect((await startCallbackServer(4926, PATH, STATE, "us", 10)).callback).rejects.toThrow(
      /Run `storyblok login --oauth --region us` again/,
    );
  });

  it("should stop listening once closed so the port is free again", async () => {
    const listener = await startCallbackServer(4928, PATH, STATE, "us");
    listener.close();

    // A second bind on the same port only succeeds if the first server really let it go.
    const reopened = await startCallbackServer(4928, PATH, STATE, "us");
    reopened.close();
  });
});
