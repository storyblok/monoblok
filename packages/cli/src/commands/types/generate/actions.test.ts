import {
  extractBundledTypeDefinitions,
  generateStoryblokTypes,
  generateTypes,
  getComponentType,
  getStoryType,
  saveTypesToComponentsFile,
} from "./actions";
import { vol } from "memfs";
import { readFileSync } from "node:fs";
import { join, resolve } from "pathe";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Component, SpaceComponentsData } from "../../../commands/components/constants";
import type { GenerateTypesOptions } from "./constants";

// Import the mocked functions
import { saveToFile } from "../../../utils/filesystem";
import type { SpaceDatasource } from "../../datasources/constants";

// Mock datasource for testing
const mockDatasource: SpaceDatasource = {
  id: 1,
  name: "Countries",
  slug: "countries",
  created_at: "2021-08-09T12:00:00Z",
  updated_at: "2021-08-09T12:00:00Z",
  dimensions: [],
  entries: [
    { id: 101, name: "United States", value: "us", dimension_values: {} },
    { id: 102, name: "Canada", value: "ca", dimension_values: {} },
  ],
};

const componentDefaults: Pick<Component, "is_root" | "is_nestable"> = {
  is_root: false,
  is_nestable: true,
};

// Mock the filesystem module
vi.mock("../../../utils/filesystem", () => ({
  saveToFile: vi.fn().mockResolvedValue(undefined),
  resolvePath: vi.fn().mockReturnValue("/mocked/resolved/path"),
}));

// Mock the fs module
vi.mock("node:fs", () => ({
  readFileSync: vi.fn().mockReturnValue(""),
}));

vi.mock("pathe", async (importOriginal) => {
  const actual = await importOriginal<typeof import("pathe")>();
  return {
    ...actual,
    resolve: vi.fn().mockReturnValue("/mocked/path"),
    join: vi.fn().mockReturnValue("/mocked/joined/path"),
  };
});

// vi.hoisted makes these available inside the hoisted vi.mock factory below.
const {
  CUSTOM_FIELDS_PARSER_PATH,
  COMPILER_OPTIONS_PATH,
  NAMED_EXPORTS_ONLY_PATH,
  mockCustomFieldsParser,
  userModuleDefaults,
} = vi.hoisted(() => {
  const CUSTOM_FIELDS_PARSER_PATH = "/path/to/custom/parser.ts";
  const COMPILER_OPTIONS_PATH = "/path/to/compiler/options.ts";
  const NAMED_EXPORTS_ONLY_PATH = "/path/to/named-exports-only.ts";
  const customFieldsParser = vi.fn().mockImplementation((key, field) => {
    if (field.field_type === "native-color-picker") {
      return {
        [key]: {
          properties: {
            color: { type: "string" },
          },
          required: ["color"],
          type: "object",
        },
      };
    }
    return {};
  });
  return {
    CUSTOM_FIELDS_PARSER_PATH,
    COMPILER_OPTIONS_PATH,
    NAMED_EXPORTS_ONLY_PATH,
    mockCustomFieldsParser: customFieldsParser,
    userModuleDefaults: new Map<string, unknown>([
      [CUSTOM_FIELDS_PARSER_PATH, customFieldsParser],
      [COMPILER_OPTIONS_PATH, { additionalProperties: false }],
      [NAMED_EXPORTS_ONLY_PATH, undefined],
    ]),
  };
});

vi.mock("../../../utils/user-module", () => ({
  importUserModuleDefault: vi.fn(async (path: string) => userModuleDefaults.get(path)),
}));

vol.fromJSON({
  // Add a mock storyblok.ts file for testing generateStoryblokTypes
  "/mocked/path": `
// Storyblok types
export type StoryblokPropertyType = 'text' | 'textarea' | 'number' | 'boolean' | 'multilink' | 'bloks' | 'custom';

export interface StoryblokText {
  type: 'text';
  required?: boolean;
}

export interface StoryblokTextarea {
  type: 'textarea';
  required?: boolean;
}

export interface StoryblokNumber {
  type: 'number';
  required?: boolean;
}

export interface StoryblokBoolean {
  type: 'boolean';
  required?: boolean;
}

export interface StoryblokMultilink {
  type: 'multilink';
  required?: boolean;
  email_link_type?: boolean;
  asset_link_type?: boolean;
}

export interface StoryblokBloks {
  type: 'bloks';
  required?: boolean;
  restrict_components?: boolean;
  component_whitelist?: string[];
  component_group_whitelist?: string[];
  component_tag_whitelist?: number[];
  restrict_type?: 'groups' | 'components' | 'tags';
}

export interface StoryblokCustom {
  type: 'custom';
  required?: boolean;
  field_type?: string;
}
`,
});

// Set up the mock content for readFileSync
const mockStoryblokContent = vol.readFileSync("/mocked/path", "utf-8") as string;
vi.mocked(readFileSync).mockImplementation((path) => {
  if (path === "/mocked/path") {
    return mockStoryblokContent;
  }
  return "";
});

const mockSpaceData: SpaceComponentsData = {
  components: [
    {
      ...componentDefaults,
      name: "test_component",
      display_name: "Test Component",
      created_at: "2023-01-01T00:00:00Z",
      updated_at: "2023-01-01T00:00:00Z",
      id: 1,
      schema: {
        title: {
          type: "text",
          required: true,
        },
        description: {
          type: "textarea",
          required: false,
        },
      },
      internal_tags_list: [],
      internal_tag_ids: [],
    },
  ],
  datasources: [],
  groups: [],
  presets: [],
  internalTags: [],
};

describe("generate types actions", () => {
  it("should generate types successfully", async () => {
    // Create mock options
    const mockOptions: GenerateTypesOptions = {
      strict: false,
    };

    // Call the function with the correct parameters
    const result = await generateTypes(mockSpaceData, mockOptions);

    // Verify the result contains expected content
    expect(result).toContain("// This file was generated by the Storyblok CLI.");
    expect(result).toContain("// DO NOT MODIFY THIS FILE BY HAND.");
    expect(result).toContain("export interface TestComponent");
    expect(result).toContain("title: string");
    expect(result).toContain("description?: string");
    expect(result).toContain('component: "test_component"');
    expect(result).toContain("_uid: string");
    expect(result).toContain("[k: string]: unknown");
  });

  it("should generate types successfully with strict mode", async () => {
    const mockOptions: GenerateTypesOptions = {
      strict: true,
    };

    const result = await generateTypes(mockSpaceData, mockOptions);

    expect(result).not.toContain("[k: string]: unknown");
  });

  it("should apply the compiler options file's default export", async () => {
    const result = await generateTypes(mockSpaceData, {
      strict: false,
      compilerOptions: COMPILER_OPTIONS_PATH,
    });

    expect(result).toContain("export interface TestComponent");
    expect(result).not.toContain("[k: string]: unknown");
  });

  it("should generate no types when the compiler options file has no default export", async () => {
    const result = await generateTypes(mockSpaceData, {
      strict: false,
      compilerOptions: NAMED_EXPORTS_ONLY_PATH,
    });

    expect(result).toBeUndefined();
  });

  it("should generate no types when the custom fields parser file has no default export", async () => {
    const result = await generateTypes(mockSpaceData, {
      strict: false,
      customFieldsParser: NAMED_EXPORTS_ONLY_PATH,
    });

    expect(result).toBeUndefined();
  });

  it("should apply typePrefix to component type names", async () => {
    // Create mock options with typePrefix
    const mockOptions: GenerateTypesOptions = {
      strict: false,
      typePrefix: "Custom",
    };

    // Call the function with the typePrefix option
    const result = await generateTypes(mockSpaceData, mockOptions);

    // Verify that the result contains the expected prefixed type name
    expect(result).toContain("export interface CustomTestComponent");
    expect(result).toContain("title: string");
    expect(result).toContain("description?: string");
    expect(result).toContain('component: "test_component"');
    expect(result).toContain("_uid: string");
    expect(result).toContain("[k: string]: unknown");
  });

  it("should generate separate files when separateFiles option is true", async () => {
    const mockOptions: GenerateTypesOptions = {
      strict: false,
      separateFiles: true,
    };

    const result = await generateTypes(mockSpaceData, mockOptions);

    // Result should be an array of file objects
    expect(Array.isArray(result)).toBe(true);
    if (Array.isArray(result)) {
      expect(result.length).toBeGreaterThan(0);

      // Each file should have name and content properties
      result.forEach((file) => {
        expect(file).toHaveProperty("name");
        expect(file).toHaveProperty("content");
        expect(typeof file.name).toBe("string");
        expect(typeof file.content).toBe("string");
      });

      // Find the TestComponent file
      const testComponentFile = result.find((f) => f.name === "TestComponent");
      expect(testComponentFile).toBeDefined();
      if (testComponentFile) {
        expect(testComponentFile.content).toContain(
          "// This file was generated by the Storyblok CLI.",
        );
        expect(testComponentFile.content).toContain("export interface TestComponent");
        expect(testComponentFile.content).toContain("title: string");
        expect(testComponentFile.content).toContain("description?: string");
      }
    }
  });

  it("should generate content-types file when using separateFiles with content types", async () => {
    const spaceDataWithContentTypes: SpaceComponentsData = {
      components: [
        {
          name: "page",
          display_name: "Page",
          created_at: "2023-01-01T00:00:00Z",
          updated_at: "2023-01-01T00:00:00Z",
          id: 1,
          schema: {
            title: {
              type: "text",
              required: true,
            },
          },
          internal_tags_list: [],
          internal_tag_ids: [],
          is_root: true,
          is_nestable: false,
        },
        {
          name: "article",
          display_name: "Article",
          created_at: "2023-01-01T00:00:00Z",
          updated_at: "2023-01-01T00:00:00Z",
          id: 2,
          schema: {
            headline: {
              type: "text",
              required: true,
            },
          },
          internal_tags_list: [],
          internal_tag_ids: [],
          is_root: true,
          is_nestable: false,
        },
      ],
      datasources: [],
      groups: [],
      presets: [],
      internalTags: [],
    };

    const mockOptions: GenerateTypesOptions = {
      strict: false,
      separateFiles: true,
    };

    const result = await generateTypes(spaceDataWithContentTypes, mockOptions);

    expect(Array.isArray(result)).toBe(true);
    if (Array.isArray(result)) {
      // Should have content-types file
      const contentTypesFile = result.find((f) => f.name === "content-types");
      expect(contentTypesFile).toBeDefined();
      if (contentTypesFile) {
        expect(contentTypesFile.content).toContain("export type ContentType");
        expect(contentTypesFile.content).toContain("Page");
        expect(contentTypesFile.content).toContain("Article");
        expect(contentTypesFile.content).toContain("import type { Page } from './Page.d.ts';");
        expect(contentTypesFile.content).toContain(
          "import type { Article } from './Article.d.ts';",
        );
      }
    }
  });

  it("should generate datasources file when using separateFiles with datasources", async () => {
    const spaceDataWithDatasources: SpaceComponentsData = {
      components: [],
      datasources: [mockDatasource],
      groups: [],
      presets: [],
      internalTags: [],
    };

    const mockOptions: GenerateTypesOptions = {
      strict: false,
      separateFiles: true,
    };

    const result = await generateTypes(spaceDataWithDatasources, mockOptions);

    expect(Array.isArray(result)).toBe(true);
    if (Array.isArray(result)) {
      // Should have datasources file
      const datasourcesFile = result.find((f) => f.name === "datasource-types");
      expect(datasourcesFile).toBeDefined();
      if (datasourcesFile) {
        expect(datasourcesFile.content).toContain("CountriesDataSource");
        expect(datasourcesFile.content).toContain('"us"');
        expect(datasourcesFile.content).toContain('"ca"');
      }
    }
  });

  it("should handle null or missing component schema", async () => {
    for (const schema of [null, undefined]) {
      const component = {
        name: "empty_component",
        display_name: "Empty Component",
        created_at: "2023-01-01T00:00:00Z",
        updated_at: "2023-01-01T00:00:00Z",
        id: 1,
        internal_tags_list: [],
        internal_tag_ids: [],
        ...(schema === undefined ? {} : { schema }),
      };
      const spaceData = {
        components: [component],
        datasources: [],
        groups: [],
        presets: [],
        internalTags: [],
      };

      const result = await Reflect.apply(generateTypes, undefined, [spaceData, { strict: false }]);

      expect(result).toBeDefined();
    }
  });

  it("should filter out datasources with null or missing slug", async () => {
    for (const slug of [null, undefined]) {
      const spaceData = {
        components: [],
        datasources: [
          {
            id: 1,
            name: "Valid Datasource",
            slug: "valid_datasource",
            created_at: "2021-08-09T12:00:00Z",
            updated_at: "2021-08-09T12:00:00Z",
            dimensions: [],
            entries: [{ id: 1, name: "Item 1", value: "item1", dimension_values: {} }],
          },
          {
            id: 2,
            name: "Invalid Datasource",
            created_at: "2021-08-09T12:00:00Z",
            updated_at: "2021-08-09T12:00:00Z",
            dimensions: [],
            entries: [{ id: 2, name: "Item 2", value: "item2", dimension_values: {} }],
            ...(slug === undefined ? {} : { slug }),
          },
        ],
        groups: [],
        presets: [],
        internalTags: [],
      };

      const result = await Reflect.apply(generateTypes, undefined, [spaceData, { strict: false }]);

      expect(result).toBeDefined();
      if (typeof result === "string") {
        expect(result).toContain("ValidDatasourceDataSource");
        expect(result).not.toContain("InvalidDatasourceDataSource");
      }
    }
  });

  it("should handle datasource with empty entries without generating invalid types", async () => {
    const spaceDataWithEmptyDatasource: SpaceComponentsData = {
      components: [
        {
          id: 1,
          name: "page",
          display_name: "Page",
          created_at: "2021-08-09T12:00:00Z",
          updated_at: "2021-08-09T12:00:00Z",
          schema: {},
          is_root: false,
          is_nestable: true,
        },
      ],
      datasources: [
        {
          id: 1,
          name: "Icons",
          slug: "icons",
          dimensions: [],
          created_at: "2021-08-09T12:00:00Z",
          updated_at: "2021-08-09T12:00:00Z",
          entries: [],
        },
      ],
      groups: [],
      presets: [],
      internalTags: [],
    };

    const mockOptions: GenerateTypesOptions = {
      strict: false,
    };

    const result = await generateTypes(spaceDataWithEmptyDatasource, mockOptions);

    expect(result).toBeDefined();
    if (typeof result === "string") {
      expect(result).toContain("IconsDataSource");
      // Should be a valid string type, not an empty union "()"
      expect(result).not.toContain("= ()");
    }
  });

  it("should handle filter_content_type stored as a string", async () => {
    // The API returns a plain string for fields created with older versions of Storyblok, unlike its spec
    const schema = {
      author: {
        type: "option",
        pos: 0,
        source: "internal_stories",
        filter_content_type: "author",
      },
      related: {
        type: "options",
        pos: 1,
        source: "internal_stories",
        filter_content_type: ["article"],
      },
    } as unknown as Component["schema"];
    const spaceData: SpaceComponentsData = {
      components: [
        {
          id: 1,
          name: "article",
          display_name: "Article",
          created_at: "2021-08-09T12:00:00Z",
          updated_at: "2021-08-09T12:00:00Z",
          schema,
          is_root: true,
          is_nestable: false,
        },
        {
          id: 2,
          name: "author",
          display_name: "Author",
          created_at: "2021-08-09T12:00:00Z",
          updated_at: "2021-08-09T12:00:00Z",
          schema: {},
          is_root: true,
          is_nestable: false,
        },
      ],
      datasources: [],
      groups: [],
      presets: [],
      internalTags: [],
    };

    const result = await generateTypes(spaceData, { strict: false });

    expect(typeof result).toBe("string");
    expect(result).toContain("author?: ISbStoryData<Author> | string;");
    expect(result).toContain("related?: (ISbStoryData<Article> | string)[];");
  });
});

describe("getComponentType", () => {
  it("should convert component name to PascalCase", () => {
    const options: GenerateTypesOptions = {};
    expect(getComponentType("test_component", options)).toBe("TestComponent");
  });

  it("should handle special characters in component name", () => {
    const options: GenerateTypesOptions = {};
    expect(getComponentType("test-component!", options)).toBe("TestComponent");
  });

  it("should handle emojis in component name", () => {
    const options: GenerateTypesOptions = {};
    expect(getComponentType("test😀component", options)).toBe("TestComponent");
  });

  it("should handle multiple consecutive special characters", () => {
    const options: GenerateTypesOptions = {};
    expect(getComponentType("test___component", options)).toBe("TestComponent");
  });

  it("should handle component names starting with numbers", () => {
    const options: GenerateTypesOptions = {};
    expect(getComponentType("123component", options)).toBe("_123component");
  });

  it("should apply typePrefix when provided", () => {
    const options: GenerateTypesOptions = {
      typePrefix: "Custom",
    };
    expect(getComponentType("test_component", options)).toBe("CustomTestComponent");
  });

  it("should handle empty typePrefix", () => {
    const options: GenerateTypesOptions = {
      typePrefix: "",
    };
    expect(getComponentType("test_component", options)).toBe("TestComponent");
  });

  it("should apply typeSuffix when provided", () => {
    const options: GenerateTypesOptions = {
      typeSuffix: "CustomSuffixValue",
    };
    expect(getComponentType("test_component", options)).toBe("TestComponentCustomSuffixValue");
  });

  it("should handle empty typeSuffix", () => {
    const options: GenerateTypesOptions = {
      typeSuffix: "",
    };
    expect(getComponentType("test_component", options)).toBe("TestComponent");
  });

  it("should handle component names with spaces", () => {
    const options: GenerateTypesOptions = {};
    expect(getComponentType("test component", options)).toBe("TestComponent");
  });
});

describe("getStoryType", () => {
  it("should convert property names to the correct format", () => {
    // Test cases for different property name formats
    expect(getStoryType("my_property")).toBe("ISbStoryData<MyProperty>");
    expect(getStoryType("my-property")).toBe("ISbStoryData<MyProperty>");
    expect(getStoryType("myProperty")).toBe("ISbStoryData<MyProperty>");
    expect(getStoryType("MyProperty")).toBe("ISbStoryData<MyProperty>");
    expect(getStoryType("my property")).toBe("ISbStoryData<MyProperty>");
    expect(getStoryType("my_property_name")).toBe("ISbStoryData<MyPropertyName>");
  });

  it("should handle special characters and numbers", () => {
    expect(getStoryType("my_property_123")).toBe("ISbStoryData<MyProperty123>");
    expect(getStoryType("my-property!")).toBe("ISbStoryData<MyProperty>");
    expect(getStoryType("my_property@name")).toBe("ISbStoryData<MyPropertyName>");
  });

  it("should handle empty or single character properties", () => {
    expect(getStoryType("")).toBe("ISbStoryData<>");
    expect(getStoryType("a")).toBe("ISbStoryData<A>");
  });

  it("should handle prefix", () => {
    expect(getStoryType("my_property", "Custom")).toBe("ISbStoryData<CustomMyProperty>");
  });
});

describe("Storyblok type references", () => {
  // The annotation and the import used to derive the type name independently, so a
  // renamed export (richtext -> StoryblokRichTextDoc) left component files referencing
  // a name they never imported. That only surfaces in the user's project, and only
  // without skipLibCheck, so assert the two agree for every Storyblok field type.
  it("should import every Storyblok type it annotates", async () => {
    const componentWithEveryStoryblokType: Component = {
      ...componentDefaults,
      name: "field_showcase",
      display_name: "Field Showcase",
      created_at: "2023-01-01T00:00:00Z",
      updated_at: "2023-01-01T00:00:00Z",
      id: 1,
      schema: {
        body: { type: "richtext" },
        cover: { type: "asset" },
        gallery: { type: "multiasset" },
        link: { type: "multilink" },
        specs: { type: "table" },
      },
      internal_tags_list: [],
      internal_tag_ids: [],
    };

    const result = await generateTypes(
      { ...mockSpaceData, components: [componentWithEveryStoryblokType] },
      { strict: false },
    );

    expect(result).toBeTypeOf("string");
    const content = result as string;

    const imported = new Set(
      [...content.matchAll(/import type \{([^}]*)\} from/g)].flatMap((match) =>
        match[1].split(",").map((name) => name.trim()),
      ),
    );
    const referenced = new Set(
      [...content.matchAll(/\bStoryblok[A-Za-z]+\b/g)].map((match) => match[0]),
    );

    expect(referenced.size).toBeGreaterThan(0);
    expect([...referenced].filter((name) => !imported.has(name))).toEqual([]);
  });

  it("should annotate richtext fields with the exported richtext type name", async () => {
    const componentWithRichtext: Component = {
      ...componentDefaults,
      name: "article",
      display_name: "Article",
      created_at: "2023-01-01T00:00:00Z",
      updated_at: "2023-01-01T00:00:00Z",
      id: 1,
      schema: { body: { type: "richtext" } },
      internal_tags_list: [],
      internal_tag_ids: [],
    };

    const result = await generateTypes(
      { ...mockSpaceData, components: [componentWithRichtext] },
      { strict: false },
    );

    expect(result).toContain("body?: StoryblokRichTextDoc");
    expect(result).not.toContain("StoryblokRichtext;");
  });
});

describe("component property type annotations", () => {
  it("should handle text property type", async () => {
    // Create a component with text property type
    const componentWithTextType: Component = {
      ...componentDefaults,
      name: "test_component",
      display_name: "Test Component",
      created_at: "2023-01-01T00:00:00Z",
      updated_at: "2023-01-01T00:00:00Z",
      id: 1,
      schema: {
        title: {
          type: "text",
          required: true,
        },
      },
      internal_tags_list: [],
      internal_tag_ids: [],
    };

    // Create a space data with this component
    const spaceData: SpaceComponentsData = {
      components: [componentWithTextType],
      datasources: [],
      groups: [],
      presets: [],
      internalTags: [],
    };

    // Generate types
    const result = await generateTypes(spaceData, { strict: false });

    // Verify that the result contains the expected property type
    expect(result).toContain("title: string");
  });

  it("should handle textarea property type", async () => {
    // Create a component with textarea property type
    const componentWithTextareaType: Component = {
      ...componentDefaults,
      name: "test_component",
      display_name: "Test Component",
      created_at: "2023-01-01T00:00:00Z",
      updated_at: "2023-01-01T00:00:00Z",
      id: 1,
      schema: {
        description: {
          type: "textarea",
          required: false,
        },
      },
      internal_tags_list: [],
      internal_tag_ids: [],
    };

    // Create a space data with this component
    const spaceData: SpaceComponentsData = {
      components: [componentWithTextareaType],
      datasources: [],
      groups: [],
      presets: [],
      internalTags: [],
    };

    // Generate types
    const result = await generateTypes(spaceData, { strict: false });

    // Verify that the result contains the expected property type
    expect(result).toContain("description?: string");
  });

  it("should handle number property type", async () => {
    // Create a component with number property type
    const componentWithNumberType: Component = {
      ...componentDefaults,
      name: "test_component",
      display_name: "Test Component",
      created_at: "2023-01-01T00:00:00Z",
      updated_at: "2023-01-01T00:00:00Z",
      id: 1,
      schema: {
        count: {
          type: "number",
          required: false,
        },
      },
      internal_tags_list: [],
      internal_tag_ids: [],
    };

    // Create a space data with this component
    const spaceData: SpaceComponentsData = {
      components: [componentWithNumberType],
      datasources: [],
      groups: [],
      presets: [],
      internalTags: [],
    };

    // Generate types
    const result = await generateTypes(spaceData, { strict: false });

    // Verify that the result contains the expected property type
    expect(result).toContain("count?: string");
  });

  it("should handle boolean property type", async () => {
    // Create a component with boolean property type
    const componentWithBooleanType: Component = {
      ...componentDefaults,
      name: "test_component",
      display_name: "Test Component",
      created_at: "2023-01-01T00:00:00Z",
      updated_at: "2023-01-01T00:00:00Z",
      id: 1,
      schema: {
        isActive: {
          type: "boolean",
          required: false,
        },
      },
      internal_tags_list: [],
      internal_tag_ids: [],
    };

    // Create a space data with this component
    const spaceData: SpaceComponentsData = {
      components: [componentWithBooleanType],
      datasources: [],
      groups: [],
      presets: [],
      internalTags: [],
    };

    // Generate types
    const result = await generateTypes(spaceData, { strict: false });

    // Verify that the result contains the expected property type
    expect(result).toContain("isActive?: boolean");
  });

  it("should handle multilink property type", async () => {
    const componentWithMultilinkEmail: Component = {
      ...componentDefaults,
      name: "test_component",
      created_at: "2023-01-01T00:00:00Z",
      updated_at: "2023-01-01T00:00:00Z",
      id: 1,
      schema: {
        link: {
          type: "multilink",
          required: false,
          email_link_type: true,
          asset_link_type: false,
        },
      },
    };
    const spaceData1: SpaceComponentsData = {
      components: [componentWithMultilinkEmail],
      datasources: [],
      groups: [],
      presets: [],
      internalTags: [],
    };
    expect(await generateTypes(spaceData1, { strict: false })).toContain(
      'link?: Exclude<StoryblokMultilink, {linktype?: "asset"}>;',
    );

    const componentWithMultilinkBoth: Component = {
      ...componentDefaults,
      name: "test_component",
      created_at: "2023-01-01T00:00:00Z",
      updated_at: "2023-01-01T00:00:00Z",
      id: 1,
      schema: {
        link: {
          type: "multilink",
          required: false,
          email_link_type: true,
          asset_link_type: true,
        },
      },
    };
    const spaceData2: SpaceComponentsData = {
      components: [componentWithMultilinkBoth],
      datasources: [],
      groups: [],
      presets: [],
      internalTags: [],
    };
    expect(await generateTypes(spaceData2, { strict: false })).toContain(
      "link?: StoryblokMultilink;",
    );

    const componentWithMultilinkNone: Component = {
      ...componentDefaults,
      name: "test_component",
      created_at: "2023-01-01T00:00:00Z",
      updated_at: "2023-01-01T00:00:00Z",
      id: 1,
      schema: {
        link: {
          type: "multilink",
          required: false,
          email_link_type: false,
          asset_link_type: false,
        },
      },
    };
    const spaceData3: SpaceComponentsData = {
      components: [componentWithMultilinkNone],
      datasources: [],
      groups: [],
      presets: [],
      internalTags: [],
    };
    expect(await generateTypes(spaceData3, { strict: false })).toContain(
      'link?: Exclude<StoryblokMultilink, {linktype?: "email"} | {linktype?: "asset"}>;',
    );
  });

  it("should handle bloks property type with component restrictions", async () => {
    // Create a component with bloks property type and component restrictions
    const componentWithBloksType: Component = {
      ...componentDefaults,
      name: "test_component",
      display_name: "Test Component",
      created_at: "2023-01-01T00:00:00Z",
      updated_at: "2023-01-01T00:00:00Z",
      id: 1,
      schema: {
        content: {
          type: "bloks",
          required: false,
          restrict_components: true,
          component_whitelist: ["button", "image"],
        },
      },
      internal_tags_list: [],
      internal_tag_ids: [],
    };

    // Create a space data with this component
    const spaceData: SpaceComponentsData = {
      components: [componentWithBloksType],
      datasources: [],
      groups: [],
      presets: [],
      internalTags: [],
    };

    // Generate types
    const result = await generateTypes(spaceData, { strict: false });

    // Verify that the result contains the expected property type
    expect(result).toContain("content?:");
  });

  it("should handle bloks property type with tag-based restrictions", async () => {
    // Create components with different tag IDs
    const buttonComponent: Component = {
      ...componentDefaults,
      name: "button",
      display_name: "Button",
      created_at: "2023-01-01T00:00:00Z",
      updated_at: "2023-01-01T00:00:00Z",
      id: 1,
      schema: {},
      internal_tags_list: [],
      internal_tag_ids: ["1", "2"], // Has tags 1 and 2
    };

    const imageComponent: Component = {
      ...componentDefaults,
      name: "image",
      display_name: "Image",
      created_at: "2023-01-01T00:00:00Z",
      updated_at: "2023-01-01T00:00:00Z",
      id: 2,
      schema: {},
      internal_tags_list: [],
      internal_tag_ids: ["2", "3"], // Has tags 2 and 3
    };

    const textComponent: Component = {
      ...componentDefaults,
      name: "text",
      display_name: "Text",
      created_at: "2023-01-01T00:00:00Z",
      updated_at: "2023-01-01T00:00:00Z",
      id: 3,
      schema: {},
      internal_tags_list: [],
      internal_tag_ids: ["4"], // Has tag 4 only
    };

    // Create a component with bloks property type and tag-based restrictions
    const componentWithTagBasedBloks: Component = {
      ...componentDefaults,
      name: "test_component",
      display_name: "Test Component",
      created_at: "2023-01-01T00:00:00Z",
      updated_at: "2023-01-01T00:00:00Z",
      id: 4,
      schema: {
        content: {
          type: "bloks",
          required: false,
          restrict_components: true,
          restrict_type: "tags",
          component_tag_whitelist: [1, 2], // Only allow components with tags 1 or 2
        },
      },
      internal_tags_list: [],
      internal_tag_ids: [],
    };

    // Create a space data with these components
    const spaceData: SpaceComponentsData = {
      components: [buttonComponent, imageComponent, textComponent, componentWithTagBasedBloks],
      datasources: [],
      groups: [],
      presets: [],
      internalTags: [],
    };

    // Generate types
    const result = await generateTypes(spaceData, { strict: false });

    // Verify that the result contains the expected union type for tag-based restrictions
    // Should include Button and Image (both have tags 1 or 2), but not Text (only has tag 4)
    expect(result).toContain("content?:");
    expect(result).toContain("(Button | Image)[]");
  });

  it("should handle tabbed properties correctly", async () => {
    // Create a component with tabbed properties
    const componentWithTabbedProperties: Component = {
      ...componentDefaults,
      name: "test_component",
      display_name: "Test Component",
      created_at: "2023-01-01T00:00:00Z",
      updated_at: "2023-01-01T00:00:00Z",
      id: 1,
      schema: {
        "tab-content": {
          type: "tab",
          display_name: "Content",
        },
        title: {
          type: "text",
          required: true,
        },
      },
      internal_tags_list: [],
      internal_tag_ids: [],
    };

    // Create a space data with this component
    const spaceData: SpaceComponentsData = {
      components: [componentWithTabbedProperties],
      datasources: [],
      groups: [],
      presets: [],
      internalTags: [],
    };

    // Generate types
    const result = await generateTypes(spaceData, { strict: false });

    // Verify that the result contains the expected property type but not the tab
    expect(result).toContain("title: string");
    expect(result).not.toContain("tab-content");
  });

  it("should skip group properties", async () => {
    // The management API represents the editor's "Group" field as a `section`. It only
    // arranges the fields listed in `keys`, so it never holds a value of its own.
    const componentWithGroup: Component = {
      ...componentDefaults,
      name: "test_component",
      display_name: "Test Component",
      created_at: "2023-01-01T00:00:00Z",
      updated_at: "2023-01-01T00:00:00Z",
      id: 1,
      schema: {
        contact_details: {
          type: "section",
          keys: ["title"],
        },
        title: {
          type: "text",
          required: true,
        },
      },
      internal_tags_list: [],
      internal_tag_ids: [],
    };

    const spaceData: SpaceComponentsData = {
      components: [componentWithGroup],
      datasources: [],
      groups: [],
      presets: [],
      internalTags: [],
    };

    const result = await generateTypes(spaceData, { strict: false });

    expect(result).toContain("title: string");
    expect(result).not.toContain("contact_details");
  });

  it("should skip a tab marked required", async () => {
    // `required` on a layout field has no effect in the editor. The tab must not come back
    // as a required property just because its key is listed as required.
    const componentWithRequiredTab: Component = {
      ...componentDefaults,
      name: "test_component",
      display_name: "Test Component",
      created_at: "2023-01-01T00:00:00Z",
      updated_at: "2023-01-01T00:00:00Z",
      id: 1,
      schema: {
        "tab-required": {
          type: "tab",
          required: true,
          keys: ["title"],
        },
        title: {
          type: "text",
          required: true,
        },
      },
      internal_tags_list: [],
      internal_tag_ids: [],
    };

    const spaceData: SpaceComponentsData = {
      components: [componentWithRequiredTab],
      datasources: [],
      groups: [],
      presets: [],
      internalTags: [],
    };

    for (const strict of [false, true]) {
      const result = await generateTypes(spaceData, { strict });

      expect(result).toContain("title: string");
      expect(result).not.toContain("tab-required");
    }
  });

  it("should skip legacy group properties", async () => {
    // Older spaces can still hold fields of type `group`. Like `section` and `tab`,
    // they only arrange other fields and never hold a value of their own.
    const componentWithLegacyGroup: Component = {
      ...componentDefaults,
      name: "test_component",
      display_name: "Test Component",
      created_at: "2023-01-01T00:00:00Z",
      updated_at: "2023-01-01T00:00:00Z",
      id: 1,
      schema: {
        legacy_group: {
          type: "group",
        },
        title: {
          type: "text",
          required: true,
        },
      },
      internal_tags_list: [],
      internal_tag_ids: [],
    };

    const spaceData: SpaceComponentsData = {
      components: [componentWithLegacyGroup],
      datasources: [],
      groups: [],
      presets: [],
      internalTags: [],
    };

    const result = await generateTypes(spaceData, { strict: false });

    expect(result).toContain("title: string");
    expect(result).not.toContain("legacy_group");
  });

  it("should type legacy file and link properties as strings", async () => {
    // The legacy `file` and `link` field types store a bare URL string.
    const componentWithLegacyFields: Component = {
      ...componentDefaults,
      name: "test_component",
      display_name: "Test Component",
      created_at: "2023-01-01T00:00:00Z",
      updated_at: "2023-01-01T00:00:00Z",
      id: 1,
      schema: {
        legacy_file: {
          type: "file",
        },
        legacy_link: {
          type: "link",
        },
      },
      internal_tags_list: [],
      internal_tag_ids: [],
    };

    const spaceData: SpaceComponentsData = {
      components: [componentWithLegacyFields],
      datasources: [],
      groups: [],
      presets: [],
      internalTags: [],
    };

    const result = await generateTypes(spaceData, { strict: false });

    expect(result).toContain("legacy_file?: string");
    expect(result).toContain("legacy_link?: string");
  });

  it("should keep a regular field whose name starts with tab-", async () => {
    // Tabs are identified by their type, not by their key. A content field that merely
    // happens to be named `tab-...` still holds a value and belongs in the types.
    const componentWithTabPrefixedField: Component = {
      ...componentDefaults,
      name: "test_component",
      display_name: "Test Component",
      created_at: "2023-01-01T00:00:00Z",
      updated_at: "2023-01-01T00:00:00Z",
      id: 1,
      schema: {
        "tab-title": {
          type: "text",
          required: true,
        },
      },
      internal_tags_list: [],
      internal_tag_ids: [],
    };

    const spaceData: SpaceComponentsData = {
      components: [componentWithTabPrefixedField],
      datasources: [],
      groups: [],
      presets: [],
      internalTags: [],
    };

    const result = await generateTypes(spaceData, { strict: false });

    expect(result).toContain('"tab-title": string');
  });

  it("should skip malformed schema entries instead of failing", async () => {
    // The management API types every schema entry as an object, but malformed spaces
    // do occur. A single bad entry must not take down the whole command.
    const componentWithMalformedEntry = {
      ...componentDefaults,
      name: "test_component",
      display_name: "Test Component",
      created_at: "2023-01-01T00:00:00Z",
      updated_at: "2023-01-01T00:00:00Z",
      id: 1,
      schema: {
        broken: null,
        title: {
          type: "text",
          required: true,
        },
      },
      internal_tags_list: [],
      internal_tag_ids: [],
    } as unknown as Component;

    const spaceData: SpaceComponentsData = {
      components: [componentWithMalformedEntry],
      datasources: [],
      groups: [],
      presets: [],
      internalTags: [],
    };

    const result = await generateTypes(spaceData, { strict: false });

    expect(result).toContain("title: string");
    expect(result).not.toContain("broken");
  });

  it("should handle custom property type with customFieldsParser", async () => {
    // Create a component with custom property type
    const componentWithCustomType: Component = {
      ...componentDefaults,
      name: "test_component",
      display_name: "Test Component",
      created_at: "2023-01-01T00:00:00Z",
      updated_at: "2023-01-01T00:00:00Z",
      id: 1,
      schema: {
        colorPicker: {
          type: "custom",
          field_type: "native-color-picker",
          required: false,
        },
      },
      internal_tags_list: [],
      internal_tag_ids: [],
    };

    // Create a space data with this component
    const spaceData: SpaceComponentsData = {
      components: [componentWithCustomType],
      datasources: [],
      groups: [],
      presets: [],
      internalTags: [],
    };

    // Create mock options with customFieldsParser
    const mockOptions: GenerateTypesOptions = {
      strict: false,
      customFieldsParser: CUSTOM_FIELDS_PARSER_PATH,
    };

    // Reset the mock to ensure it's called with the right parameters
    mockCustomFieldsParser.mockClear();

    // Generate types
    const result = await generateTypes(spaceData, mockOptions);

    // Verify that the custom fields parser was called
    expect(mockCustomFieldsParser).toHaveBeenCalled();

    // Verify that the result contains the expected property type
    expect(result).toContain("colorPicker?:");
    expect(result).toContain("color: string");
  });
  it("should handle datasource property type", async () => {
    // Create a component with boolean property type
    const componentWithDatasourceType: Component = {
      ...componentDefaults,
      name: "test_component",
      display_name: "Test Component",
      created_at: "2023-01-01T00:00:00Z",
      updated_at: "2023-01-01T00:00:00Z",
      id: 1,
      schema: {
        sex: {
          type: "option",
          pos: 1,
          use_uuid: true,
          source: "internal",
          datasource_slug: "garden-325",
          id: "679gCtyCRbKrTlUkXBHw7w",
        },
      },
      internal_tags_list: [],
      internal_tag_ids: [],
    };

    // Create a space data with this component
    const spaceData: SpaceComponentsData = {
      components: [componentWithDatasourceType],
      datasources: [
        {
          id: 109556769159015,
          name: "Garden-325",
          slug: "garden-325",
          dimensions: [],
          created_at: "2025-11-06T13:47:38.095Z",
          updated_at: "2025-11-06T13:47:38.095Z",
          entries: [
            {
              id: 109556771421284,
              name: "deform-206",
              value: "deform-206",
              dimension_values: {},
            },
            {
              id: 109556773588069,
              name: "because-854",
              value: "because-854",
              dimension_values: {},
            },
            {
              id: 109556775738470,
              name: "even-218",
              value: "even-218",
              dimension_values: {},
            },
          ],
        },
      ],
      groups: [],
      presets: [],
      internalTags: [],
    };

    // Generate types
    const result = await generateTypes(spaceData, { strict: false });
    // Verify that the result contains the expected property type
    expect(result).toContain("sex?: Garden325DataSource");
    expect(result).toContain(
      'export type Garden325DataSource = "deform-206" | "because-854" | "even-218";',
    );
  });
});

describe("single-option empty value", () => {
  const opt = (values: string[], required: boolean, excludeEmpty: boolean) => ({
    type: "option" as const,
    pos: 0,
    required,
    exclude_empty_option: excludeEmpty,
    options: values.map((value) => ({ name: value, value })),
  });

  const generate = async (schema: Component["schema"]) => {
    const component: Component = {
      ...componentDefaults,
      name: "test_component",
      display_name: "Test Component",
      created_at: "2023-01-01T00:00:00Z",
      updated_at: "2023-01-01T00:00:00Z",
      id: 1,
      schema,
      internal_tags_list: [],
      internal_tag_ids: [],
    };
    const spaceData: SpaceComponentsData = {
      components: [component],
      datasources: [],
      groups: [],
      presets: [],
      internalTags: [],
    };
    return (await generateTypes(spaceData, { strict: false })) as string;
  };

  // "" inclusion must be driven by `required`, never by `exclude_empty_option`
  // (UI-only "Hide empty option"). Assert on the field's own union, not the
  // `[k: string]: unknown` index signature (unrelated non-strict-mode behavior).

  it('required field excludes "" regardless of exclude_empty_option', async () => {
    const result = await generate({
      first: opt(["one", "two"], true, false),
      second: opt(["one", "two"], true, true),
    });
    expect(result).toContain('first: "one" | "two";');
    expect(result).toContain('second: "one" | "two";');
    expect(result).not.toContain('first: "" | "one" | "two"');
  });

  it('non-required field includes "" regardless of exclude_empty_option', async () => {
    const result = await generate({
      third: opt(["one", "two"], false, false),
      fourth: opt(["one", "two"], false, true),
    });
    expect(result).toContain('third?: "" | "one" | "two";');
    expect(result).toContain('fourth?: "" | "one" | "two";');
  });

  it('required field with a manual empty option still excludes ""', async () => {
    const result = await generate({
      fifth: opt(["one", "two", ""], true, false),
      sixth: opt(["one", "two", ""], true, true),
    });
    expect(result).toContain('fifth: "one" | "two";');
    expect(result).toContain('sixth: "one" | "two";');
  });

  it('non-required field with a manual empty option includes "" once', async () => {
    const result = await generate({
      seventh: opt(["one", "two", ""], false, false),
      eighth: opt(["one", "two", ""], false, true),
    });
    expect(result).toContain('seventh?: "" | "one" | "two";');
    expect(result).toContain('eighth?: "" | "one" | "two";');
  });

  it('multi-options mirrors the same required-driven "" behavior on items', async () => {
    const result = await generate({
      tags: {
        type: "options",
        pos: 0,
        required: false,
        options: [
          { name: "one", value: "one" },
          { name: "two", value: "two" },
        ],
      },
      musts: {
        type: "options",
        pos: 1,
        required: true,
        options: [
          { name: "one", value: "one" },
          { name: "two", value: "two" },
        ],
      },
    });
    expect(result).toContain('tags?: ("" | "one" | "two")[];');
    expect(result).toContain('musts: ("one" | "two")[];');
  });
});

describe("generateStoryblokTypes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should generate Storyblok types successfully with default options", async () => {
    // Call the function with default options
    const result = await generateStoryblokTypes();

    // Verify that the function returns true
    expect(result).toBe(true);

    // Verify that readFileSync was called with the correct path
    expect(readFileSync).toHaveBeenCalledWith("/mocked/path", "utf-8");
    expect(resolve).toHaveBeenCalledWith(expect.any(String), "storyblok-types.d.mts");
    expect(join).toHaveBeenCalledWith(expect.any(String), "storyblok.d.ts");

    // Verify that saveToFile was called with the correct parameters
    const savedContent = vi.mocked(saveToFile).mock.calls[0][1] as string;
    const lines = savedContent.split("\n");

    // Verify the first three lines
    expect(lines[0]).toBe("// This file was generated by the Storyblok CLI.");
    expect(lines[1]).toBe("// DO NOT MODIFY THIS FILE BY HAND.");
    expect(lines[2]).toBe("import type { ISbStoryData } from '@storyblok/js';");
  });

  it("should generate Storyblok types with custom path", async () => {
    // Call the function with custom path
    const result = await generateStoryblokTypes({ path: "/custom/path" });

    // Verify that the function returns true
    expect(result).toBe(true);

    // Verify that resolve was called with the correct path
    expect(resolve).toHaveBeenCalledWith(expect.any(String), "/custom/path", "types");
  });

  it("should extract all Storyblok type definitions", async () => {
    // Call the function
    await generateStoryblokTypes();

    // Get the content passed to saveToFile
    const savedContent = vi.mocked(saveToFile).mock.calls[0][1];

    // Verify that all expected type definitions are included
    expect(savedContent).toContain(
      "export type StoryblokPropertyType = 'text' | 'textarea' | 'number' | 'boolean' | 'multilink' | 'bloks' | 'custom';",
    );
    expect(savedContent).toContain("export interface StoryblokText");
    expect(savedContent).toContain("export interface StoryblokTextarea");
    expect(savedContent).toContain("export interface StoryblokNumber");
    expect(savedContent).toContain("export interface StoryblokBoolean");
    expect(savedContent).toContain("export interface StoryblokMultilink");
    expect(savedContent).toContain("export interface StoryblokBloks");
    expect(savedContent).toContain("export interface StoryblokCustom");
  });
});

describe("extractBundledTypeDefinitions", () => {
  it("should preserve legacy declaration files without bundled regions", () => {
    const content = "export interface StoryblokAsset { id: number }\n";

    expect(extractBundledTypeDefinitions(content)).toBe(content);
  });

  it("should remove unreferenced imports, region markers and source maps", () => {
    const content = [
      'import "dotenv/config";',
      'import { Command } from "commander";',
      "//#region src/types/storyblok.d.ts",
      "interface StoryblokAsset { id: number }",
      "//#endregion",
      "export { StoryblokAsset };",
      "//# sourceMappingURL=index.d.mts.map",
    ].join("\n");

    expect(extractBundledTypeDefinitions(content)).toBe(
      ["interface StoryblokAsset { id: number }", "export { StoryblokAsset };"].join("\n"),
    );
  });

  it("should throw when the declarations reference an imported binding", () => {
    // rolldown-plugin-dts splits shared declarations into a hashed chunk and imports
    // them back with a renamed binding, indistinguishable from a value import. Dropping
    // one of those would emit a dangling type reference into the user's project.
    const content = [
      'import { a as StoryblokAsset } from "./constants-FGOZXcwP.mjs";',
      "//#region src/types/storyblok.d.ts",
      "interface StoryblokMultiasset extends Array<StoryblokAsset> {}",
      "//#endregion",
      "export { StoryblokMultiasset };",
    ].join("\n");

    expect(() => extractBundledTypeDefinitions(content)).toThrow(
      /resolve StoryblokAsset through an import/,
    );
  });

  it("should not treat a substring of a declared name as a leaked binding", () => {
    const content = [
      'import { Command } from "commander";',
      "//#region src/types/storyblok.d.ts",
      "interface CommandOptions { id: number }",
      "//#endregion",
      "export { CommandOptions };",
    ].join("\n");

    expect(extractBundledTypeDefinitions(content)).toBe(
      ["interface CommandOptions { id: number }", "export { CommandOptions };"].join("\n"),
    );
  });
});

describe("saveTypesToComponentsFile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should call saveTypesToComponentsFile with the expected path and default filename", async () => {
    const dummyTypes = "// types content";
    await saveTypesToComponentsFile("12345", dummyTypes, {});

    // We expect join to be called with the filename ending in -components.d.ts
    expect(join).toHaveBeenCalledWith(expect.any(String), `storyblok-components.d.ts`);
    // We expect saveToFile to be called with the mocked joined path and the dummy types
    expect(saveToFile).toHaveBeenCalledWith("/mocked/joined/path", dummyTypes);
  });

  it("should call saveTypesToComponentsFile with the expected path and custom filename", async () => {
    const customFilename = "my-custom-types";
    const dummyTypes = "// types content";
    await saveTypesToComponentsFile("12345", dummyTypes, { filename: customFilename });

    // We expect join to be called with the filename ending in -components.d.ts
    expect(join).toHaveBeenCalledWith(expect.any(String), `${customFilename}.d.ts`);
    // We expect saveToFile to be called with the mocked joined path and the dummy types
    expect(saveToFile).toHaveBeenCalledWith("/mocked/joined/path", dummyTypes);
  });

  it("should not double the extension when the custom filename already ends in .d.ts", async () => {
    const dummyTypes = "// types content";
    await saveTypesToComponentsFile("12345", dummyTypes, { filename: "my-custom-types.d.ts" });

    expect(join).toHaveBeenCalledWith(expect.any(String), "my-custom-types.d.ts");
    expect(join).not.toHaveBeenCalledWith(expect.any(String), "my-custom-types.d.ts.d.ts");
  });

  it("should save multiple files when separateFiles is true", async () => {
    const dummyFiles = [
      { name: "TestComponent", content: "// TestComponent content" },
      { name: "AnotherComponent", content: "// AnotherComponent content" },
      { name: "datasources", content: "// datasources content" },
    ];

    await saveTypesToComponentsFile("12345", dummyFiles, { separateFiles: true });

    // Should call saveToFile for each file
    expect(saveToFile).toHaveBeenCalledTimes(3);
    expect(saveToFile).toHaveBeenCalledWith("/mocked/joined/path", "// TestComponent content");
    expect(saveToFile).toHaveBeenCalledWith("/mocked/joined/path", "// AnotherComponent content");
    expect(saveToFile).toHaveBeenCalledWith("/mocked/joined/path", "// datasources content");
  });

  it("should ignore filename option when separateFiles is true", async () => {
    const dummyFiles = [{ name: "Component1", content: "// Component1 content" }];

    await saveTypesToComponentsFile("12345", dummyFiles, {
      separateFiles: true,
      filename: "custom-filename", // This should be ignored
    });

    // Should use the component name, not the custom filename
    expect(join).toHaveBeenCalledWith(expect.any(String), "Component1.d.ts");
    expect(join).not.toHaveBeenCalledWith(expect.any(String), "custom-filename.d.ts");
  });

  it("should handle empty array when separateFiles is true", async () => {
    const dummyFiles: Array<{ name: string; content: string }> = [];

    await saveTypesToComponentsFile("12345", dummyFiles, { separateFiles: true });

    // Should not call saveToFile for empty array
    expect(saveToFile).not.toHaveBeenCalled();
  });
});
