import { commands } from "../../constants";
import { addCrudVerbs } from "../../lib/crud";
import { getProgram } from "../../program";
import { storiesResource } from "./resource";

const program = getProgram();

export const storiesCommand = program
  .command(commands.STORIES)
  .description(`Manage your space's stories`);

addCrudVerbs(storiesCommand, storiesResource, { verbs: ["get", "create", "update", "delete"] });
