/**
 * Applies a compiled migration to one story's content and returns the patch it
 * produced plus the inverse patch an undo would replay.
 */
import { isRecord } from "../utils/is-record";
import type { CompiledMigration } from "./define-migration";
import {
  type AlterFieldContext,
  type AnyChild,
  type CoercionTarget,
  type ExpandBlockOp,
  isKeyOp,
  type MigrationOp,
  type ReorderContext,
  renamedBy,
} from "./ops";
import {
  type AnyBlock,
  type BlockPatch,
  deepEqual,
  diffBlock,
  findUnstableUids,
  indexBlocks,
  isBlock,
  languageOfKey,
  replaceEntries,
  TRANSLATION_SEPARATOR,
  translationKeysFor,
} from "./patch";

/**
 * Whether a field of a block is translatable in the space the content lives in,
 * by the names the space has after the migration. `undefined` when unknown.
 */
export type IsTranslatable = (block: string, field: string) => boolean | undefined;

export type RunMigrationOptions = {
  /**
   * Without it, `splitField` and `mergeFields` write translation keys to every
   * target, since the space may translate any of them.
   */
  isTranslatable?: IsTranslatable;
};

export interface StoryMigrationResult {
  changed: boolean;
  content: unknown;
  /** Blocks the migration's targets matched, whether or not they changed. */
  matched: number;
  patches: BlockPatch[];
  inverse: BlockPatch[];
  /**
   * Blocks left with a repeated or absent `_uid`. Saving a story re-uids these,
   * which would strand the patch that addresses them, so a runner must refuse
   * to write content that reports any — under either heading.
   *
   * `duplicate` and `missing` count only what the migration introduced;
   * `preExisting` names the uids the content already repeated before it ran. A
   * caller refuses both, but the message it prints can name the right culprit.
   */
  unstableUids: { duplicate: string[]; missing: number; preExisting: string[] };
  /**
   * Ops that changed a block again when the whole migration ran a second time
   * over its own output. A rerun would keep changing the story, so a runner
   * must refuse it.
   *
   * Any op kind can land here. A callback that toggles a value is the obvious
   * case, but a structural op can fail to settle on the content, and two ops
   * can undo each other's work.
   */
  nonIdempotent: { uid: string; op: number }[];
  /**
   * Ops that declined to change a block because the change would lose data or
   * corrupt the block, with the reason. A callback that throws lands here too.
   * A runner must refuse the story.
   */
  refusedOps: { uid: string; op: number; reason: string }[];
}

/**
 * The `__i18n__<lang>` suffixes of every language the block holds a
 * translation for, in any field. The schema does not know the space's
 * languages, so the block's own keys are the only source.
 */
function translationSuffixes(block: AnyBlock): string[] {
  const suffixes = new Set<string>();
  for (const key of Object.keys(block)) {
    const at = key.indexOf(TRANSLATION_SEPARATOR);
    if (at !== -1) suffixes.add(key.slice(at));
  }
  return [...suffixes];
}

/** The base key and translation keys of a field that the block holds. */
function familyKeys(block: AnyBlock, field: string): string[] {
  return [field, ...translationKeysFor(block, field)].filter((key) => key in block);
}

function deleteTranslations(block: AnyBlock, field: string): void {
  for (const key of translationKeysFor(block, field)) delete block[key];
}

const DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
const TRUE_VALUES: readonly unknown[] = [true, "true", "1", 1];
const FALSE_VALUES: readonly unknown[] = [false, "false", "0", 0, ""];

/** The converted value, or `undefined` when the value has no faithful counterpart. */
function coerce(value: unknown, to: CoercionTarget): { value: unknown } | undefined {
  if (value === null || value === undefined) return { value };
  if (typeof value === "object") return undefined;
  if (to === "string") return { value: String(value) };
  if (to === "number") {
    // A Storyblok `number` field stores its value as a string, and an unset one
    // stores `""`. Writing a JSON number would leave every migrated story with
    // a value no editor would have produced.
    if (typeof value === "number")
      return Number.isFinite(value) ? { value: String(value) } : undefined;
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    if (trimmed === "") return { value: "" };
    return DECIMAL.test(trimmed) ? { value: String(Number(trimmed)) } : undefined;
  }
  if (TRUE_VALUES.includes(value)) return { value: true };
  if (FALSE_VALUES.includes(value)) return { value: false };
  return undefined;
}

function isEmptyValue(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    value === "" ||
    (Array.isArray(value) && value.length === 0)
  );
}

/**
 * Refuses a reshape whose targets already hold a value, translations included,
 * unless the op overwrites on purpose. A target that is also a source is not
 * occupied: the op reads its value before writing over it.
 */
function occupiedTargetRefusal(
  block: AnyBlock,
  op: { kind: string; overwrite?: boolean },
  sources: readonly string[],
  targets: readonly string[],
): string | undefined {
  if (op.overwrite) return undefined;
  const occupied = targets
    .filter((name) => !sources.includes(name))
    .flatMap((name) => familyKeys(block, name))
    .filter((key) => !isEmptyValue(block[key]));
  if (occupied.length === 0) return undefined;
  const quoted = (names: readonly string[]) => names.map((name) => `"${name}"`).join(", ");
  const reshaping = `${op.kind === "splitField" ? "splitting" : "merging"} ${quoted(sources)}`;
  return occupied.length === 1
    ? `field ${quoted(occupied)} already holds a value, and ${reshaping} into it would overwrite it. Pass \`overwrite: true\` to overwrite it on purpose.`
    : `fields ${quoted(occupied)} already hold values, and ${reshaping} into them would overwrite them. Pass \`overwrite: true\` to overwrite them on purpose.`;
}

/** Refuses the op without reporting the callback as having thrown. */
class AsyncCallbackError extends Error {}

/**
 * A callback's result, or a refusal when it is a Promise: the runner cannot wait
 * for it, and storing it would leave content that cannot be cloned or saved.
 */
function synchronous<T>(value: T): T {
  if (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  ) {
    throw new AsyncCallbackError(
      "the callback returned a Promise, but migration callbacks must be synchronous.",
    );
  }
  return value;
}

function repeatedName(names: readonly string[]): string | undefined {
  return names.find((name, at) => names.indexOf(name) !== at);
}

function preview(value: unknown): string {
  return value === undefined ? "nothing" : String(JSON.stringify(value)).slice(0, 80);
}

/**
 * A translation of a field that is not translatable is content no editor sees,
 * and the language shows the default value anyway. So such a translation is
 * dropped when it is empty or equals the default value, and the block is
 * refused when dropping it would lose a value.
 */
function untranslatableRefusal(
  key: string,
  value: unknown,
  defaultValue: unknown,
  callback: "split" | "merge",
): string | undefined {
  if (isEmptyValue(value) || deepEqual(value, defaultValue)) return undefined;
  const field = key.slice(0, key.indexOf(TRANSLATION_SEPARATOR));
  return `"${key}" would get ${preview(value)}, which differs from the default language's ${preview(defaultValue)}, but "${field}" is not translatable. Make "${field}" translatable, or have \`${callback}\` return the default language's value for it.`;
}

/** Rewrites a key in place while keeping its position in the object. */
function renameKey(block: AnyBlock, from: string, to: string): void {
  if (!(from in block)) return;
  replaceEntries(
    block,
    Object.entries(block).map(([key, value]) => [key === from ? to : key, value]),
  );
}

/**
 * Every op that names a field names its translations too. A field is not one
 * key but a family: the base key plus one `__i18n__<lang>` sibling per
 * translated language.
 */
function renameFieldFamily(
  block: AnyBlock,
  from: string,
  to: string,
  overwrite: boolean,
): string | undefined {
  const sourceKeys = [from, ...translationKeysFor(block, from)].filter((key) => key in block);
  // Nothing to move. Leaving early is also what makes a rerun a no-op, since
  // the second pass finds the family already sitting on the target name.
  if (sourceKeys.length === 0 || from === to) return undefined;

  const targetKeys = [to, ...translationKeysFor(block, to)];
  if (!overwrite && !isEmptyValue(block[to])) {
    return `field "${to}" already holds a value, and renaming "${from}" onto it would overwrite it. Use \`moveField\` to overwrite it on purpose.`;
  }

  // The target's whole family goes first. Dropping only the keys the source
  // replaces would leave a translation of the target with no counterpart on
  // the source in place, where it would then be read as a translation of the
  // value that just landed on top of it.
  for (const key of targetKeys) delete block[key];

  for (const key of sourceKeys) renameKey(block, key, `${to}${key.slice(from.length)}`);
  return undefined;
}

/**
 * Applies one op to one block. Returns the reason instead of writing anything
 * when the op would lose data or corrupt the block.
 */
function applyOp(
  block: AnyBlock,
  op: MigrationOp,
  isTranslatable: (field: string) => boolean | undefined,
): string | undefined {
  switch (op.kind) {
    case "renameField":
    case "moveField":
      return renameFieldFamily(block, op.field, op.to, op.kind === "moveField");
    case "removeField":
      delete block[op.field];
      for (const key of translationKeysFor(block, op.field)) delete block[key];
      break;
    case "coerceField": {
      const keys = [op.field, ...translationKeysFor(block, op.field)].filter((key) => key in block);
      const converted = keys.map((key) => coerce(block[key], op.to));
      const failed = keys.find((_, at) => converted[at] === undefined);
      if (failed !== undefined) {
        return `field "${failed}" holds ${JSON.stringify(block[failed])?.slice(0, 80)}, which has no ${op.to} counterpart.`;
      }
      keys.forEach((key, at) => {
        block[key] = converted[at]!.value;
      });
      break;
    }
    case "alterField": {
      for (const key of [op.field, ...translationKeysFor(block, op.field)]) {
        if (!(key in block)) continue;
        const context: AlterFieldContext = { key, language: languageOfKey(key) };
        block[key] = synchronous(op.fn(block[key] as never, context));
      }
      break;
    }
    case "reorderField": {
      const list = block[op.field];
      if (Array.isArray(list) && list.every(isBlock)) {
        const siblings = [...(list as AnyChild[])];
        const positions = new Map(siblings.map((child, at) => [child, at]));
        const context: ReorderContext = {
          siblings,
          index: (child) => positions.get(child) ?? -1,
        };
        block[op.field] = [...siblings].sort((a, b) => synchronous(op.compare(a, b, context)));
      }
      break;
    }
    case "alterBlock": {
      // The callback works on a copy, so a refused result leaves the block as it was.
      const draft = structuredClone(block);
      const returned = synchronous(op.fn(draft as never));
      const next =
        typeof returned === "object" && returned !== null
          ? (returned as Record<string, unknown>)
          : draft;
      if (next._uid !== block._uid || typeof next.component !== "string") {
        return "`alterBlock` has to return the whole block with its `_uid` and `component`; spread the block it receives into the result.";
      }
      for (const key of Object.keys(block)) {
        if (!(key in next)) delete block[key];
      }
      Object.assign(block, next);
      break;
    }
    case "addField": {
      const keys = op.translatable
        ? [op.field, ...translationSuffixes(block).map((suffix) => `${op.field}${suffix}`)]
        : [op.field];
      for (const key of keys) {
        if (key in block) continue;
        const value = synchronous(op.fn(block as never, { key, language: languageOfKey(key) }));
        if (value !== undefined) block[key] = value;
      }
      break;
    }
    case "splitField": {
      // Each language is split on its own value, with the same callback.
      const sources = familyKeys(block, op.field).filter(
        (key) => block[key] !== undefined && block[key] !== null,
      );
      if (sources.length === 0) break;
      const repeated = repeatedName(op.into);
      if (repeated !== undefined) {
        return `\`into\` names the field "${repeated}" twice, so one part would overwrite the other.`;
      }
      const occupied = occupiedTargetRefusal(block, op, [op.field], op.into);
      if (occupied) return occupied;
      const parts = sources.map((key) => ({
        key,
        suffix: key.slice(op.field.length),
        values: synchronous(op.split(block[key] as never)),
      }));
      for (const { key, values } of parts) {
        if (Array.isArray(values) && values.length === op.into.length) continue;
        const returned = Array.isArray(values)
          ? `${values.length} ${values.length === 1 ? "part" : "parts"}`
          : preview(values);
        return `\`split\` has to return one part per target field (${op.into.length}), but returned ${returned} for "${key}".`;
      }
      const defaultParts = parts.find(({ suffix }) => suffix === "")?.values ?? [];
      const writes: [key: string, value: unknown][] = [];
      for (const { suffix, values } of parts) {
        for (const [at, name] of op.into.entries()) {
          if (suffix === "" || isTranslatable(name) !== false) {
            writes.push([`${name}${suffix}`, values[at]]);
            continue;
          }
          const refusal = untranslatableRefusal(
            `${name}${suffix}`,
            values[at],
            defaultParts[at],
            "split",
          );
          if (refusal) return refusal;
        }
      }
      // The sources go first: `into` may name the source itself, and deleting
      // afterwards would take the part that landed on it with it. The op does
      // not become usable that way — a part sitting on the source name is split
      // again on the next pass, which either changes it, so the idempotency
      // probe reports it, or finds the other targets occupied and refuses — but
      // a loud refusal is not silent data loss.
      for (const key of familyKeys(block, op.field)) delete block[key];
      // A translation a target kept would read as a translation of the new part.
      for (const name of op.into) deleteTranslations(block, name);
      for (const [key, value] of writes) block[key] = value;
      break;
    }
    case "mergeFields": {
      if (!op.fields.some((name) => familyKeys(block, name).length > 0)) break;
      const occupied = occupiedTargetRefusal(block, op, op.fields, [op.into]);
      if (occupied) return occupied;
      const suffixes = new Set([""]);
      for (const name of op.fields) {
        for (const key of translationKeysFor(block, name)) suffixes.add(key.slice(name.length));
      }
      // A language without its own key shows the default language value.
      const valueIn = (name: string, suffix: string) => {
        const key = `${name}${suffix}`;
        return key in block ? block[key] : block[name];
      };
      const merged = [...suffixes].map((suffix) => ({
        suffix,
        value: synchronous(op.merge(op.fields.map((name) => valueIn(name, suffix)))),
      }));
      const defaultValue = merged.find(({ suffix }) => suffix === "")?.value;
      const translatable = isTranslatable(op.into) !== false;
      const writes = translatable ? merged : merged.filter(({ suffix }) => suffix === "");
      if (!translatable) {
        for (const { suffix, value } of merged) {
          if (suffix === "") continue;
          const refusal = untranslatableRefusal(
            `${op.into}${suffix}`,
            value,
            defaultValue,
            "merge",
          );
          if (refusal) return refusal;
        }
      }
      // Same reason as `splitField`: `into` may be one of the sources, so the
      // sources are cleared before the merged values land on the target.
      for (const name of op.fields) {
        for (const key of familyKeys(block, name)) delete block[key];
      }
      deleteTranslations(block, op.into);
      for (const { suffix, value } of writes) block[`${op.into}${suffix}`] = value;
      break;
    }
    case "fieldsToBlock": {
      const moves = Object.entries(op.fields).flatMap(([from, to]) =>
        [from, ...translationKeysFor(block, from)]
          .filter((key) => key in block)
          .map((key) => ({ key, target: `${to}${key.slice(from.length)}` })),
      );
      if (moves.length === 0) break;
      const repeated = repeatedName(Object.values(op.fields));
      if (repeated !== undefined) {
        return `\`fields\` names the target field "${repeated}" twice, so one value would overwrite the other.`;
      }
      if (moves.some(({ key }) => !isEmptyValue(block[key]))) {
        if (!isEmptyValue(block[op.into.field])) {
          return `field "${op.into.field}" already holds a block, and moving ${moves.map(({ key }) => `"${key}"`).join(", ")} into a new one would drop either it or their values.`;
        }
        const created: Record<string, unknown> = { component: op.into.block };
        for (const { key, target } of moves) created[target] = block[key];
        // The uid is derived after the pass, like for any block a migration creates.
        block[op.into.field] = [created];
      }
      for (const { key } of moves) delete block[key];
      break;
    }
    case "renameBlock":
      block.component = op.to;
      break;
    case "wrapChildren": {
      const children = block[op.field];
      if (!Array.isArray(children) || children.length === 0) break;
      // Derived from the parent and the field so a rerun produces the same
      // uid, saving has no reason to regenerate it, and two fields wrapped
      // into the same container block do not collide.
      const wrapperUid = `${block._uid}-${op.field}-${op.into.block}`;
      // Already wrapped: a rerun must not add a second layer.
      if (
        children.length === 1 &&
        isBlock(children[0]) &&
        children[0].component === op.into.block &&
        children[0]._uid === wrapperUid
      ) {
        break;
      }
      block[op.field] = [
        {
          _uid: wrapperUid,
          component: op.into.block,
          [op.into.field]: children,
        },
      ];
      break;
    }
    case "unwrapChildren": {
      const children = block[op.field];
      if (!Array.isArray(children)) break;
      let matchedAny = false;
      let notBlocks: AnyBlock | undefined;
      const flattened = children.flatMap((child) => {
        if (!isBlock(child) || child.component !== op.from.block) return [child];
        matchedAny = true;
        const inner = child[op.from.field];
        if (inner !== null && inner !== undefined && !Array.isArray(inner)) notBlocks ??= child;
        return Array.isArray(inner) ? inner : [];
      });
      if (notBlocks) {
        return `field "${op.from.field}" of block ${notBlocks._uid} holds ${preview(notBlocks[op.from.field])}, not blocks, and unwrapping the block would drop it.`;
      }
      if (!matchedAny) break;
      block[op.field] = flattened;
      break;
    }
  }
  return undefined;
}

type PlacedBlock = { block: AnyBlock; chain: readonly string[] };

/**
 * Every block in the tree in document order, each with the component names of
 * the blocks above it, outermost first, so an op scoped with `under` can be
 * limited to one location. A list rather than a uid index, so a block that
 * repeats another's uid is still visited.
 */
function walkBlocks(
  content: unknown,
  chain: readonly string[] = [],
  into: PlacedBlock[] = [],
): PlacedBlock[] {
  if (Array.isArray(content)) {
    for (const item of content) walkBlocks(item, chain, into);
    return into;
  }
  if (typeof content === "object" && content !== null) {
    const nextChain = isBlock(content) ? [...chain, content.component] : chain;
    if (isBlock(content)) into.push({ block: content, chain });
    for (const value of Object.values(content)) walkBlocks(value, nextChain, into);
  }
  return into;
}

/**
 * An `under` constraint holds when its names appear on the ancestor chain in the
 * order given, gaps allowed. A single name is the one-element case, so
 * `under: "card"` still matches a card at any depth above the block — which is
 * what keeps a migration working after an editor wraps things one level deeper.
 */
export function matchesUnder(chain: readonly string[], under: string | readonly string[]): boolean {
  const wanted = typeof under === "string" ? [under] : under;
  let at = 0;
  for (const name of chain) {
    if (name === wanted[at]) at++;
    if (at === wanted.length) return true;
  }
  return wanted.length === 0;
}

/**
 * Whether an op applies to a block at this position.
 *
 * A key op always does. It changes the block schema, which is global, so
 * honoring an `under` that reached it anyway would migrate a subset and leave
 * every other instance holding a key no schema describes. The type system
 * rejects the combination and `validateMigration` refuses the migration; this is
 * the third guard, so that a key op that slipped through both still cannot
 * half-apply.
 */
function inScope(op: MigrationOp, chain: readonly string[]): boolean {
  if (isKeyOp(op)) return true;
  const under = "under" in op ? op.under : undefined;
  return under === undefined || matchesUnder(chain, under);
}

type UidInstability = { duplicate: string[]; missing: number };

/**
 * Splits the instability the migration caused from the instability it inherited.
 * Without the split every duplicate uid reads as the migration's doing, and a
 * run over content an editor already broke would blame the wrong thing.
 */
function instabilityCausedBy(
  before: UidInstability,
  after: UidInstability,
): StoryMigrationResult["unstableUids"] {
  return {
    duplicate: after.duplicate.filter((uid) => !before.duplicate.includes(uid)),
    missing: Math.max(0, after.missing - before.missing),
    preExisting: after.duplicate.filter((uid) => before.duplicate.includes(uid)),
  };
}

/**
 * A block as the idempotency check compares it: everything but `_editable`,
 * which the delivery API injects for the Visual Editor and never stores, so it
 * is not part of what an op produced.
 *
 * Nested blocks stay in the comparison, unlike in a patch, where they collapse
 * to uid markers so a child's edits are not duplicated into its parent's patch.
 * The two concerns differ: an op that keeps rewriting a child's field is applied
 * at the parent, so the child is never visited with it and nothing else would
 * notice it creeping.
 */
function comparableKeys(block: AnyBlock): Record<string, unknown> {
  return Object.fromEntries(Object.entries(block).filter(([key]) => key !== "_editable"));
}

type ScopedOp = { op: MigrationOp; index: number };

/**
 * `expandBlock` is the one op that changes a block's siblings rather than the
 * block, so it cannot be applied where the others are — the runner hands an op
 * a block, and the list holding it is not in reach from there. It gets its own
 * pass over the tree, after every other op has run, so a callback reads the
 * block as the migration left it.
 *
 * The blocks a callback returns are content the migration authored: no op is
 * applied to them in the same run, this one included. A callback that returns
 * a block of the type it matched would therefore expand again on the next
 * run, which the rerun probe reports.
 */
function expandBlocks(
  value: unknown,
  ops: readonly ScopedOp[],
  originOf: (block: AnyBlock) => Origin | undefined,
  report: PassReport,
): unknown {
  if (Array.isArray(value)) {
    const items = value.map((item) => expandBlocks(item, ops, originOf, report));
    if (!items.some(isBlock)) return items;

    let expanded = false;
    const out: unknown[] = [];
    for (const item of items) {
      if (!isBlock(item)) {
        out.push(item);
        continue;
      }
      const origin = originOf(item);
      const match =
        origin && ops.find(({ op }) => op.block === origin.component && inScope(op, origin.chain));
      if (!match) {
        out.push(item);
        continue;
      }
      report.matched.add(item._uid);
      let produced: unknown[];
      try {
        produced = [...synchronous((match.op as ExpandBlockOp<never, never>).fn(item as never))];
      } catch (error) {
        report.refusedOps.push({ uid: item._uid, op: match.index, reason: thrown(error) });
        out.push(item);
        continue;
      }
      report.changed.push({ uid: item._uid, op: match.index });
      out.push(...produced);
      expanded = true;
    }
    return expanded ? out : items;
  }

  if (typeof value === "object" && value !== null) {
    const holder = value as Record<string, unknown>;
    for (const key of Object.keys(holder)) {
      holder[key] = expandBlocks(holder[key], ops, originOf, report);
    }
    return holder;
  }

  return value;
}

type Origin = { component: string; chain: readonly string[] };

type PassReport = {
  matched: Set<string>;
  changed: { uid: string; op: number }[];
  refusedOps: StoryMigrationResult["refusedOps"];
};

function thrown(error: unknown): string {
  if (error instanceof AsyncCallbackError) return error.message;
  return `the callback threw: ${error instanceof Error ? error.message : String(error)}`;
}

/**
 * Runs every op in order over the whole tree.
 *
 * Every op addresses a block by the name and position it had before the
 * migration ran, the same names the `Before` schema types them against, so a
 * `renameBlock` does not change which later ops reach the block. A block the
 * migration created has no such name and no op reaches it.
 *
 * The tree is still walked again for each op, so an op reaches a block an
 * earlier op replaced with a copy. The original is looked up by object first,
 * so a repeated uid cannot borrow another block's name, then by uid.
 */
function runPass(
  content: unknown,
  ops: readonly MigrationOp[],
  options: RunMigrationOptions,
): PassReport {
  const report: PassReport = {
    matched: new Set(),
    changed: [],
    refusedOps: [],
  };

  const byObject = new WeakMap<object, Origin>();
  const byUid = new Map<string, Origin>();
  for (const { block, chain } of walkBlocks(content)) {
    const origin = { component: block.component, chain };
    byObject.set(block, origin);
    if (!byUid.has(block._uid)) byUid.set(block._uid, origin);
  }

  const originOf = (block: AnyBlock) => byObject.get(block) ?? byUid.get(block._uid);

  ops.forEach((op, index) => {
    if (op.kind === "expandBlock") return;
    // The space holds the block under the name the migration leaves it with.
    const spaceName = renamedBy(ops, op.block);
    const isTranslatable = (field: string) => options.isTranslatable?.(spaceName, field);
    for (const { block } of walkBlocks(content)) {
      const origin = originOf(block);
      if (!origin || op.block !== origin.component || !inScope(op, origin.chain)) continue;
      report.matched.add(block._uid);
      const before = structuredClone(comparableKeys(block));
      let refusal: string | undefined;
      try {
        refusal = applyOp(block, op, isTranslatable);
      } catch (error) {
        refusal = thrown(error);
      }
      if (refusal !== undefined) {
        report.refusedOps.push({ uid: block._uid, op: index, reason: refusal });
      } else if (!deepEqual(before, comparableKeys(block))) {
        report.changed.push({ uid: block._uid, op: index });
      }
    }
  });

  const expansions = ops
    .map((op, index) => ({ op, index }))
    .filter(({ op }) => op.kind === "expandBlock");
  if (expansions.length > 0) expandBlocks(content, expansions, originOf, report);

  return report;
}

function usedUids(content: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(content)) {
    for (const item of content) usedUids(item, into);
  } else if (isRecord(content)) {
    if (typeof content._uid === "string" && content._uid !== "") into.add(content._uid);
    for (const value of Object.values(content)) usedUids(value, into);
  }
  return into;
}

/**
 * Gives every block without a `_uid` one derived from the path to it from the
 * nearest block above that has one, such as `<parent uid>-meta-0`. Saving would
 * otherwise mint a random uid the run's record never saw, leaving an undo
 * unable to address the block. Deriving it keeps a dry run, the real run, and
 * the idempotency probe in agreement.
 */
function assignMissingUids(content: unknown): void {
  const taken = usedUids(content);
  const visit = (node: unknown, anchor: string, path: readonly string[]): void => {
    if (Array.isArray(node)) {
      node.forEach((item, at) => visit(item, anchor, [...path, String(at)]));
      return;
    }
    if (!isRecord(node)) return;
    let nextAnchor = anchor;
    let nextPath = path;
    if (typeof node.component === "string") {
      if (typeof node._uid !== "string" || node._uid === "") {
        const base = [anchor, ...path].join("-");
        let uid = base;
        for (let suffix = 1; taken.has(uid); suffix++) uid = `${base}-${suffix}`;
        taken.add(uid);
        node._uid = uid;
      }
      nextAnchor = node._uid as string;
      nextPath = [];
    }
    for (const [key, value] of Object.entries(node)) visit(value, nextAnchor, [...nextPath, key]);
  };
  visit(content, "", []);
}

export function runMigrationOnStory(
  migration: CompiledMigration,
  content: unknown,
  options: RunMigrationOptions = {},
): StoryMigrationResult {
  const before = structuredClone(content);
  const after = structuredClone(content);

  const beforeIndex = indexBlocks(before);
  const unstableBefore = findUnstableUids(before);
  const pass = runPass(after, migration.ops, options);
  assignMissingUids(after);

  // The whole migration runs a second time over its own output, which is what
  // makes a rerun safe by construction rather than by convention. Anything
  // that changes again is reported, so the run is refused instead of a rerun
  // discovering it. An op refused on this pass is fine: a rerun would refuse
  // the story rather than change it.
  //
  // Not only the `alter` ops, whose callback is the obvious way to get this
  // wrong. A structural op can fail to settle on the content it is given:
  // unwrapping a container that nests inside itself lifts the next container
  // into the field the op reads, where the following run dissolves that one
  // too. And two ops can feed each other, like a rename onto a field that a
  // later op renames another field onto.
  const rerun = runPass(structuredClone(after), migration.ops, options);
  const nonIdempotent = rerun.changed.filter(
    (entry, at, all) =>
      all.findIndex((other) => other.uid === entry.uid && other.op === entry.op) === at,
  );

  const afterIndexFinal = indexBlocks(after);
  const patches: BlockPatch[] = [];
  const inverse: BlockPatch[] = [];
  for (const [uid, beforeBlock] of beforeIndex) {
    const afterBlock = afterIndexFinal.get(uid);
    if (!afterBlock) continue; // captured by the parent's listRemove/listInsert ops
    const forward = diffBlock(beforeBlock, afterBlock);
    if (!forward) continue;
    // Patches hold values by reference; a copy keeps a caller's edits to the
    // returned content out of the record of what the migration wrote.
    patches.push(structuredClone(forward));
    const backward = diffBlock(afterBlock, beforeBlock);
    if (backward) inverse.push(structuredClone(backward));
  }

  return {
    changed: patches.length > 0,
    content: after,
    matched: pass.matched.size,
    patches,
    inverse,
    unstableUids: instabilityCausedBy(unstableBefore, findUnstableUids(after)),
    nonIdempotent,
    refusedOps: pass.refusedOps,
  };
}
