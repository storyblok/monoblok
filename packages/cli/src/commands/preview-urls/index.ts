import { commands } from "../../constants";
import { addCrudVerbs, createCrudCommand } from "../../lib/crud";
import { getProgram } from "../../program";
import { PREVIEW_URLS_HELP, previewUrlsResource } from "./resource";

export const previewUrlsCommand = createCrudCommand(getProgram(), {
  name: commands.PREVIEW_URLS,
  description: "Manage your space's preview URLs",
  help: PREVIEW_URLS_HELP,
});
addCrudVerbs(previewUrlsCommand, previewUrlsResource);
