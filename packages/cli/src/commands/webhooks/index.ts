import { commands } from "../../constants";
import { addCrudVerbs, createCrudCommand } from "../../lib/crud";
import { getProgram } from "../../program";
import { WEBHOOKS_DOCS_URL, WEBHOOKS_EXAMPLES, webhooksResource } from "./resource";

export const webhooksCommand = createCrudCommand(getProgram(), {
  name: commands.WEBHOOKS,
  description: "Manage your space's webhooks",
  help: {
    docsUrl: WEBHOOKS_DOCS_URL,
    examples: WEBHOOKS_EXAMPLES,
  },
});
addCrudVerbs(webhooksCommand, webhooksResource);
