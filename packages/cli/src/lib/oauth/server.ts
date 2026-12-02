import { createServer } from "node:http";
import { connect } from "node:net";
import type { RegionCode } from "../../constants";
import { CommandError } from "../../utils";
import { OAUTH_CALLBACK_TIMEOUT_MS } from "./constants";
import { toPrintable } from "./printable";
import { loginCommandFor } from "./space-guard";

const LOOPBACK_HOSTS = ["127.0.0.1", "::1"];
const PROBE_TIMEOUT_MS = 1000;

// Refused, unreachable (a host without IPv6) and timed-out connections all mean nobody listens.
const acceptsConnections = (host: string, port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect({ host, port });
    const settle = (accepted: boolean): void => {
      socket.destroy();
      resolve(accepted);
    };
    socket.setTimeout(PROBE_TIMEOUT_MS, () => settle(false));
    socket.once("connect", () => settle(true));
    socket.once("error", () => settle(false));
  });

// Binding 127.0.0.1 succeeds next to a server listening on every address (the default for
// a Node or Python dev server), yet a browser resolving localhost to ::1 reaches that server
// instead of the CLI. So ask both loopback addresses whether anything already answers.
const isPortTaken = async (port: number): Promise<boolean> => {
  const results = await Promise.all(LOOPBACK_HOSTS.map((host) => acceptsConnections(host, port)));
  return results.includes(true);
};

// The OAuth app registers one exact redirect URI, so the CLI cannot fall back to a free port.
const portConflict = (port: number, loginCommand: string): CommandError => {
  const findHolder =
    process.platform === "win32"
      ? `netstat -ano -p TCP | findstr :${port}`
      : `lsof -nP -iTCP:${port} -sTCP:LISTEN`;
  return new CommandError(
    `Port ${port} is already in use, so the CLI cannot receive the OAuth callback. ` +
      `Find the process with \`${findHolder}\`, stop it, and run \`${loginCommand}\` again.`,
  );
};

const page = (heading: string, message: string): string =>
  `<!doctype html><html><body style="font-family: sans-serif; text-align: center; padding-top: 4rem;">
<h1>${heading}</h1><p>${message}</p>
</body></html>`;

// Served before the CLI exchanges the code, which can still fail, so it claims nothing.
const CALLBACK_PAGE = page(
  "Storyblok CLI",
  "Return to the terminal to finish logging in. You can close this tab.",
);
const ERROR_PAGE = page(
  "Storyblok CLI",
  "Authorization failed. You can close this tab and return to the terminal.",
);

const FOREIGN_STATE_PAGE = page(
  "Storyblok CLI",
  "This authorization is not for the login the CLI is waiting for, so the CLI ignored it. Authorize again from the link in your terminal.",
);

export interface CallbackListener {
  /** Settles when the browser returns with this login's `state`, or the wait times out. */
  callback: Promise<{ code: string; state: string }>;
  /** Stops listening. Safe to call after `callback` has already settled. */
  close: () => void;
}

/**
 * Binds the loopback callback server and resolves once it is listening, so a port conflict
 * fails before the user is sent to the consent page. `callback` settles with the code of the
 * first callback carrying `expectedState`; callbacks for any other state are turned away
 * without ending the wait, so another page cannot abort the login.
 */
export const startCallbackServer = async (
  port: number,
  path: string,
  expectedState: string,
  region: RegionCode,
  timeoutMs = OAUTH_CALLBACK_TIMEOUT_MS,
): Promise<CallbackListener> => {
  const loginCommand = loginCommandFor(region);
  if (await isPortTaken(port)) {
    throw portConflict(port, loginCommand);
  }

  return new Promise((ready, failToStart) => {
    let listening = false;
    let timer: NodeJS.Timeout;
    let settleCallback: (result: { code: string; state: string }) => void;
    let failCallback: (error: Error) => void;
    const callback = new Promise<{ code: string; state: string }>((resolve, reject) => {
      settleCallback = resolve;
      failCallback = reject;
    });

    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", `http://localhost:${port}`);
      if (url.pathname !== path) {
        res.writeHead(404);
        res.end();
        return;
      }

      const state = url.searchParams.get("state");
      if (state !== expectedState) {
        res.writeHead(400, { "Content-Type": "text/html" });
        res.end(FOREIGN_STATE_PAGE);
        return;
      }

      server.close();
      clearTimeout(timer);

      const fail = (error: CommandError): void => {
        res.writeHead(400, { "Content-Type": "text/html" });
        res.end(ERROR_PAGE);
        failCallback(error);
      };

      const error = url.searchParams.get("error");
      if (error) {
        const description = url.searchParams.get("error_description");
        const reason = toPrintable(description ? `${error}: ${description}` : error);
        fail(
          new CommandError(
            `The authorization in the browser failed (${reason}). Run \`${loginCommand}\` again.`,
          ),
        );
        return;
      }
      const code = url.searchParams.get("code");
      if (!code) {
        fail(
          new CommandError(
            `The browser returned to the CLI without an authorization code. Run \`${loginCommand}\` again.`,
          ),
        );
        return;
      }

      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(CALLBACK_PAGE);
      settleCallback({ code, state });
    });

    server.on("error", (err) => {
      clearTimeout(timer);
      const reject = listening ? failCallback : failToStart;
      if ((err as NodeJS.ErrnoException).code === "EADDRINUSE") {
        reject(portConflict(port, loginCommand));
        return;
      }
      reject(err);
    });

    server.on("listening", () => {
      listening = true;
      timer = setTimeout(() => {
        server.close();
        failCallback(
          new CommandError(
            `The browser did not return an authorization in time. Run \`${loginCommand}\` again.`,
          ),
        );
      }, timeoutMs);
      timer.unref?.();
      ready({
        callback,
        close: () => {
          clearTimeout(timer);
          server.close();
        },
      });
    });

    // Bind to loopback only so the authorization code is never accepted from other hosts.
    server.listen(port, "127.0.0.1");
  });
};
