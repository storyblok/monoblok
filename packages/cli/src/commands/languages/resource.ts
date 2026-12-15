import type { SpaceDetail, SpaceUpdate } from "@storyblok/management-api-client";
import { getMapiClient } from "../../api";
import { languageFields } from "../../generated/mapi/resource-fields.gen";
import { embeddedCollection } from "../../lib/crud";
import { CrudError } from "../../lib/crud/errors";
import { requestBodies } from "../../lib/crud/request";
import type { CrudResource, HelpExample, Noun } from "../../lib/crud/types";

type Language = NonNullable<SpaceDetail["languages"]>[number];
type LanguageEntry = NonNullable<SpaceUpdate["languages"]>[number];

const NOUN: Noun = { singular: "language", plural: "languages" };

const CODE_CHANGE_ERROR =
  "A language's code can't be changed here: the stories' translated values would stay under the old code. Change it in the space settings in the Storyblok app.";

const languageBodies = requestBodies<LanguageEntry>()(languageFields, {}, NOUN);

export const LANGUAGES_DOCS_URL = "https://www.storyblok.com/docs/tooling/cli/languages";

const SAVE_LIST_EXAMPLE: HelpExample = {
  description: "Save every language as JSONL",
  command: "storyblok languages list --space 12345 > languages.jsonl",
};

const CREATE_EXAMPLE: HelpExample = {
  description: "Create a language",
  command: "storyblok languages create --space 12345 --set code=de --set name=German",
};

const UPDATE_EXAMPLE: HelpExample = {
  description: "Change a language's name",
  command: "storyblok languages update de --set name=Deutsch --space 12345",
};

const DEFAULT_LANGUAGE_NOTE = `The space's default language isn't in the list. The space's
default_lang_name holds its name.`;

/** For `storyblok languages --help`. */
export const LANGUAGES_HELP = {
  docsUrl: LANGUAGES_DOCS_URL,
  examples: [SAVE_LIST_EXAMPLE, CREATE_EXAMPLE, UPDATE_EXAMPLE],
  notes: [DEFAULT_LANGUAGE_NOTE],
};

export const languagesResource: CrudResource<Language> = {
  noun: NOUN,
  fields: languageFields,
  secretFields: [],
  keyField: "code",
  connect: ({ spaceId }) => {
    const client = getMapiClient();
    const path = { space_id: spaceId };
    const operations = embeddedCollection<Language, LanguageEntry>({
      noun: NOUN,
      parent: "space",
      fields: languageFields,
      keyField: "code",
      toEntry: (payload) => languageBodies.create(payload),
      read: async () => {
        const { data } = await client.spaces.get({ path, throwOnError: true });
        return data.space.languages ?? [];
      },
      write: async (languages) => {
        const { data } = await client.spaces.update({
          path,
          body: { space: { languages } },
          throwOnError: true,
        });
        return data.space.languages ?? [];
      },
    });
    return {
      ...operations,
      // The API would keep the stories' translated values under the old code
      // and clear it as the fallback of other languages.
      update: async (language, payload) => {
        if (payload.code !== undefined && payload.code !== language.code) {
          throw new CrudError(CODE_CHANGE_ERROR);
        }
        return operations.update(language, payload);
      },
    };
  },
  columns: [
    { header: "Code", value: (language) => language.code ?? "" },
    { header: "Name", value: (language) => language.name ?? "", flexible: true },
    { header: "Fallback", value: (language) => language.fallback_lang ?? "" },
    { header: "AI translation", value: (language) => language.ai_translation_code ?? "" },
  ],
  help: {
    docsUrl: LANGUAGES_DOCS_URL,
    notes: {
      list: [DEFAULT_LANGUAGE_NOTE],
      delete: ["Deleting a language doesn't delete its translated values from the stories."],
    },
    examples: {
      list: [
        SAVE_LIST_EXAMPLE,
        {
          description: "Print the language codes",
          command: "storyblok languages list --space 12345 | jq -r .code",
        },
      ],
      get: [
        {
          description: "Print a language",
          command: "storyblok languages get de --space 12345",
        },
        {
          description: "Print a language's fallback",
          command: "storyblok languages get de-at --space 12345 | jq -r .fallback_lang",
        },
      ],
      create: [
        CREATE_EXAMPLE,
        {
          description: "Create a language unless its code exists, for example in CI",
          command: `storyblok languages create --if-not-exists --space 12345 \\
  --set code=de --set name=German`,
        },
        {
          description: "Copy every language to another space",
          command: `storyblok languages list --space 12345 \\
  | storyblok languages create --if-not-exists --space 67890 -`,
        },
      ],
      update: [
        UPDATE_EXAMPLE,
        {
          description: "Let Austrian German fall back to German",
          command: "storyblok languages update de-at --set fallback_lang=de --space 12345",
        },
        {
          description: "Preview the changes a file of languages would make",
          command: "storyblok languages update --dry-run --space 12345 - < languages.jsonl",
        },
      ],
      delete: [
        {
          description: "Delete a language, after a prompt",
          command: "storyblok languages delete de --space 12345",
        },
        {
          description: "Delete a language if it exists, so reruns pass",
          command: "storyblok languages delete de --yes --if-exists --space 12345",
        },
        {
          description: "Delete every language in a file",
          command: "storyblok languages delete --yes --space 12345 - < languages.jsonl",
        },
      ],
    },
  },
};
