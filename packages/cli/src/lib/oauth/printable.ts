import { stripVTControlCharacters } from "node:util";

const FIRST_PRINTABLE = 0x20;
const DELETE = 0x7f;
const LAST_C1_CONTROL = 0x9f;

const isControlCharacter = (char: string): boolean => {
  const code = char.codePointAt(0) ?? 0;
  return code < FIRST_PRINTABLE || (code >= DELETE && code <= LAST_C1_CONTROL);
};

// Text from outside the CLI can carry escape sequences and control characters that rewrite
// what the terminal shows.
export const toPrintable = (text: string): string =>
  [...stripVTControlCharacters(text)].filter((char) => !isControlCharacter(char)).join("");
