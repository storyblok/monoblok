import { createServer } from "node:http";
import { connect } from "node:net";
import { stripVTControlCharacters } from "node:util";
import { CommandError } from "../../utils";
import { OAUTH_CALLBACK_TIMEOUT_MS } from "./constants";
import { describePortConflict } from "./port";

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
  "This page does not belong to the login the CLI is waiting for. Return to the terminal.",
);

/**
 * Resolves with the authorization code of the first callback that carries `expectedState`.
 * Callbacks for any other state are turned away without ending the wait, so another page
 * cannot abort the login.
 */
export const waitForCallback = async (
  port: number,
  path: string,
  expectedState: string,
  timeoutMs = OAUTH_CALLBACK_TIMEOUT_MS,
): Promise<{ code: string; state: string }> => {
  if (await isPortTaken(port)) {
    throw new CommandError(await describePortConflict(port));
  }

  return new Promise((resolve, reject) => {
    let timer: NodeJS.Timeout;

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
        reject(error);
      };

      const error = url.searchParams.get("error");
      if (error) {
        const description = url.searchParams.get("error_description") ?? "no description";
        fail(
          new CommandError(
            stripVTControlCharacters(`Authorization failed: ${error} — ${description}`),
          ),
        );
        return;
      }
      const code = url.searchParams.get("code");
      if (!code) {
        fail(
          new CommandError(
            "The browser returned to the CLI without an authorization code. Run `storyblok login --oauth` again.",
          ),
        );
        return;
      }

      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(CALLBACK_PAGE);
      resolve({ code, state });
    });

    timer = setTimeout(() => {
      server.close();
      reject(
        new CommandError(
          "The browser did not return an authorization in time. Run `storyblok login --oauth` again.",
        ),
      );
    }, timeoutMs);
    timer.unref?.();

    server.on("error", (err) => {
      clearTimeout(timer);
      if ((err as NodeJS.ErrnoException).code === "EADDRINUSE") {
        describePortConflict(port).then(
          (message) => reject(new CommandError(message)),
          () => reject(err),
        );
        return;
      }
      reject(err);
    });
    // Bind to loopback only so the authorization code is never accepted from other hosts.
    server.listen(port, "127.0.0.1");
  });
};
