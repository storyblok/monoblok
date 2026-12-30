#!/usr/bin/env node
import "dotenv/config";

import { CommanderError } from "commander";
import { CommandError, handleError } from "./utils";
import { getProgram } from "./program";
import { getUI } from "./lib/ui";
import { recordTelemetryCommanderExit, recordTelemetryError } from "./lib/telemetry/run";
import { sendTelemetryOnExit } from "./lib/telemetry/telemetry";
import "./commands/login";
import "./commands/logout";
import "./commands/signup";
import "./commands/user";
import "./commands/components";
import "./commands/languages";
import "./commands/migrations";
import "./commands/types";
import "./commands/datasources";
import "./commands/create";
import "./commands/logs";
import "./commands/reports";
import "./commands/assets";
import "./commands/stories";
import "./commands/schema";
import "./commands/webhooks";
import "./commands/plugins";
import "./commands/telemetry";
import "./commands/preview-urls";

export * from "./types/storyblok";

const program = getProgram();
sendTelemetryOnExit(program);
const ui = getUI();

ui.banner();

// Handle invalid commands
program.on("command:*", () => {
  console.error(`Invalid command: ${program.args.join(" ")}`);
  console.error("");
  // Write help text directly to stderr — do not use outputHelp({ error: true })
  // which routes through configureOutput.writeErr → handleError, turning help text into an error.
  console.error(program.helpInformation());
  recordTelemetryError(new CommandError("Invalid command"));
  process.exitCode = 2;
});

try {
  await program.parseAsync(process.argv);
} catch (error) {
  // Commander throws CommanderError after exitOverride — exit code is already set
  // via writeErr → handleError, so we only need to handle the --help / --version cases.
  if (error instanceof CommanderError) {
    recordTelemetryCommanderExit(error);
    // --help and --version throw with exitCode 0; let them pass silently
    if (error.exitCode !== 0) {
      // For parse errors, exitCode was already set by writeErr → handleError;
      // ensure it stays non-zero.
      if (!process.exitCode) {
        process.exitCode = error.exitCode;
      }
    }
  } else {
    handleError(error as Error);
  }
}
