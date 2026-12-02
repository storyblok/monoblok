/**
 * Builds the declaration file name from a `--filename` value.
 *
 * `--filename` is documented as taking a base name, and the generator appends
 * `.d.ts` to it. Users reasonably read the documented default
 * (`storyblok-components.d.ts`) as the value to pass, which used to produce
 * `storyblok-components.d.ts.d.ts`. Tolerate an extension the user already
 * spelled out rather than doubling it.
 */
export function toDeclarationFileName(filename: string): string {
  return `${filename.replace(/\.d\.ts$/, "")}.d.ts`;
}
