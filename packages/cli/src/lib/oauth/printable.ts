import { stripVTControlCharacters } from "node:util";

// oxlint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/g;

// Text from outside the CLI can carry escape sequences and control characters that rewrite
// what the terminal shows.
export const toPrintable = (text: string): string =>
  stripVTControlCharacters(text).replace(CONTROL_CHARACTERS, "");
