import { Command, CommanderError } from "commander";
import { join } from "pathe";
import {
  CommandError,
  EXIT_CODE_RUNTIME_ERROR,
  EXIT_CODE_USAGE_ERROR,
  getPackageJson,
  handleError,
  setRuntimeErrorExitCode,
} from "./utils";
import { directories } from "./constants";
import { isCrudCommand } from "./lib/crud/commands";
import { reportError } from "./lib/crud/errors";

import type { LogLevel, LogTransport } from "./lib/logger/logger";
import { getLogger, setLoggerTransports } from "./lib/logger/logger";
import { getUI } from "./lib/ui";
import { getReporter, Reporter } from "./lib/reporter/reporter";
import { FileTransport } from "./lib/logger/logger-transport-file";
import { ConsoleTransport } from "./lib/logger/logger-transport-console";
import { getRunFileName, resolveCommandPath } from "./utils/filesystem";
import { session } from "./session";
import { getMapiClient } from "./api";
import { isExpiringSoon } from "./commands/oauth/expiry";
import { refreshOauthTokens } from "./commands/oauth/refresh";
import { assertSpaceAllowed } from "./commands/oauth/space-guard";
import {
  applyConfigToCommander,
  getCommandAncestry,
  GLOBAL_OPTION_DEFINITIONS,
  resolveConfig,
  setActiveConfig,
} from "./lib/config";
import { getCommandPath } from "./lib/telemetry/invocation";
import {
  getTelemetryTraceId,
  recordTelemetryRegion,
  recordTelemetrySpaceId,
  trackTelemetryInvocation,
} from "./lib/telemetry/run";
import {
  isTelemetryCommand,
  promptForTelemetryConsent,
  startTelemetryRun,
} from "./lib/telemetry/telemetry";

const packageJson = getPackageJson();

/** Config, session, logger, UI and reporter, in that order, before a command's action runs. */
async function initializeRun(targetCommand: Command): Promise<void> {
  // Set before config resolution so a failure there can't read as a result.
  setRuntimeErrorExitCode(
    targetCommand.opts().exitCode ? EXIT_CODE_USAGE_ERROR : EXIT_CODE_RUNTIME_ERROR,
  );

  // Step 1: Resolve and apply configuration
  const ancestry = getCommandAncestry(targetCommand);
  const resolvedConfig = await resolveConfig(targetCommand, ancestry);
  applyConfigToCommander(ancestry, resolvedConfig);
  setActiveConfig(resolvedConfig);

  // Initialize mapiClient with the active credential (PAT or OAuth access token).
  const { state, initializeSession } = session();
  await initializeSession();
  const region = state.region ?? resolvedConfig.region;
  recordTelemetryRegion(region);
  if (state.authType === "oauth" && state.region) {
    let accessToken = state.oauthAccessToken;
    if (isExpiringSoon(state.oauthExpiresAt)) {
      try {
        const refreshed = await refreshOauthTokens(state.region);
        accessToken = refreshed.access_token;
        state.oauthAccessToken = refreshed.access_token;
        state.oauthExpiresAt = refreshed.expires_at;
      } catch (error) {
        // Surface a clear re-login message; commands that need auth will fail downstream.
        getLogger().error("OAuth token refresh failed", { error: (error as Error).message });
      }
    }
    if (accessToken) {
      getMapiClient({
        oauthToken: accessToken,
        region,
      });
    }
  } else if (state.password) {
    getMapiClient({
      personalAccessToken: state.password,
      region,
    });
  }

  // Guard OAuth sessions against operating on spaces outside their consent grant.
  // A thrown CommandError here would otherwise become an unhandled rejection (commander's
  // preAction hooks run async but `program.parse()` in index.ts is synchronous and never
  // awaits/catches the resulting promise chain), so we handle and abort explicitly instead
  // of letting it propagate.
  if (state.authType === "oauth") {
    try {
      const targetSpace = targetCommand.optsWithGlobals().space;
      assertSpaceAllowed(targetSpace, state.oauthSpaces);
    } catch (error) {
      handleError(error as Error, targetCommand.optsWithGlobals().verbose);
      process.exitCode = 1;
      process.exit(1);
    }
  }

  // Step 2: Setup logging, UI, and reporting with resolved config
  const options = targetCommand.optsWithGlobals();
  recordTelemetrySpaceId(options.space);
  const command = getCommandPath(targetCommand);
  const commandPieces = command.split(" ");

  const runId = Date.now();

  // Initialize logger with transports based on config
  let logFilePath: string | undefined;

  const transports: LogTransport[] = [];

  // Add console transport if enabled
  if (resolvedConfig.log.console.enabled) {
    transports.push(
      new ConsoleTransport({
        level: resolvedConfig.log.console.level as LogLevel,
      }),
    );
  }

  // Add file transport if enabled
  if (resolvedConfig.log.file.enabled) {
    const logsPath = resolveCommandPath(directories.logs, options.space, options.path);
    const logFilename = getRunFileName(commandPieces, runId, FileTransport.FILE_EXTENSION);
    logFilePath = join(logsPath, logFilename);
    transports.push(
      new FileTransport({
        filePath: logFilePath,
        level: resolvedConfig.log.file.level as LogLevel,
        maxFiles: resolvedConfig.log.file.maxFiles,
      }),
    );
  }

  // Initialize logger with configured transports
  const logger = getLogger({
    context: {
      runId,
      command,
      options,
      cliVersion: packageJson.version,
      telemetryTraceId: getTelemetryTraceId(),
    },
    transports,
  });

  // If logger already existed (created before preAction), update its transports
  if (logger.transports.length === 0 && transports.length > 0) {
    setLoggerTransports(transports);
  }

  // Initialize UI with resolved config
  getUI({ enabled: resolvedConfig.ui.enabled });

  // Initialize reporter based on config
  if (resolvedConfig.report.enabled) {
    const reportPath = resolveCommandPath(directories.reports, options.space, options.path);
    const reportFilename = getRunFileName(commandPieces, runId, Reporter.FILE_EXTENSION);
    const reportFilePath = join(reportPath, reportFilename);
    const reporter = getReporter({
      enabled: true,
      filePath: reportFilePath,
      maxFiles: resolvedConfig.report.maxFiles,
    });

    // Add metadata to reporter
    reporter
      .addMeta("command", command)
      .addMeta("cliVersion", packageJson.version)
      .addMeta("runId", String(runId))
      .addMeta("config", options);

    // Add logPath if file logging is enabled
    if (logFilePath) {
      reporter.addMeta("logPath", logFilePath);
    }
  }
}

// Declare a variable to hold the singleton instance
let programInstance: Command | null = null;

/**
 * Get the shared program singleton instance
 *
 * @export getProgram
 * @return {*}  {Command}
 */
export function getProgram(): Command {
  if (!programInstance) {
    programInstance = new Command();

    // Basic program setup
    programInstance
      .name(packageJson.name)
      .description(packageJson.description || "")
      .version(packageJson.version, "-v, --vers", "Output the current version")
      .helpOption("-h, --help", "Display help for command");

    // Register all global config options
    for (const option of GLOBAL_OPTION_DEFINITIONS) {
      if (option.parser) {
        programInstance.option(
          option.flags,
          option.description,
          option.parser as (value: string, previous: unknown) => unknown,
          option.defaultValue as string | boolean | number,
        );
      } else {
        programInstance.option(
          option.flags,
          option.description,
          option.defaultValue as string | boolean | string[],
        );
      }
    }

    trackTelemetryInvocation(programInstance);

    // A CRUD command's setup errors, such as a broken configuration file, take its error path (ADR-0035).
    programInstance.hook("preAction", async (thisCommand, actionCommand) => {
      const targetCommand = actionCommand ?? thisCommand;

      // Opting out must work even where the config can't be loaded.
      if (isTelemetryCommand(targetCommand)) {
        return;
      }

      await promptForTelemetryConsent();
      startTelemetryRun(thisCommand);

      try {
        await initializeRun(targetCommand);
      } catch (error) {
        if (!isCrudCommand(targetCommand)) {
          throw error;
        }
        reportError(error, { verbose: Boolean(targetCommand.optsWithGlobals().verbose) });
        // The entry point takes a CommanderError as already reported, with the exit code set.
        throw new CommanderError(Number(process.exitCode), "storyblok.crud.setup", String(error));
      }
    });

    // Prevent Commander from calling process.exit() so our exitCode convention is respected
    programInstance.exitOverride();

    // Intercept Commander's error output so usage errors become CommandError (exit code 2)
    programInstance.configureOutput({
      writeErr: (str) => handleError(new CommandError(str.replace(/^error:\s*/i, "").trim())),
    });
  }

  return programInstance;
}
