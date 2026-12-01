import { createServer } from "node:http";
import { stripVTControlCharacters } from "node:util";
import { CommandError } from "../../utils";
import { OAUTH_CALLBACK_TIMEOUT_MS } from "./constants";
import { describePortConflict } from "./port";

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
export const waitForCallback = (
  port: number,
  path: string,
  expectedState: string,
  timeoutMs = OAUTH_CALLBACK_TIMEOUT_MS,
): Promise<{ code: string; state: string }> => {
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
