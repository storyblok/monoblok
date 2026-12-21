import chalk from "chalk";
import { MultiBar, Presets } from "cli-progress";
import { Spinner } from "@topcli/spinner";
import { colorPalette } from "../../constants";
import { DEFAULT_GLOBAL_CONFIG } from "../config/defaults";
import { capitalize } from "../../utils/format";
import { getRuntimeErrorExitCode } from "../../utils/error/exit-code";
import { recordTelemetryError } from "../telemetry/run";
import { getStderrTarget, getStdoutTarget } from "./stream-target";

interface InfoOptions {
  header?: boolean;
  margin?: boolean;
}

interface ErrorOptions {
  header?: boolean;
  margin?: boolean;
}

export interface CLISpinner {
  succeed: (text?: string) => void;
  failed: (text?: string) => void;
  readonly elapsedTime: number;
}

export interface ProgressBar {
  increment: (count?: number) => void;
  setTotal: (total: number) => void;
  stop: () => void;
}

let stdoutEpipeGuarded = false;
const stdoutClosedListeners = new Set<() => void>();
let stdoutClosed = false;

/**
 * Subscribes to "the reader on the other end of stdout has gone away".
 *
 * Arms the `EPIPE` guard eagerly rather than waiting for the first write, so a
 * producer that wants to stop early is listening before it has anything to
 * emit. Returns an unsubscribe function; fires at most once.
 */
export function onStdoutClosed(listener: () => void): () => void {
  guardStdoutEpipe();
  if (stdoutClosed) {
    listener();
    return () => {};
  }
  stdoutClosedListeners.add(listener);
  return () => stdoutClosedListeners.delete(listener);
}

/**
 * Installs a one-time `EPIPE` guard on stdout.
 *
 * A downstream reader that exits early (`… --format json | head -5`) closes the
 * pipe while the write is still in flight. Node reports that asynchronously as an
 * `'error'` event on `process.stdout`; unhandled, it crashes with a stack trace
 * and exit code 1 — overwriting the exit code the command computed, so a clean
 * run looks like a failure to CI. There is nothing left to write, so EPIPE is
 * swallowed.
 *
 * Any other stdout error is reported as a runtime error. Rethrowing it here would land
 * in the same trap the guard exists to avoid: a throw inside an `'error'`
 * listener is an uncaught exception, so the stack trace and clobbered exit code
 * come back for every `code` that is not EPIPE.
 */
function guardStdoutEpipe(ui?: UI): void {
  if (stdoutEpipeGuarded) {
    return;
  }
  stdoutEpipeGuarded = true;
  process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EPIPE") {
      // Nothing left to write, but a producer still mid-run needs telling: it
      // would otherwise keep fetching a whole scope for a reader that has left.
      stdoutClosed = true;
      for (const listener of stdoutClosedListeners) {
        listener();
      }
      stdoutClosedListeners.clear();
      return;
    }
    recordTelemetryError(error);
    (ui ?? getUI()).error(`Failed to write to stdout: ${error.message}`);
    // Set here because the write already failed: the document on stdout is
    // truncated, and a consumer must not read the command's own exit code as
    // success.
    process.exitCode = getRuntimeErrorExitCode();
  });
}

const noopProgressBar: ProgressBar = {
  increment: () => {},
  setTotal: () => {},
  stop: () => {},
};

const noopSpinner: CLISpinner = {
  failed: (_title?: string) => {},
  succeed: (_title?: string) => {},
  elapsedTime: 0,
};

function createMultiBar(): MultiBar {
  return new MultiBar(
    {
      clearOnComplete: false,
      format: `${chalk.bold(" {title} ")} ${chalk.hex(colorPalette.PRIMARY)("[{bar}]")} {percentage}% | {eta_formatted} | {value}/{total} processed`,
      etaBuffer: 60,
    },
    Presets.rect,
  );
}

export class UI {
  private console: Pick<typeof console, "log" | "info" | "warn" | "error"> | null;
  private enabled: boolean;
  private multiBar: MultiBar | null;
  /** Whether a bar was drawn since the last stop: stopping an empty MultiBar still writes. */
  private hasBars = false;

  constructor({ enabled }: { enabled: boolean }) {
    this.enabled = enabled;
    this.console = null;
    this.multiBar = null;
    this.applyEnabled(enabled);
  }

  /** Update the enabled state (called by getUI when preAction resolves config). */
  setEnabled(enabled: boolean) {
    if (this.enabled === enabled) {
      return;
    }
    this.applyEnabled(enabled);
  }

  private applyEnabled(enabled: boolean) {
    this.enabled = enabled;
    // Redirect all output to stderr. We wrap the global console methods instead
    // of using `new console.Console(process.stderr)` so test spies on the global
    // console object still capture output.
    this.console = enabled
      ? {
          log: (...args: unknown[]) => console.error(...args),
          info: (...args: unknown[]) => console.error(...args),
          warn: (...args: unknown[]) => console.warn(...args),
          error: (...args: unknown[]) => console.error(...args),
        }
      : null;
    this.multiBar = enabled ? createMultiBar() : null;
  }

  /**
   * The `Storyblok CLI` heading every run starts with. Only on a terminal: a
   * program reading stderr gets the command's own output and nothing else.
   */
  banner() {
    if (getStderrTarget() !== "terminal") {
      return;
    }
    this.br();
    this.title("Storyblok CLI", colorPalette.PRIMARY);
  }

  title(message: string, color: string, subtitle?: string) {
    if (subtitle) {
      this.console?.log(`${chalk.bgHex(color).bold(` ${capitalize(message)} `)} ${subtitle}`);
    } else {
      this.console?.log(chalk.bgHex(color).bold(` ${capitalize(message)} `));
    }
    this.br();
  }

  br() {
    this.console?.log("");
  }

  ok(message?: string, header: boolean = false) {
    if (header) {
      this.br();
      const successHeader = chalk.bgGreen.bold.white(` Success `);
      this.console?.log(successHeader);
      this.br();
    }

    this.console?.log(message ? `${chalk.green("✔")} ${message}` : "");
  }

  info(message: string, options: InfoOptions = {}) {
    const { header = false, margin = true } = options;
    if (header) {
      this.br();
      const infoHeader = chalk.bgBlue.bold.white(` Info `);
      this.console?.info(infoHeader);
    }

    this.console?.info(message ? `${chalk.blue("ℹ")} ${message}` : "");
    if (margin) {
      this.br();
    }
  }

  warn(message?: string, header: boolean = false) {
    if (header) {
      this.br();
      const warnHeader = chalk.bgYellow.bold.black(` Warning `);
      this.console?.warn(warnHeader);
    }

    this.console?.warn(message ? `${chalk.yellow("⚠️ ")} ${message}` : "");
  }

  error(message: string, info?: unknown, options: ErrorOptions = {}) {
    const { header = false, margin = false } = options;
    // Errors always go to stderr, even when UI is disabled (e.g. --no-ui-enabled in CI).
    const out = this.console ?? {
      error: (...args: unknown[]) => console.error(...args),
      log: (...args: unknown[]) => console.error(...args),
    };
    if (header) {
      const errorHeader = chalk.bgRed.bold.white(` Error `);
      out.error(errorHeader);
      out.log("");
    }

    if (info) {
      out.error(`${chalk.red.bold("▲ error")} ${message}`, info);
    } else {
      out.error(`${chalk.red.bold("▲ error")} ${message}`);
    }
    if (margin) {
      out.log("");
    }
  }

  /** Plain console.log passthrough — use for preformatted or multi-line text. */
  log(message: string) {
    this.console?.log(message);
  }

  /**
   * Writes machine-readable output straight to stdout, bypassing the UI enable
   * gate. Decorative output is suppressed alongside it (see `--format json`), so
   * stdout stays a single pipeable document even with `--no-ui-enabled`.
   *
   * Returns whether stdout wants more, so a streaming producer can pace itself
   * against a slow reader instead of letting the unread lines pile up in
   * stdout's buffer. `true` once the reader has gone away: there is nothing left
   * to wait for there, and the run is ending anyway.
   */
  writeMachineOutput(payload: string): boolean {
    guardStdoutEpipe(this);
    if (stdoutClosed) {
      return true;
    }
    return process.stdout.write(`${payload}\n`);
  }

  list(items: string[]) {
    for (const item of items) {
      this.console?.log(`  ${item}`);
    }
  }

  /**
   * Whether stderr can host UI that redraws itself.
   *
   * A spinner or a progress bar animates by emitting ANSI cursor escapes to move
   * back over what it just wrote. That only means anything to a terminal: sent to
   * a file or a pipe the escapes are just bytes, so `sb stories find 2> run.log`
   * collects every frame it ever drew plus its control codes instead of one line
   * that updates in place.
   *
   * `cli-progress` already refuses to render on a non-terminal stream, but
   * `@topcli/spinner` has no such check and writes escapes unconditionally. The
   * guard lives here so the rule holds whichever library backs a given widget.
   *
   * A terminal on stderr is not enough when stdout is a pipe: the reader, such
   * as `jq`, usually prints to that same terminal, and each redraw moves the
   * cursor back over the lines it printed, overwriting results. A redirect to a
   * file or `/dev/null` has no such reader, so it keeps the live UI. See ADR-0027.
   */
  private get canRedraw(): boolean {
    return getStderrTarget() === "terminal" && getStdoutTarget() !== "pipe";
  }

  /**
   * Stand-in for a spinner on a stream that cannot animate: CI logs, `2> run.log`.
   *
   * Prints the title once and the outcome once. A plain noop would be simpler but
   * strictly worse: the spinner's text is the only trace a long fetch leaves, so
   * dropping it turns a CI log silent for the whole of a slow command.
   */
  private plainSpinner(title: string): CLISpinner {
    const startedAt = Date.now();
    this.console?.error(title);

    const finish = (symbol: string, text?: string) => {
      this.console?.error(`${symbol} ${text ?? title}`);
    };

    return {
      succeed: (text?: string) => finish(chalk.green("✔"), text),
      failed: (text?: string) => finish(chalk.red("✖"), text),
      get elapsedTime() {
        return Date.now() - startedAt;
      },
    };
  }

  createProgressBar(options: { title: string }): ProgressBar {
    if (!this.canRedraw) {
      return noopProgressBar;
    }
    const bar = this.multiBar?.create(0, 0, options);
    if (!bar) {
      return noopProgressBar;
    }
    this.hasBars = true;
    // cli-progress only substitutes payload tokens ({title}) when the payload is
    // passed alongside the update. Keep forwarding the original options on every call.
    return {
      increment: (count = 1) => bar.increment(count, options),
      // A total of 0 draws as a finished `0/0` bar: a phase with nothing to do
      // is done, not stuck at 0%. Only the payload is updated here: a value
      // update at total 0 is what makes cli-progress render the ETA as "LLs".
      setTotal: (total) => {
        bar.setTotal(total);
        bar.update(options);
      },
      stop: () => bar.stop(),
    };
  }

  stopAllProgressBars() {
    // `MultiBar.stop()` restores the cursor and ends the line even when it never
    // drew a bar, leaving a stray blank line and escape codes behind.
    if (!this.hasBars) {
      return;
    }
    this.hasBars = false;
    this.multiBar?.stop();
    // A stopped MultiBar keeps its bars and would draw them again, over the
    // lines printed since, with the next set.
    this.multiBar = createMultiBar();
  }

  createSpinner(title: string): CLISpinner {
    if (!this.enabled) {
      return noopSpinner;
    }
    if (!this.canRedraw) {
      return this.plainSpinner(title);
    }
    // A spinner is progress, not diagnostics: it shows whether or not --verbose
    // is set. `@topcli/spinner` writes nothing at all with `verbose: false`.
    const spinner = new Spinner();
    spinner.stream = process.stderr;
    return spinner.start(title);
  }
}

/** Pass as the 2nd argument to all @inquirer/prompts calls so prompts render on stderr. */
export const stderrPromptContext = { output: process.stderr } as const;

let uiInstance: UI | null = null;

export function getUI(options?: { enabled: boolean }) {
  if (!uiInstance) {
    uiInstance = new UI(options ?? { enabled: DEFAULT_GLOBAL_CONFIG.ui.enabled });
  } else if (options !== undefined) {
    uiInstance.setEnabled(options.enabled);
  }

  return uiInstance;
}
