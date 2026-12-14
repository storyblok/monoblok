import type {
  CrudOverrides,
  CrudPresentation,
  CrudResource,
  CrudResourceBase,
  ResourceRecord,
} from "./types";

/** Completes a generated resource base with its presentation and, if it needs them, overrides. */
export function defineCrudResource<T extends ResourceRecord>(
  base: CrudResourceBase<T>,
  { presentation, overrides }: { presentation: CrudPresentation<T>; overrides?: CrudOverrides<T> },
): CrudResource<T> {
  if (!overrides) {
    return { ...base, ...presentation };
  }
  return {
    ...base,
    ...presentation,
    connect: (scope) => {
      const operations = base.connect(scope);
      return { ...operations, ...overrides(operations, scope) };
    },
  };
}
