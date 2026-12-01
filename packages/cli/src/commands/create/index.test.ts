import { beforeEach, describe, expect, it, vi } from "vitest";
import { confirm, input, select } from "@inquirer/prompts";

import { createCommand } from "./";
import type { SpaceDetail, User } from "../../types";
import { handleError, requireAuthentication, toHumanReadable } from "../../utils";
import { createSpace } from "../spaces";
import { getMapiClient } from "../../api";
import {
  fetchBlueprintRepositories,
  generateProject,
  generateSpaceUrl,
  handleEnvFileCreation,
  openSpaceInBrowser,
} from "./actions";
import { getUser } from "../user/actions";
import { performInteractiveLogin } from "../login/helpers";
import { templates } from "./constants";
import { regionCodes } from "../../constants";
import type { SessionState } from "../../session";
import { session } from "../../session";
import { loggedInSessionState, loggedOutSessionState } from "../../../test/setup";

// Mock all dependencies
vi.mock("./actions", () => ({
  generateProject: vi.fn(),
  handleEnvFileCreation: vi.fn(),
  generateSpaceUrl: vi.fn(),
  openSpaceInBrowser: vi.fn(),
  fetchBlueprintRepositories: vi.fn(),
}));

vi.mock("../spaces", () => ({
  createSpace: vi.fn(),
}));

vi.mock("../user/actions", () => ({
  getUser: vi.fn(),
}));

vi.mock("../login/helpers", () => ({
  performInteractiveLogin: vi.fn(),
}));

vi.mock("../../api", () => ({
  getMapiClient: vi.fn(),
}));

vi.mock("../../utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../utils")>();
  return {
    ...actual,
    requireAuthentication: vi.fn(),
    handleError: vi.fn(),
    toHumanReadable: vi.fn(),
  };
});

vi.mock("@inquirer/prompts", () => ({
  input: vi.fn(),
  select: vi.fn(),
  confirm: vi.fn(),
}));
const { mockedUI } = vi.hoisted(() => ({
  mockedUI: {
    ok: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    title: vi.fn(),
    br: vi.fn(),
    createSpinner: vi.fn(() => ({
      succeed: vi.fn(),
      failed: vi.fn(),
      elapsedTime: 0,
    })),
  },
}));

vi.mock("../../lib/ui", () => ({
  getUI: vi.fn(() => mockedUI),
  stderrPromptContext: { output: process.stderr },
}));
const createMockSpace = (overrides: Partial<SpaceDetail> = {}): SpaceDetail => ({
  name: "Test Space",
  ai_features_disabled: false,
  suspension_causes: [],
  suspension: {
    editor: { state: "working", reason: null },
    website: { state: "working", reason: null },
    causes: [],
  },
  domain: "test-domain.com",
  uniq_domain: "test-uniq-domain",
  plan: "starter",
  plan_level: 1,
  limits: {},
  created_at: "2024-01-01T00:00:00Z",
  id: 12345,
  role: "admin",
  owner_id: 1,
  story_published_hook: "",
  environments: [],
  stories_count: 0,
  parent_id: 0,
  assets_count: 0,
  searchblok_id: "",
  duplicatable: false,
  request_count_today: 0,
  api_requests: 0,
  exceeded_requests: 0,
  routes: [],
  trial: false,
  default_root: "",
  has_slack_webhook: false,
  first_token: "space-token-123",
  traffic_limit: 0,
  ai_text_generator_disabled: false,
  ai_text_generator_feature_disabled: false,
  monthly_ai_tokens_traffic: 0,
  monthly_ai_tokens_traffic_limit: 0,
  has_pending_tasks: false,
  options: {},
  assistance_mode: false,
  languages: [],
  space_roles: [],
  collaborators: [],
  region: "eu",
  feature_limit_exceeded_flags: {},
  user_accessible_languages: null,
  ...overrides,
});

const createMockUser = (overrides: Partial<User> = {}): User => ({
  id: 1,
  userid: "test-user",
  email: "test@example.com",
  username: "testuser",
  use_username: true,
  friendly_name: "Test User",
  login_strategy: "password",
  has_org: false,
  org: {
    name: "Test Organization",
  },
  has_partner: false,
  created_at: "2024-01-01T00:00:00Z",
  notified: [],
  favourite_spaces: [],
  favourite_ideas: [],
  beta_user: true,
  track_statistics: true,
  ui_theme: {},
  totp_factor_verified: false,
  configured_2fa_options: ["otp_email"],
  disclaimer_ids: [],
  live_chat_enabled: false,
  confirmed: true,
  ...overrides,
});

const preconditions = {
  loggedOut() {
    vi.mocked(session().initializeSession).mockImplementation(async () => {
      session().state = loggedOutSessionState();
    });
  },
  hasSessionState(state: Partial<SessionState>) {
    vi.mocked(session().initializeSession).mockImplementation(async () => {
      session().state = { ...loggedInSessionState(), ...state };
    });
  },
};

describe("createCommand", () => {
  describe("--token option", () => {
    it("should use provided token, skip space creation, and update env", async () => {
      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
        {
          name: "Vue",
          value: "vue",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync([
        "node",
        "test",
        "my-project",
        "--template",
        "react",
        "--token",
        "my-access-token",
      ]);

      // Should generate project
      expect(generateProject).toHaveBeenCalledWith("react", "my-project", expect.any(String));
      // Should create .env file with provided token and session region
      expect(handleEnvFileCreation).toHaveBeenCalledWith(
        expect.any(String),
        "my-access-token",
        "eu",
        "react",
      );
      // Should NOT create space or open browser
      expect(createSpace).not.toHaveBeenCalled();
      expect(openSpaceInBrowser).not.toHaveBeenCalled();
      // Should show success message
      expect(mockedUI.ok).toHaveBeenCalledWith(
        expect.stringContaining("Your react project is ready 🎉 !"),
      );
      expect(mockedUI.info).toHaveBeenCalledWith(expect.stringContaining("Next steps:"));
    });

    it("should work with --token even when not logged in", async () => {
      preconditions.loggedOut();
      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync([
        "node",
        "test",
        "my-project",
        "--template",
        "react",
        "--token",
        "my-access-token",
        "--region",
        "us",
      ]);

      // Should generate project
      expect(generateProject).toHaveBeenCalledWith("react", "my-project", expect.any(String));
      // Should create .env file with provided token and region
      expect(handleEnvFileCreation).toHaveBeenCalledWith(
        expect.any(String),
        "my-access-token",
        "us",
        "react",
      );
      // Should NOT create space, require authentication, or prompt for login
      expect(createSpace).not.toHaveBeenCalled();
      expect(requireAuthentication).not.toHaveBeenCalled();
    });
  });
  beforeEach(async () => {
    vi.resetAllMocks();
    vi.clearAllMocks();

    // Set up mock implementations
    vi.mocked(requireAuthentication).mockReturnValue(true);
    vi.mocked(toHumanReadable).mockImplementation((str: string) =>
      str
        .split("-")
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(" "),
    );
    // Default user mock - can be overridden in individual tests
    vi.mocked(getUser).mockResolvedValue(createMockUser());
  });

  describe("template validation", () => {
    it("should accept valid template via --template flag", async () => {
      const mockSpace = createMockSpace();

      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(createSpace).mockResolvedValue(mockSpace);
      vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
      vi.mocked(openSpaceInBrowser).mockResolvedValue(undefined);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
        {
          name: "Vue",
          value: "vue",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync(["node", "test", "./my-project", "--template", "react"]);

      expect(generateProject).toHaveBeenCalledWith("react", "my-project", expect.any(String));

      // Check if createSpace was called (this is failing with 0 calls)
      expect(createSpace).toHaveBeenCalled();
      expect(createSpace).toHaveBeenCalledWith(
        {
          name: "My Project",
          domain: templates.REACT.location,
        },
        {},
      );
    });

    it("should warn and show interactive selection for invalid template", async () => {
      vi.mocked(select).mockResolvedValue("vue");
      vi.mocked(input).mockResolvedValue("./my-vue-project");

      const mockSpace = createMockSpace();

      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(createSpace).mockResolvedValue(mockSpace);
      vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
      vi.mocked(openSpaceInBrowser).mockResolvedValue(undefined);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
        {
          name: "Vue",
          value: "vue",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync(["node", "test", "--template", "invalid-template"]);

      expect(mockedUI.warn).toHaveBeenCalledWith(
        expect.stringContaining('Invalid template "invalid-template"'),
      );
      expect(select).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "Please select the technology you would like to use:",
        }),
        expect.anything(),
      );
    });

    it("should accept valid template via deprecated --blueprint flag with warning", async () => {
      const mockSpace = createMockSpace();

      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(createSpace).mockResolvedValue(mockSpace);
      vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
      vi.mocked(openSpaceInBrowser).mockResolvedValue(undefined);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
        {
          name: "Vue",
          value: "vue",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync(["node", "test", "./my-project", "--blueprint", "react"]);

      expect(mockedUI.warn).toHaveBeenCalledWith(
        "The --blueprint flag is deprecated. Please use --template instead.",
      );
      expect(generateProject).toHaveBeenCalledWith("react", "my-project", expect.any(String));
    });

    it("should prioritize --template over --blueprint when both are provided", async () => {
      const mockSpace = createMockSpace();

      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(createSpace).mockResolvedValue(mockSpace);
      vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
      vi.mocked(openSpaceInBrowser).mockResolvedValue(undefined);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
        {
          name: "Vue",
          value: "vue",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync([
        "node",
        "test",
        "./my-project",
        "--blueprint",
        "react",
        "--template",
        "vue",
      ]);

      expect(mockedUI.warn).toHaveBeenCalledWith(
        "Both --blueprint and --template provided. Using --template and ignoring --blueprint.",
      );
      expect(generateProject).toHaveBeenCalledWith("vue", "my-project", expect.any(String));
    });

    it("should warn about deprecated --blueprint flag and show interactive selection for invalid value", async () => {
      vi.mocked(select).mockResolvedValue("vue");
      vi.mocked(input).mockResolvedValue("./my-vue-project");

      const mockSpace = createMockSpace();

      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(createSpace).mockResolvedValue(mockSpace);
      vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
      vi.mocked(openSpaceInBrowser).mockResolvedValue(undefined);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
        {
          name: "Vue",
          value: "vue",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync(["node", "test", "--blueprint", "invalid-blueprint"]);

      expect(mockedUI.warn).toHaveBeenCalledWith(
        "The --blueprint flag is deprecated. Please use --template instead.",
      );
      expect(mockedUI.warn).toHaveBeenCalledWith(
        expect.stringContaining('Invalid template "invalid-blueprint"'),
      );
      expect(select).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "Please select the technology you would like to use:",
        }),
        expect.anything(),
      );
    });
  });

  describe("interactive mode", () => {
    it("should prompt for template selection when none provided", async () => {
      vi.mocked(select).mockResolvedValue("react");
      vi.mocked(input).mockResolvedValue("./my-react-project");

      const mockSpace = createMockSpace();

      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(createSpace).mockResolvedValue(mockSpace);
      vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
      vi.mocked(openSpaceInBrowser).mockResolvedValue(undefined);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
        {
          name: "Vue",
          value: "vue",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync(["node", "test"]);

      expect(select).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "Please select the technology you would like to use:",
          choices: expect.arrayContaining([
            expect.objectContaining({ name: expect.any(String), value: expect.any(String) }),
          ]),
        }),
        expect.anything(),
      );
    });

    it("should prompt for project path when none provided", async () => {
      vi.mocked(select).mockResolvedValue("vue");
      vi.mocked(input).mockResolvedValue("./my-vue-project");

      // Use createMockSpace to ensure the mock matches the Space type
      const mockSpace = createMockSpace({ id: 12345, first_token: "space-token-123" });

      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(createSpace).mockResolvedValue(mockSpace);
      vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
      vi.mocked(openSpaceInBrowser).mockResolvedValue(undefined);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
        {
          name: "Vue",
          value: "vue",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync(["node", "test"]);

      expect(input).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "What is the path for your project?",
          default: "./my-vue-project",
          validate: expect.any(Function),
        }),
        expect.anything(),
      );
    });

    it("should validate project path input correctly", async () => {
      vi.mocked(select).mockResolvedValue("react");

      const mockValidate = vi.fn();
      vi.mocked(input).mockImplementation((options) => {
        if (options.validate) {
          mockValidate.mockImplementation(options.validate);
        }

        return Object.assign(Promise.resolve("./valid-project"), { cancel: vi.fn() });
      });

      const mockSpace = createMockSpace({ id: 12345, first_token: "space-token-123" });

      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(createSpace).mockResolvedValue(mockSpace);
      vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
      vi.mocked(openSpaceInBrowser).mockResolvedValue(undefined);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
        {
          name: "Vue",
          value: "vue",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync(["node", "test"]);

      // Test validation function
      expect(mockValidate("")).toBe("Project path is required");
      expect(mockValidate("   ")).toBe("Project path is required");
      expect(mockValidate("invalid/project/name!")).toBe(
        "Project name (last part of the path) can only contain letters, numbers, hyphens, and underscores",
      );
      expect(mockValidate("./valid-project")).toBe(true);
      expect(mockValidate("./valid_project-123")).toBe(true);
    });
  });

  describe("project generation", () => {
    it("should generate project successfully and create all resources", async () => {
      // Use createMockSpace to ensure the mock matches the Space type
      const mockSpace = createMockSpace({ id: 12345, first_token: "space-token-123" });

      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
        {
          name: "Vue",
          value: "vue",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);
      vi.mocked(createSpace).mockResolvedValue(mockSpace);
      vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
      vi.mocked(openSpaceInBrowser).mockResolvedValue(undefined);

      await createCommand.parseAsync(["node", "test", "my-project", "--template", "react"]);

      // Verify project generation
      expect(generateProject).toHaveBeenCalledWith("react", "my-project", expect.any(String));
      expect(mockedUI.ok).toHaveBeenCalledWith(
        expect.stringContaining("Project my-project created successfully"),
        true,
      );

      // Verify space creation
      expect(createSpace).toHaveBeenCalledWith(
        {
          name: "My Project",
          domain: templates.REACT.location,
        },
        {},
      );

      // Verify .env file creation
      expect(handleEnvFileCreation).toHaveBeenCalledWith(
        expect.any(String),
        "space-token-123",
        "eu",
        "react",
      );

      // Verify browser opening
      expect(openSpaceInBrowser).toHaveBeenCalledWith(12345, "eu");
      expect(mockedUI.info).toHaveBeenCalledWith("Opened space in your browser");

      // Verify final success messages
      expect(mockedUI.ok).toHaveBeenCalledWith(
        expect.stringContaining("Your react project is ready 🎉 !"),
      );
      expect(mockedUI.info).toHaveBeenCalledWith(expect.stringContaining("Next steps:"));
    });

    it("should handle project generation failure", async () => {
      const generateError = new Error("Failed to generate project");
      vi.mocked(generateProject).mockRejectedValue(generateError);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
        {
          name: "Vue",
          value: "vue",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync(["node", "test", "my-project", "--template", "react"]);

      expect(handleError).toHaveBeenCalledWith(generateError, false);
    });

    it("should handle space creation failure", async () => {
      const spaceError = new Error("Failed to create space");
      vi.mocked(generateProject).mockResolvedValue(undefined);
      // Use createMockSpace for consistency, even if not used in this test
      vi.mocked(createSpace).mockRejectedValue(spaceError);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
        {
          name: "Vue",
          value: "vue",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync(["node", "test", "my-project", "--template", "react"]);

      expect(generateProject).toHaveBeenCalled();
      expect(handleError).toHaveBeenCalledWith(spaceError, false);
    });

    it("should handle .env file creation failure gracefully", async () => {
      // Use createMockSpace to ensure the mock matches the Space type
      const mockSpace = createMockSpace({ id: 12345, first_token: "space-token-123" });

      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(createSpace).mockResolvedValue(mockSpace);
      // Mock handleEnvFileCreation to return false (indicating failure)
      vi.mocked(handleEnvFileCreation).mockResolvedValue(false);
      vi.mocked(openSpaceInBrowser).mockResolvedValue(undefined);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
        {
          name: "Vue",
          value: "vue",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync(["node", "test", "my-project", "--template", "react"]);

      // Should call handleEnvFileCreation
      expect(handleEnvFileCreation).toHaveBeenCalledWith(
        expect.any(String),
        "space-token-123",
        "eu",
        "react",
      );
      // Should continue with browser opening even if .env creation fails
      expect(openSpaceInBrowser).toHaveBeenCalled();
    });

    it("should handle browser opening failure gracefully", async () => {
      // Use createMockSpace to ensure the mock matches the Space type
      const mockSpace = createMockSpace({ id: 12345, first_token: "space-token-123" });

      const browserError = new Error("Failed to open browser");
      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
        {
          name: "Vue",
          value: "vue",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);
      vi.mocked(createSpace).mockResolvedValue(mockSpace);
      vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
      vi.mocked(openSpaceInBrowser).mockRejectedValue(browserError);
      vi.mocked(generateSpaceUrl).mockReturnValue(
        "https://app.storyblok.com/#/me/spaces/12345/dashboard",
      );

      await createCommand.parseAsync(["node", "test", "my-project", "--template", "react"]);

      expect(mockedUI.warn).toHaveBeenCalledWith("Failed to open browser: Failed to open browser");
      expect(generateSpaceUrl).toHaveBeenCalledWith(12345, "eu");
      expect(mockedUI.info).toHaveBeenCalledWith(
        expect.stringContaining("You can manually open your space at:"),
      );
    });
  });

  describe("authentication", () => {
    it("should exit early if user is not authenticated", async () => {
      const { requireAuthentication } = await import("../../utils");
      vi.mocked(requireAuthentication).mockReturnValue(false);
      vi.mocked(confirm).mockResolvedValue(false); // User declines to login
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
        {
          name: "Vue",
          value: "vue",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync(["node", "test", "my-project", "--template", "react"]);

      expect(generateProject).not.toHaveBeenCalled();
      expect(createSpace).not.toHaveBeenCalled();
    });

    it("should initialize API client with correct credentials", async () => {
      const mockSpace = createMockSpace({ id: 12345, first_token: "space-token-123" });

      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(createSpace).mockResolvedValue(mockSpace);
      vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
      vi.mocked(openSpaceInBrowser).mockResolvedValue(undefined);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
        {
          name: "Vue",
          value: "vue",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync(["node", "test", "my-project", "--template", "react"]);

      expect(getMapiClient).toHaveBeenCalledWith({
        personalAccessToken: "valid-token",
        region: "eu",
      });
    });
    it("should configure the API client with the OAuth session after logging in from the prompt", async () => {
      vi.mocked(requireAuthentication).mockReturnValue(false);
      vi.mocked(confirm).mockResolvedValue(true);
      vi.mocked(performInteractiveLogin).mockResolvedValue({ authType: "oauth", region: "eu" });
      preconditions.hasSessionState({
        authType: "oauth",
        password: undefined,
        oauthAccessToken: "oauth-access-token",
        oauthExpiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      });
      vi.mocked(createSpace).mockResolvedValue(createMockSpace());
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync(["node", "test", "my-project", "--template", "react"]);

      expect(getMapiClient).toHaveBeenLastCalledWith({
        oauthToken: expect.any(Function),
        region: "eu",
      });
    });
  });

  describe("different templates", () => {
    it.each([
      ["react", "REACT"],
      ["vue", "VUE"],
      ["svelte", "SVELTE"],
      ["nuxt", "NUXT"],
      ["nextjs", "NEXTJS"],
    ] satisfies [string, keyof typeof templates][])(
      "should handle %s template correctly",
      async (template, templateKey) => {
        // Use createMockSpace to ensure the mock matches the Space type
        const mockSpace = createMockSpace({ id: 12345, first_token: "space-token-123" });

        vi.mocked(generateProject).mockResolvedValue(undefined);
        vi.mocked(createSpace).mockResolvedValue(mockSpace);
        vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
        vi.mocked(openSpaceInBrowser).mockResolvedValue(undefined);
        vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
          {
            name: "React",
            value: "react",
            template: "",
            location: "https://localhost:5173/",
            description: "",
            updated_at: "",
          },
          {
            name: "Vue",
            value: "vue",
            template: "",
            location: "https://localhost:5173/",
            description: "",
            updated_at: "",
          },
          {
            name: "Svelte",
            value: "svelte",
            template: "",
            location: "https://localhost:5173/",
            description: "",
            updated_at: "",
          },
          {
            name: "Nuxt",
            value: "nuxt",
            template: "",
            location: "https://localhost:3000/",
            description: "",
            updated_at: "",
          },
          {
            name: "Next.js",
            value: "nextjs",
            template: "",
            location: "https://localhost:3000/",
            description: "",
            updated_at: "",
          },
        ]);

        await createCommand.parseAsync(["node", "test", "my-project", "--template", template]);

        expect(generateProject).toHaveBeenCalledWith(template, "my-project", expect.any(String));
        expect(createSpace).toHaveBeenCalledWith(
          {
            name: "My Project",
            domain: templates[templateKey].location,
          },
          {},
        );
      },
    );
  });

  describe("path handling", () => {
    it("should resolve relative paths correctly", async () => {
      // Use createMockSpace to ensure the mock matches the Space type
      const mockSpace = createMockSpace({ id: 12345, first_token: "space-token-123" });

      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(createSpace).mockResolvedValue(mockSpace);
      vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
      vi.mocked(openSpaceInBrowser).mockResolvedValue(undefined);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
        {
          name: "Vue",
          value: "vue",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync([
        "node",
        "test",
        "./projects/my-project",
        "--template",
        "react",
      ]);

      expect(generateProject).toHaveBeenCalledWith(
        "react",
        "my-project",
        expect.stringContaining("projects"),
      );
      expect(handleEnvFileCreation).toHaveBeenCalledWith(
        expect.stringContaining("my-project"),
        "space-token-123",
        "eu",
        "react",
      );
    });

    it("should handle absolute paths correctly", async () => {
      // Use createMockSpace to ensure the mock matches the Space type
      const mockSpace = createMockSpace({ id: 12345, first_token: "space-token-123" });

      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(createSpace).mockResolvedValue(mockSpace);
      vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
      vi.mocked(openSpaceInBrowser).mockResolvedValue(undefined);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
        {
          name: "Vue",
          value: "vue",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync([
        "node",
        "test",
        "/absolute/path/my-project",
        "--template",
        "react",
      ]);

      expect(generateProject).toHaveBeenCalledWith("react", "my-project", "/absolute/path");
    });
  });

  describe("skip space functionality", () => {
    it("should skip space creation when --skip-space flag is provided", async () => {
      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
        {
          name: "Vue",
          value: "vue",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync([
        "node",
        "test",
        "my-project",
        "--template",
        "react",
        "--skip-space",
      ]);

      // Verify project generation still happens
      expect(generateProject).toHaveBeenCalledWith("react", "my-project", expect.any(String));
      expect(mockedUI.ok).toHaveBeenCalledWith(
        expect.stringContaining("Project my-project created successfully"),
        true,
      );

      // Verify space creation is skipped
      expect(createSpace).not.toHaveBeenCalled();
      // handleEnvFileCreation IS called with session region (eu from mock)
      expect(handleEnvFileCreation).toHaveBeenCalledWith(
        expect.any(String),
        undefined,
        "eu",
        "react",
      );
      expect(openSpaceInBrowser).not.toHaveBeenCalled();

      // Verify success message still shows
      expect(mockedUI.ok).toHaveBeenCalledWith(
        expect.stringContaining("Your react project is ready 🎉 !"),
      );
    });

    it("should skip space creation when --skip-space flag is provided with interactive mode", async () => {
      vi.mocked(select).mockResolvedValue("vue");
      vi.mocked(input).mockResolvedValue("./my-vue-project");
      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
        {
          name: "Vue",
          value: "vue",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync(["node", "test", "--skip-space"]);

      // Verify interactive prompts still work
      expect(select).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "Please select the technology you would like to use:",
        }),
        expect.anything(),
      );
      expect(input).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "What is the path for your project?",
        }),
        expect.anything(),
      );

      // Verify project generation happens
      expect(generateProject).toHaveBeenCalled();

      // Verify space-related operations are skipped
      expect(createSpace).not.toHaveBeenCalled();
      // handleEnvFileCreation IS called with session region (eu from mock)
      expect(handleEnvFileCreation).toHaveBeenCalledWith(
        expect.any(String),
        undefined,
        "eu",
        "vue",
      );
      expect(openSpaceInBrowser).not.toHaveBeenCalled();
    });

    it("should still show appropriate messages when skipping space creation", async () => {
      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
        {
          name: "Vue",
          value: "vue",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync([
        "node",
        "test",
        "my-project",
        "--template",
        "react",
        "--skip-space",
      ]);

      // Should show project creation success
      expect(mockedUI.ok).toHaveBeenCalledWith(
        expect.stringContaining("Project my-project created successfully"),
        true,
      );

      // Should show final success message
      expect(mockedUI.ok).toHaveBeenCalledWith(
        expect.stringContaining("Your react project is ready 🎉 !"),
      );

      // Should show next steps
      expect(mockedUI.info).toHaveBeenCalledWith(expect.stringContaining("Next steps:"));

      // Should NOT show space-related success messages
      expect(mockedUI.ok).not.toHaveBeenCalledWith(
        "Created .env file with Storyblok access token",
        true,
      );
      expect(mockedUI.info).not.toHaveBeenCalledWith("Opened space in your browser");
    });

    it("should handle project generation failure even when skipping space creation", async () => {
      const generateError = new Error("Failed to generate project");
      vi.mocked(generateProject).mockRejectedValue(generateError);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
        {
          name: "Vue",
          value: "vue",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync([
        "node",
        "test",
        "my-project",
        "--template",
        "react",
        "--skip-space",
      ]);

      // Should still handle the error properly
      expect(handleError).toHaveBeenCalledWith(generateError, false);

      // Should not attempt space operations
      expect(createSpace).not.toHaveBeenCalled();
      expect(handleEnvFileCreation).not.toHaveBeenCalled();
      expect(openSpaceInBrowser).not.toHaveBeenCalled();
    });

    it("should NOT prompt for space creation when --skip-space is provided", async () => {
      vi.mocked(select).mockResolvedValue("vue");
      vi.mocked(input).mockResolvedValue("./my-vue-project");
      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
        {
          name: "Vue",
          value: "vue",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync([
        "node",
        "test",
        "my-project",
        "--template",
        "react",
        "--skip-space",
      ]);

      // Should NOT prompt for space creation location
      expect(select).not.toHaveBeenCalledWith(
        expect.objectContaining({
          message: "Where would you like to create this space?",
        }),
        expect.anything(),
      );
    });
  });

  describe("space creation choices and location", () => {
    describe("eU region space creation choices", () => {
      it("should automatically create in personal account for users without org or partner", async () => {
        const mockUser = createMockUser({
          has_org: false,
          has_partner: false,
        });
        const mockSpace = createMockSpace({ id: 12345, first_token: "space-token-123" });

        vi.mocked(getUser).mockResolvedValue(mockUser);
        vi.mocked(generateProject).mockResolvedValue(undefined);
        vi.mocked(createSpace).mockResolvedValue(mockSpace);
        vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
        vi.mocked(openSpaceInBrowser).mockResolvedValue(undefined);
        vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
          {
            name: "React",
            value: "react",
            template: "",
            location: "https://localhost:5173/",
            description: "",
            updated_at: "",
          },
        ]);

        await createCommand.parseAsync(["node", "test", "my-project", "--blueprint", "react"]);

        // Should not prompt for space creation location since user has no org or partner
        expect(select).not.toHaveBeenCalledWith(
          expect.objectContaining({
            message: "Where would you like to create this space?",
          }),
        );

        // Should automatically create space with personal account (no org or partner flags)
        expect(createSpace).toHaveBeenCalledWith(
          {
            name: "My Project",
            domain: templates.REACT.location,
          },
          {},
        );
      });

      it("should show organization choice for users with org in EU region", async () => {
        const mockUser = createMockUser({
          has_org: true,
          has_partner: false,
          org: { name: "Test Organization" },
        });
        const mockSpace = createMockSpace({ id: 12345, first_token: "space-token-123" });

        vi.mocked(getUser).mockResolvedValue(mockUser);
        vi.mocked(select)
          .mockResolvedValueOnce("org") // Space creation choice
          .mockResolvedValueOnce("react"); // Blueprint choice if needed
        vi.mocked(generateProject).mockResolvedValue(undefined);
        vi.mocked(createSpace).mockResolvedValue(mockSpace);
        vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
        vi.mocked(openSpaceInBrowser).mockResolvedValue(undefined);
        vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
          {
            name: "React",
            value: "react",
            template: "",
            location: "https://localhost:5173/",
            description: "",
            updated_at: "",
          },
        ]);

        await createCommand.parseAsync(["node", "test", "my-project", "--blueprint", "react"]);

        // Should prompt for space creation location
        expect(select).toHaveBeenCalledWith(
          expect.objectContaining({
            message: "Where would you like to create this space?",
            choices: [
              { name: "My personal account", value: "personal" },
              { name: "Organization (Test Organization)", value: "org" },
            ],
          }),
          expect.anything(),
        );

        // Should create space with org flags
        expect(createSpace).toHaveBeenCalledWith(
          {
            name: "My Project",
            domain: templates.REACT.location,
          },
          {
            in_org: true,
          },
        );
      });

      it("should show partner portal choice for users with partner in EU region", async () => {
        const mockUser = createMockUser({
          has_org: false,
          has_partner: true,
        });
        const mockSpace = createMockSpace({ id: 12345, first_token: "space-token-123" });

        vi.mocked(getUser).mockResolvedValue(mockUser);
        vi.mocked(select)
          .mockResolvedValueOnce("partner") // Space creation choice
          .mockResolvedValueOnce("react"); // Blueprint choice if needed
        vi.mocked(generateProject).mockResolvedValue(undefined);
        vi.mocked(createSpace).mockResolvedValue(mockSpace);
        vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
        vi.mocked(openSpaceInBrowser).mockResolvedValue(undefined);
        vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
          {
            name: "React",
            value: "react",
            template: "",
            location: "https://localhost:5173/",
            description: "",
            updated_at: "",
          },
        ]);

        await createCommand.parseAsync(["node", "test", "my-project", "--blueprint", "react"]);

        // Should prompt for space creation location
        expect(select).toHaveBeenCalledWith(
          expect.objectContaining({
            message: "Where would you like to create this space?",
            choices: [
              { name: "My personal account", value: "personal" },
              { name: "Partner Portal", value: "partner" },
            ],
          }),
          expect.anything(),
        );

        // Should create space with partner flag
        expect(createSpace).toHaveBeenCalledWith(
          {
            name: "My Project",
            domain: templates.REACT.location,
          },
          {
            assign_partner: true,
          },
        );
      });

      it("should show all choices for users with both org and partner in EU region", async () => {
        const mockUser = createMockUser({
          has_org: true,
          has_partner: true,
          org: { name: "Test Organization" },
        });
        const mockSpace = createMockSpace({ id: 12345, first_token: "space-token-123" });

        vi.mocked(getUser).mockResolvedValue(mockUser);
        vi.mocked(select)
          .mockResolvedValueOnce("personal") // Space creation choice
          .mockResolvedValueOnce("react"); // Blueprint choice if needed
        vi.mocked(generateProject).mockResolvedValue(undefined);
        vi.mocked(createSpace).mockResolvedValue(mockSpace);
        vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
        vi.mocked(openSpaceInBrowser).mockResolvedValue(undefined);
        vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
          {
            name: "React",
            value: "react",
            template: "",
            location: "https://localhost:5173/",
            description: "",
            updated_at: "",
          },
        ]);

        await createCommand.parseAsync(["node", "test", "my-project", "--blueprint", "react"]);

        // Should prompt for space creation location with all options
        expect(select).toHaveBeenCalledWith(
          expect.objectContaining({
            message: "Where would you like to create this space?",
            choices: [
              { name: "My personal account", value: "personal" },
              { name: "Organization (Test Organization)", value: "org" },
              { name: "Partner Portal", value: "partner" },
            ],
          }),
          expect.anything(),
        );

        // Should create space with personal account (no special flags)
        expect(createSpace).toHaveBeenCalledWith(
          {
            name: "My Project",
            domain: templates.REACT.location,
          },
          {},
        );
      });
    });

    describe("non-EU region space creation behavior", () => {
      it("should automatically use organization for users with org in non-EU region", async () => {
        preconditions.hasSessionState({ region: "ca" });
        const mockUser = createMockUser({
          has_org: true,
          has_partner: false,
          org: { name: "Test Organization" },
        });
        const mockSpace = createMockSpace({ id: 12345, first_token: "space-token-123" });

        vi.mocked(getUser).mockResolvedValue(mockUser);
        vi.mocked(generateProject).mockResolvedValue(undefined);
        vi.mocked(createSpace).mockResolvedValue(mockSpace);
        vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
        vi.mocked(openSpaceInBrowser).mockResolvedValue(undefined);
        vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
          {
            name: "React",
            value: "react",
            template: "",
            location: "https://localhost:5173/",
            description: "",
            updated_at: "",
          },
        ]);

        await createCommand.parseAsync(["node", "test", "my-project", "--template", "react"]);

        // Should not prompt for space creation location in non-EU with org
        expect(select).not.toHaveBeenCalledWith(
          expect.objectContaining({
            message: "Where would you like to create this space?",
          }),
        );

        // Should create space with org flags automatically
        expect(createSpace).toHaveBeenCalledWith(
          {
            name: "My Project",
            domain: templates.REACT.location,
          },
          {
            in_org: true,
          },
        );
      });

      it("should warn and exit for users without org in non-EU region", async () => {
        preconditions.hasSessionState({ region: "ca" });
        const mockUser = createMockUser({
          has_org: false,
          has_partner: false,
        });

        vi.mocked(getUser).mockResolvedValue(mockUser);
        vi.mocked(generateProject).mockResolvedValue(undefined);
        vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
          {
            name: "React",
            value: "react",
            template: "",
            location: "https://localhost:5173/",
            description: "",
            updated_at: "",
          },
        ]);

        await createCommand.parseAsync(["node", "test", "my-project", "--template", "react"]);

        // Should show warning message (note: American spelling "organization")
        expect(mockedUI.warn).toHaveBeenCalledWith(
          "Space creation in this region is limited to Enterprise accounts. If you're part of an organization, please ensure you have the required permissions. For more information about Enterprise access, contact our Sales Team.",
        );

        // Should not attempt to create space
        expect(createSpace).not.toHaveBeenCalled();
        expect(handleEnvFileCreation).not.toHaveBeenCalled();
        expect(openSpaceInBrowser).not.toHaveBeenCalled();
      });
    });

    describe("success messages based on space creation location", () => {
      it("should show organization-specific success message when creating in org", async () => {
        const mockUser = createMockUser({
          has_org: true,
          has_partner: false,
          org: { name: "Test Organization" },
        });
        const mockSpace = createMockSpace({ id: 12345, first_token: "space-token-123" });

        vi.mocked(getUser).mockResolvedValue(mockUser);
        vi.mocked(select).mockResolvedValueOnce("org"); // Space creation choice
        vi.mocked(generateProject).mockResolvedValue(undefined);
        vi.mocked(createSpace).mockResolvedValue(mockSpace);
        vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
        vi.mocked(openSpaceInBrowser).mockResolvedValue(undefined);
        vi.mocked(generateSpaceUrl).mockReturnValue(
          "https://app.storyblok.com/#/me/spaces/12345/dashboard",
        );
        vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
          {
            name: "React",
            value: "react",
            template: "",
            location: "https://localhost:5173/",
            description: "",
            updated_at: "",
          },
        ]);

        await createCommand.parseAsync(["node", "test", "my-project", "--blueprint", "react"]);

        // Should show organization-specific success message
        expect(mockedUI.ok).toHaveBeenCalledWith(
          expect.stringContaining("Storyblok space created in organization Test Organization"),
        );
      });

      it("should show partner-specific success message when creating in partner portal", async () => {
        const mockUser = createMockUser({
          has_org: false,
          has_partner: true,
        });
        const mockSpace = createMockSpace({ id: 12345, first_token: "space-token-123" });

        vi.mocked(getUser).mockResolvedValue(mockUser);
        vi.mocked(select).mockResolvedValueOnce("partner"); // Space creation choice
        vi.mocked(generateProject).mockResolvedValue(undefined);
        vi.mocked(createSpace).mockResolvedValue(mockSpace);
        vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
        vi.mocked(openSpaceInBrowser).mockResolvedValue(undefined);
        vi.mocked(generateSpaceUrl).mockReturnValue(
          "https://app.storyblok.com/#/me/spaces/12345/dashboard",
        );
        vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
          {
            name: "React",
            value: "react",
            template: "",
            location: "https://localhost:5173/",
            description: "",
            updated_at: "",
          },
        ]);

        await createCommand.parseAsync(["node", "test", "my-project", "--blueprint", "react"]);

        // Should show partner-specific success message
        expect(mockedUI.ok).toHaveBeenCalledWith(
          expect.stringContaining("Storyblok space created in partner portal"),
        );
      });

      it("should show generic success message when creating in personal account", async () => {
        const mockUser = createMockUser({
          has_org: true,
          has_partner: true,
          org: { name: "Test Organization" },
        });
        const mockSpace = createMockSpace({ id: 12345, first_token: "space-token-123" });

        vi.mocked(getUser).mockResolvedValue(mockUser);
        vi.mocked(select).mockResolvedValueOnce("personal"); // Space creation choice
        vi.mocked(generateProject).mockResolvedValue(undefined);
        vi.mocked(createSpace).mockResolvedValue(mockSpace);
        vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
        vi.mocked(openSpaceInBrowser).mockResolvedValue(undefined);
        vi.mocked(generateSpaceUrl).mockReturnValue(
          "https://app.storyblok.com/#/me/spaces/12345/dashboard",
        );
        vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
          {
            name: "React",
            value: "react",
            template: "",
            location: "https://localhost:5173/",
            description: "",
            updated_at: "",
          },
        ]);

        await createCommand.parseAsync(["node", "test", "my-project", "--blueprint", "react"]);

        // Should show generic success message (not org or partner specific)
        expect(mockedUI.ok).toHaveBeenCalledWith(
          expect.stringMatching(
            /^Storyblok space created, preview url and \.env configured automatically/,
          ),
        );
        expect(mockedUI.ok).not.toHaveBeenCalledWith(expect.stringContaining("organization"));
        expect(mockedUI.ok).not.toHaveBeenCalledWith(expect.stringContaining("partner portal"));
      });
    });

    describe("user data fetching", () => {
      it("should handle user data fetching failure", async () => {
        const userError = new Error("Failed to fetch user");
        vi.mocked(getUser).mockRejectedValue(userError);
        vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
          {
            name: "React",
            value: "react",
            template: "",
            location: "https://localhost:5173/",
            description: "",
            updated_at: "",
          },
        ]);

        await createCommand.parseAsync(["node", "test", "my-project", "--blueprint", "react"]);

        expect(mockedUI.error).toHaveBeenCalledWith(
          "Failed to fetch user info. Your session may have expired.",
        );
        expect(generateProject).toHaveBeenCalled();
        expect(createSpace).not.toHaveBeenCalled();
      });

      it("should call getUser with correct parameters", async () => {
        const mockUser = createMockUser();
        const mockSpace = createMockSpace({ id: 12345, first_token: "space-token-123" });

        vi.mocked(getUser).mockResolvedValue(mockUser);
        vi.mocked(generateProject).mockResolvedValue(undefined);
        vi.mocked(createSpace).mockResolvedValue(mockSpace);
        vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
        vi.mocked(openSpaceInBrowser).mockResolvedValue(undefined);
        vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
          {
            name: "React",
            value: "react",
            template: "",
            location: "https://localhost:5173/",
            description: "",
            updated_at: "",
          },
        ]);

        await createCommand.parseAsync(["node", "test", "my-project", "--blueprint", "react"]);

        expect(getUser).toHaveBeenCalledWith({ personalAccessToken: "valid-token" }, "eu");
      });
    });
  });

  describe("--region flag", () => {
    it("should include region in .env file when --region is provided with --token", async () => {
      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
        {
          name: "Vue",
          value: "vue",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync([
        "node",
        "test",
        "my-project",
        "--template",
        "react",
        "--token",
        "my-access-token",
        "--region",
        "us",
      ]);

      // Should create .env file with provided token and region
      expect(handleEnvFileCreation).toHaveBeenCalledWith(
        expect.any(String),
        "my-access-token",
        "us",
        "react",
      );
    });

    it("should validate region and show error for invalid region", async () => {
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync([
        "node",
        "test",
        "my-project",
        "--template",
        "react",
        "--token",
        "my-token",
        "--region",
        "invalid",
      ]);

      // Should call handleError with invalid region error
      expect(handleError).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringContaining("The provided region: invalid is not valid"),
        }),
      );

      // Should not attempt project generation
      expect(generateProject).not.toHaveBeenCalled();
    });

    it("should accept valid regions: eu, us, cn, ca, ap", async () => {
      const validRegions = regionCodes;

      for (const region of validRegions) {
        vi.clearAllMocks();
        vi.mocked(generateProject).mockResolvedValue(undefined);
        vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
        vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
          {
            name: "React",
            value: "react",
            template: "",
            location: "https://localhost:5173/",
            description: "",
            updated_at: "",
          },
        ]);

        await createCommand.parseAsync([
          "node",
          "test",
          "my-project",
          "--template",
          "react",
          "--token",
          "token",
          "--region",
          region,
        ]);

        expect(handleError).not.toHaveBeenCalled();
        expect(generateProject).toHaveBeenCalled();
        expect(handleEnvFileCreation).toHaveBeenCalledWith(
          expect.any(String),
          "token",
          region,
          "react",
        );
      }
    });

    it("should include region in .env when creating a space with custom region", async () => {
      const mockSpace = createMockSpace({ id: 12345, first_token: "space-token-123" });

      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(createSpace).mockResolvedValue(mockSpace);
      vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
      vi.mocked(openSpaceInBrowser).mockResolvedValue(undefined);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync(["node", "test", "my-project", "--template", "react"]);

      // Should create .env file with space token and session region (eu by default in tests)
      expect(handleEnvFileCreation).toHaveBeenCalledWith(
        expect.any(String),
        "space-token-123",
        "eu",
        "react",
      );
    });

    it("should not include region in .env when --token is provided without --region", async () => {
      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync([
        "node",
        "test",
        "my-project",
        "--template",
        "react",
        "--token",
        "my-access-token",
      ]);

      // Should create .env file with session region (eu from mock) when --region not provided
      expect(handleEnvFileCreation).toHaveBeenCalledWith(
        expect.any(String),
        "my-access-token",
        "eu",
        "react",
      );
    });

    it("should work with --region and --skip-space flags together", async () => {
      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync([
        "node",
        "test",
        "my-project",
        "--template",
        "react",
        "--skip-space",
        "--region",
        "ca",
      ]);

      // Should generate project successfully
      expect(generateProject).toHaveBeenCalledWith("react", "my-project", expect.any(String));

      // Should not create space but should call handleEnvFileCreation with only the region (no token)
      expect(createSpace).not.toHaveBeenCalled();
      expect(handleEnvFileCreation).toHaveBeenCalledWith(
        expect.any(String),
        undefined,
        "ca",
        "react",
      );
    });

    it("should throw error when provided region does not match user account region during space creation", async () => {
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      // User's session region is 'eu' (from mock), but they provide 'us'
      await createCommand.parseAsync([
        "node",
        "test",
        "my-project",
        "--template",
        "react",
        "--region",
        "us",
      ]);

      // Should call handleError with region mismatch error
      expect(handleError).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringContaining(
            'Cannot create space in region "us". Your account is configured for region "eu"',
          ),
        }),
      );

      // Should not generate project or create space
      expect(generateProject).not.toHaveBeenCalled();
      expect(createSpace).not.toHaveBeenCalled();
    });

    it("should name the OAuth login's region and how to change it when --region differs from it", async () => {
      preconditions.hasSessionState({
        authType: "oauth",
        password: undefined,
        oauthAccessToken: "oauth-access-token",
        oauthExpiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      });
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      await createCommand.parseAsync([
        "node",
        "test",
        "my-project",
        "--template",
        "react",
        "--region",
        "us",
      ]);

      expect(handleError).toHaveBeenCalledWith(
        expect.objectContaining({
          message:
            'Cannot create a space in region "us": with an OAuth login, the CLI creates new spaces in the region you logged in to, Europe (eu). ' +
            "To create it in United States (us), run `storyblok logout`, then `storyblok login --oauth --region us`. Or drop `--region` to create it in Europe (eu).",
        }),
      );
      expect(createSpace).not.toHaveBeenCalled();
    });

    it("should allow region flag when it matches user account region during space creation", async () => {
      const mockSpace = createMockSpace({ id: 12345, first_token: "space-token-123" });

      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(createSpace).mockResolvedValue(mockSpace);
      vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
      vi.mocked(openSpaceInBrowser).mockResolvedValue(undefined);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      // User's session region is 'eu' (from mock), and they provide 'eu'
      await createCommand.parseAsync([
        "node",
        "test",
        "my-project",
        "--template",
        "react",
        "--region",
        "eu",
      ]);

      // Should proceed normally
      expect(handleError).not.toHaveBeenCalled();
      expect(generateProject).toHaveBeenCalled();
      expect(createSpace).toHaveBeenCalled();
      expect(handleEnvFileCreation).toHaveBeenCalledWith(
        expect.any(String),
        "space-token-123",
        "eu",
        "react",
      );
    });

    it("should not throw region mismatch error when --token is provided with different region", async () => {
      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      // User's session region is 'eu', but they provide 'us' with --token (no space creation)
      await createCommand.parseAsync([
        "node",
        "test",
        "my-project",
        "--template",
        "react",
        "--token",
        "my-token",
        "--region",
        "us",
      ]);

      // Should proceed without region mismatch error
      expect(handleError).not.toHaveBeenCalled();
      expect(generateProject).toHaveBeenCalled();
      expect(handleEnvFileCreation).toHaveBeenCalledWith(
        expect.any(String),
        "my-token",
        "us",
        "react",
      );

      // Should not create space
      expect(createSpace).not.toHaveBeenCalled();
    });

    it("should not throw region mismatch error when --skip-space is provided with different region", async () => {
      vi.mocked(generateProject).mockResolvedValue(undefined);
      vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
      vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
        {
          name: "React",
          value: "react",
          template: "",
          location: "https://localhost:5173/",
          description: "",
          updated_at: "",
        },
      ]);

      // User's session region is 'eu', but they provide 'us' with --skip-space (no space creation)
      await createCommand.parseAsync([
        "node",
        "test",
        "my-project",
        "--template",
        "react",
        "--skip-space",
        "--region",
        "us",
      ]);

      // Should proceed without region mismatch error
      expect(handleError).not.toHaveBeenCalled();
      expect(generateProject).toHaveBeenCalled();

      // Should not create space but should call handleEnvFileCreation with undefined token and region
      expect(createSpace).not.toHaveBeenCalled();
      expect(handleEnvFileCreation).toHaveBeenCalledWith(
        expect.any(String),
        undefined,
        "us",
        "react",
      );
    });

    describe("session region fallback behavior", () => {
      it("should use US session region as fallback when no --region provided with --token", async () => {
        preconditions.hasSessionState({ region: "us" });
        vi.mocked(generateProject).mockResolvedValue(undefined);
        vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
        vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
          {
            name: "React",
            value: "react",
            template: "",
            location: "https://localhost:5173/",
            description: "",
            updated_at: "",
          },
        ]);

        await createCommand.parseAsync([
          "node",
          "test",
          "my-project",
          "--template",
          "react",
          "--token",
          "my-token",
        ]);

        expect(handleEnvFileCreation).toHaveBeenCalledWith(
          expect.any(String),
          "my-token",
          "us",
          "react",
        );
      });

      it("should use CA session region as fallback when no --region provided with --skip-space", async () => {
        preconditions.hasSessionState({ region: "ca" });
        vi.mocked(generateProject).mockResolvedValue(undefined);
        vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
        vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
          {
            name: "React",
            value: "react",
            template: "",
            location: "https://localhost:5173/",
            description: "",
            updated_at: "",
          },
        ]);

        await createCommand.parseAsync([
          "node",
          "test",
          "my-project",
          "--template",
          "react",
          "--skip-space",
        ]);

        expect(handleEnvFileCreation).toHaveBeenCalledWith(
          expect.any(String),
          undefined,
          "ca",
          "react",
        );
      });

      it("should prioritize user-provided --region over session region", async () => {
        preconditions.hasSessionState({ region: "us" });
        vi.mocked(generateProject).mockResolvedValue(undefined);
        vi.mocked(handleEnvFileCreation).mockResolvedValue(true);
        vi.mocked(fetchBlueprintRepositories).mockResolvedValue([
          {
            name: "React",
            value: "react",
            template: "",
            location: "https://localhost:5173/",
            description: "",
            updated_at: "",
          },
        ]);

        // User provides 'ap' region, should use that instead of 'us' session region
        await createCommand.parseAsync([
          "node",
          "test",
          "my-project",
          "--template",
          "react",
          "--token",
          "my-token",
          "--region",
          "ap",
        ]);

        expect(handleEnvFileCreation).toHaveBeenCalledWith(
          expect.any(String),
          "my-token",
          "ap",
          "react",
        );
      });
    });
  });
});
