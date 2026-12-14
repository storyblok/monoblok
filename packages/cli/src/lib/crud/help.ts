import { Help } from "commander";
import type { Command } from "commander";
import type { HelpExample } from "./types";

/** `storyblok webhooks update`, for a hint that names the command. */
export function commandPath(command: Command): string {
  const names: string[] = [];
  for (let current: Command | null = command; current; current = current.parent) {
    names.unshift(current.name());
  }
  return names.join(" ");
}

export function usageHint(command: Command): string {
  return `Run "${commandPath(command)} --help" for usage.`;
}

/** Two spaces before each line, so continuation lines keep their own indent on top. */
function indent(text: string): string {
  return text.replace(/^/gm, "  ");
}

function formatExamples(examples: readonly HelpExample[]): string {
  const blocks = examples.map(
    ({ description, command }) => `  # ${description}\n${indent(command)}`,
  );
  return `Examples:\n${blocks.join("\n\n")}`;
}

/**
 * Appends examples and further lines to `command`'s help. Part of the help
 * text itself rather than `addHelpText`, so help shown as an error is one write.
 */
export function addHelpFooter(
  command: Command,
  {
    examples,
    notes = [],
    lines,
  }: {
    examples: readonly HelpExample[];
    /** Facts the options and examples don't show, one paragraph each. */
    notes?: readonly string[];
    lines: (command: Command) => string[];
  },
): Command {
  const sections = (cmd: Command) =>
    [examples.length > 0 && formatExamples(examples), ...notes, lines(cmd).join("\n")].filter(
      Boolean,
    );
  return command.configureHelp({
    ...command.configureHelp(),
    formatHelp: (cmd, helper) =>
      `${Help.prototype.formatHelp.call(helper, cmd, helper)}\n${sections(cmd).join("\n\n")}\n`,
  });
}
