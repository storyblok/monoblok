import type {
  AppProvision,
  AppProvisionUpdateRequest,
  FieldType,
} from "@storyblok/management-api-client";
import { appProvisionFields } from "../../generated/mapi/resource-fields.gen";
import { CrudError } from "../../lib/crud/errors";
import type { Payload } from "../../lib/crud/fields";
import { requestBodies } from "../../lib/crud/request";
import type {
  CrudResource,
  HelpExample,
  Noun,
  ResourceRecord,
  VerbHelp,
} from "../../lib/crud/types";
import { isRecord } from "../../utils/object";
import { getSpacePlugin, listSpacePlugins, updateSpacePlugin } from "./actions";

export const NOUN: Noun = { singular: "plugin", plural: "plugins" };

export const PLUGIN_TYPES = ["space", "field"] as const;
export type PluginType = (typeof PLUGIN_TYPES)[number];

export function isPluginType(value: unknown): value is PluginType {
  return PLUGIN_TYPES.some((type) => type === value);
}

export type FieldPluginOwner = "user" | "org" | "partner";

/** A space plugin as `list` prints it. `id` is the plugin's app ID, which every write takes. */
export type SpacePluginLine = ResourceRecord & {
  type: "space";
  slug: string;
  name: string;
  plan_level: number | null;
};

/** A space plugin as `get` prints it and `update` reads it: with its settings. */
export type SpacePluginRecord = SpacePluginLine & {
  enable_space_settings: boolean;
  space_level_settings: Record<string, unknown> | null;
  public_config: Record<string, unknown> | null;
};

export type FieldPluginLine = ResourceRecord & {
  type: "field";
  name: string;
  owner: FieldPluginOwner;
};

export type PluginLine = SpacePluginLine | FieldPluginLine;

/** The installed plugin's `session` is a token for the plugin itself: never printed. */
export function toSpacePluginRecord(provision: AppProvision): SpacePluginRecord {
  return {
    type: "space",
    id: provision.app_id,
    slug: provision.slug,
    name: provision.name,
    plan_level: provision.plan_level,
    enable_space_settings: provision.enable_space_settings,
    space_level_settings: provision.space_level_settings,
    public_config: provision.public_config,
  };
}

/** Settings stay out of `list`: `get` prints them. */
export function toSpacePluginLine(provision: AppProvision): SpacePluginLine {
  const { type, id, slug, name, plan_level } = toSpacePluginRecord(provision);
  return { type, id, slug, name, plan_level };
}

export function fieldPluginOwner(fieldType: FieldType): FieldPluginOwner {
  if (fieldType.belongs_to_partner) {
    return "partner";
  }
  return fieldType.belongs_to_org ? "org" : "user";
}

export function toFieldPluginLine(fieldType: FieldType): FieldPluginLine {
  return {
    type: "field",
    id: fieldType.id,
    name: fieldType.name,
    owner: fieldPluginOwner(fieldType),
  };
}

/** The plugin's name for result and error lines: a space plugin's slug, a field plugin's name. */
export function pluginName(line: PluginLine): string {
  return line.type === "space" ? line.slug : line.name;
}

/** The plugin whose `public_config` the API writes: Content locking. */
const LOCKING_SLUG = "locking";

/** What uninstalling a plugin changes in the space besides removing it, as the backend does it. */
const UNINSTALL_EFFECTS: Record<string, string> = {
  sharedspace: "unlinks the space from its parent space",
  locales: "clears the Dimensions folder setup (folders and stories stay)",
  "advanced-paths": "deletes the real paths of all folders",
  backups: "stops the scheduled backups (the schedule is kept)",
};

/** The backend finds Algolia by name, not slug. */
const ALGOLIA_NAME = "Algolia";
const ALGOLIA_EFFECT = "deletes the Algolia credentials and index syncs stored in Storyblok";

const listFormat = new Intl.ListFormat("en", { type: "conjunction" });

/** The confirmation prompt's warning: what changes with the plugin gone. */
export function uninstallEffects(plugin: PluginLine): string {
  if (plugin.type === "field") {
    return "Other developers can't pick it for the space's blocks anymore; fields that use it keep loading it.";
  }
  const effects = [
    plugin.name === ALGOLIA_NAME ? ALGOLIA_EFFECT : UNINSTALL_EFFECTS[plugin.slug],
    "deletes the plugin's settings",
    "unassigns its field plugins from the space",
  ].filter((effect) => effect !== undefined);
  return `This ${listFormat.format(effects)}.`;
}

export const PLUGINS_DOCS_URL = "https://www.storyblok.com/docs/tooling/cli/plugins";

const LIST_EXAMPLE: HelpExample = {
  description: "List the plugins installed in a space",
  command: "storyblok plugins list --space 12345",
};

const INSTALL_EXAMPLE: HelpExample = {
  description: "Install the Task Manager unless it is installed, for example in CI",
  command: "storyblok plugins install tasks --if-not-exists --space 12345",
};

const UPDATE_EXAMPLE: HelpExample = {
  description: "Set one of a custom plugin's space-level settings",
  command: `storyblok plugins update my-plugin --space 12345 \\
  --data '{"space_level_settings":{"region":"eu"}}'`,
};

/** For `storyblok plugins --help`: one example each for the common verbs. */
export const PLUGINS_EXAMPLES = [LIST_EXAMPLE, INSTALL_EXAMPLE, UPDATE_EXAMPLE];

export const PLUGINS_HELP: VerbHelp = {
  docsUrl: PLUGINS_DOCS_URL,
  examples: {
    list: [
      LIST_EXAMPLE,
      {
        description: "List the public and lab plugins a space can install, with their slugs",
        command: "storyblok plugins list --available --space 12345",
      },
      {
        description: "List the field plugins assigned to a space",
        command: "storyblok plugins list --type field --space 12345",
      },
    ],
    get: [
      {
        description: "Print an installed plugin with its settings",
        command: "storyblok plugins get tasks --space 12345",
      },
      {
        description: "Print a field plugin",
        command: "storyblok plugins get my-color-picker --type field --space 12345",
      },
    ],
    install: [
      INSTALL_EXAMPLE,
      {
        description: "Install a lab plugin and accept its terms",
        command: "storyblok plugins install ai_translation --accept-terms --space 12345",
      },
      {
        description: "Install the plugins of one space in another",
        command: `storyblok plugins list --space 12345 \\
  | storyblok plugins install --if-not-exists --space 67890 -`,
      },
    ],
    update: [
      UPDATE_EXAMPLE,
      {
        description: "Remove one space-level setting",
        command: `storyblok plugins update my-plugin --space 12345 \\
  --data '{"space_level_settings":{"region":null}}'`,
      },
      {
        description: "Copy a plugin's settings to another space",
        command: `storyblok plugins get my-plugin --space 12345 \\
  | storyblok plugins update --space 67890 -`,
      },
    ],
    uninstall: [
      {
        description: "Uninstall a plugin, after a prompt",
        command: "storyblok plugins uninstall tasks --space 12345",
      },
      {
        description: "Remove a field plugin from a space if it is there, so reruns pass",
        command: `storyblok plugins uninstall my-color-picker --type field \\
  --yes --if-exists --space 12345`,
      },
      {
        description: "Uninstall every plugin listed in a file",
        // A space plugin's field plugins leave with it, so their own lines find nothing.
        command: "storyblok plugins uninstall --yes --if-exists --space 12345 - < plugins.jsonl",
      },
    ],
  },
};

const SPACE_PLUGIN_FIELDS = {
  writable: {
    public_config: appProvisionFields.writable.public_config,
    space_level_settings: appProvisionFields.writable.space_level_settings,
  },
  readOnly: [...appProvisionFields.readOnly, "app_id", "type"],
} as const;

type SpacePluginUpdate = AppProvisionUpdateRequest["app_provision"];

const isSettings = (value: unknown): value is Record<string, unknown> | null =>
  value === null || isRecord(value);

const spacePluginBodies = requestBodies<SpacePluginUpdate>()(
  SPACE_PLUGIN_FIELDS,
  { public_config: isSettings, space_level_settings: isSettings },
  NOUN,
);

/** The API drops a null setting, so `{}` clears one. */
function clearingNullSettings(body: SpacePluginUpdate): SpacePluginUpdate {
  return Object.fromEntries(
    Object.entries(body).map(([key, value]) => [key, value ?? {}]),
  ) as SpacePluginUpdate;
}

/**
 * The API answers a change it doesn't accept with a 401, which reads as a
 * rejected login, so the CLI refuses it first.
 */
function assertAccepts(plugin: SpacePluginRecord | undefined, payload: Payload): void {
  if (!plugin) {
    return;
  }
  if (Object.hasOwn(payload, "space_level_settings") && !plugin.enable_space_settings) {
    throw new CrudError("This plugin has no space-level settings.");
  }
  if (Object.hasOwn(payload, "public_config") && plugin.slug !== LOCKING_SLUG) {
    throw new CrudError(`Only the Content locking plugin (${LOCKING_SLUG}) takes public_config.`);
  }
}

function unsupported(verb: string): never {
  throw new CrudError(`plugins ${verb} is not supported.`, { unexpected: true });
}

/** Backs `plugins update`: the space plugins of a space, addressed by app ID or slug. */
export const spacePluginsResource: CrudResource<SpacePluginRecord> = {
  noun: NOUN,
  fields: SPACE_PLUGIN_FIELDS,
  secretFields: [],
  nameField: "slug",
  columns: [],
  help: PLUGINS_HELP,
  connect: ({ spaceId }) => {
    let installed: SpacePluginRecord[] = [];
    return {
      // One unpaginated request: the API returns every installed plugin.
      listAll: async () => {
        installed = (await listSpacePlugins(spaceId)).map(toSpacePluginRecord);
        return installed;
      },
      get: async (appId) =>
        toSpacePluginRecord((await getSpacePlugin(spaceId, appId)).app_provision),
      create: () => unsupported("create"),
      update: async (appId, payload) => {
        assertAccepts(
          installed.find((plugin) => plugin.id === appId),
          payload,
        );
        const updated = await updateSpacePlugin(
          spaceId,
          appId,
          clearingNullSettings(spacePluginBodies.update(payload)),
        );
        return toSpacePluginRecord(updated);
      },
      delete: () => unsupported("delete"),
    };
  },
};
