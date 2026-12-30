import { Component, getDebugNode, input, signal, Type } from "@angular/core";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { SbRichTextComponent } from "./rich-text.component";
import { STORYBLOK_RICHTEXT_COMPONENTS, StoryblokRichtextResolver } from "./richtext.feature";
import type { SbAngularRichTextRenderContext } from "./richtext.feature";
import type { SbRichTextDoc, SbRichTextNode } from "@storyblok/richtext";
import type { SbAngularRichTextProps } from "../types";
import {
  text,
  linkMark,
  nodeFixtures,
  markFixtures,
  tableFixtures,
  linkFixtures,
} from "@storyblok/richtext/test-utils";

/**
 * Mock custom node component
 */
@Component({
  selector: "app-custom-paragraph",
  standalone: true,
  imports: [SbRichTextComponent],
  template: `<div class="custom-node">
    <sb-rich-text [sbDocument]="data().content" />
  </div>`,
})
class MockCustomParagraphComponent {
  readonly data = input.required<SbAngularRichTextProps<"paragraph">>();
}

/**
 * Mock custom mark component
 */
@Component({
  selector: "app-custom-link",
  standalone: true,
  template: `<span class="custom-link"><ng-content /></span>`,
})
class MockCustomMarkComponent {
  readonly data = input.required<SbAngularRichTextProps<"link">>();
}

/**
 * Mock custom text component — uppercases the text content.
 */
@Component({
  selector: "app-custom-text",
  standalone: true,
  template: `<span class="custom-text">{{ data().text.toUpperCase() }}</span>`,
})
class MockCustomTextComponent {
  readonly data = input.required<SbAngularRichTextProps<"text">>();
}

/**
 * Recursive text component: passes the text node back into sb-rich-text.
 * Without loop prevention this causes infinite recursion.
 */
@Component({
  selector: "app-recursive-text",
  standalone: true,
  imports: [SbRichTextComponent],
  template: `<sb-rich-text [sbDocument]="data()" />`,
})
class RecursiveTextComponent {
  readonly data = input.required<SbAngularRichTextProps<"text">>();
}

/**
 * Creates a mock resolver that matches the StoryblokRichtextResolver interface.
 * By default returns null for all types (native HTML rendering).
 */
function createMockResolver(componentMap: Record<string, Type<unknown>> = {}) {
  const cache = new Map<string, Type<unknown>>();

  return {
    has(key: string): boolean {
      return key in componentMap;
    },
    getSync(key: string): Type<unknown> | null {
      if (cache.has(key)) {
        return cache.get(key)!;
      }
      const entry = componentMap[key];
      if (entry) {
        cache.set(key, entry);
        return entry;
      }
      return null;
    },
    async resolve(key: string): Promise<Type<unknown> | null> {
      if (cache.has(key)) {
        return cache.get(key)!;
      }
      const entry = componentMap[key];
      if (entry) {
        cache.set(key, entry);
        return entry;
      }
      return null;
    },
  };
}
// ============================================================================
// Tests: Input Handling
// ============================================================================

describe("SbRichTextComponent", () => {
  let fixture: ComponentFixture<SbRichTextComponent>;
  let resolver: ReturnType<typeof createMockResolver>;

  beforeEach(async () => {
    resolver = createMockResolver();

    await TestBed.configureTestingModule({
      imports: [SbRichTextComponent],
      providers: [
        {
          provide: StoryblokRichtextResolver,
          useValue: resolver,
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(SbRichTextComponent);
  });
  describe("input handling", () => {
    it("returns empty string for null input", async () => {
      fixture.componentRef.setInput("sbDocument", null);
      fixture.detectChanges();
      const textContent = fixture.nativeElement.textContent.trim();
      expect(textContent).toBe("");
    });

    it("returns empty string for undefined input", async () => {
      fixture.componentRef.setInput("sbDocument", undefined);
      fixture.detectChanges();
      const textContent = fixture.nativeElement.textContent.trim();
      expect(textContent).toBe("");
    });

    it("returns empty string for empty array", async () => {
      fixture.componentRef.setInput("sbDocument", []);
      fixture.detectChanges();
      const textContent = fixture.nativeElement.textContent.trim();
      expect(textContent).toBe("");
    });
  });
  describe("nodes", () => {
    nodeFixtures.forEach(({ title, input, expected }) => {
      it(title, () => {
        fixture.componentRef.setInput("sbDocument", input);
        fixture.detectChanges();
        const html = fixture.nativeElement.innerHTML.trim();
        expect(html).toBe(expected);
      });
    });
  });
  describe("marks", () => {
    markFixtures.forEach(({ title, input, expected }) => {
      it(title, () => {
        fixture.componentRef.setInput("sbDocument", input);
        fixture.detectChanges();
        const html = fixture.nativeElement.innerHTML.trim();
        expect(html).toBe(expected);
      });
    });
  });
  describe("links", () => {
    linkFixtures.forEach(({ title, input, expected }) => {
      it(title, () => {
        fixture.componentRef.setInput("sbDocument", input);
        fixture.detectChanges();
        const html = fixture.nativeElement.innerHTML.trim();
        expect(html).toBe(expected);
      });
    });
  });
  describe("tables", () => {
    tableFixtures.forEach(({ title, input, expected }) => {
      it(title, () => {
        fixture.componentRef.setInput("sbDocument", input);
        fixture.detectChanges();
        const html = fixture.nativeElement.innerHTML.trim();
        expect(html).toBe(expected);
      });
    });
  });
  describe("custom renderers", () => {
    it("overrides node rendering with custom component", async () => {
      const node: SbRichTextNode = { type: "paragraph", content: [text("Hello")] };
      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [SbRichTextComponent],
        providers: [
          {
            provide: StoryblokRichtextResolver,
            useValue: createMockResolver({ paragraph: MockCustomParagraphComponent }),
          },
        ],
      }).compileComponents();
      fixture = TestBed.createComponent(SbRichTextComponent);

      fixture.componentRef.setInput("sbDocument", node);
      fixture.detectChanges();
      const customNode = fixture.nativeElement.querySelector(".custom-node");

      expect(customNode).toBeTruthy();
      expect(customNode.textContent.trim()).toBe("Hello");
    });

    it("overrides mark rendering with custom component", async () => {
      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [SbRichTextComponent],
        providers: [
          {
            provide: StoryblokRichtextResolver,
            useValue: createMockResolver({ link: MockCustomMarkComponent }),
          },
        ],
      }).compileComponents();
      fixture = TestBed.createComponent(SbRichTextComponent);

      const node: SbRichTextNode = {
        type: "paragraph",
        content: [text("Bold Link", [{ type: "bold" }, linkMark("https://example.com")])],
      };
      fixture.componentRef.setInput("sbDocument", node);
      fixture.detectChanges();

      const customMark = fixture.nativeElement.querySelector(".custom-link");

      expect(customMark).toBeTruthy();
      expect(customMark.textContent.trim()).toContain("Bold Link");
    });

    it("allows custom code_block component to control attribute placement", async () => {
      @Component({
        selector: "app-custom-code-block",
        standalone: true,
        imports: [SbRichTextComponent],
        template: `
          <pre class="language-{{ lang() }}">
          <code [attr.data-lang]="lang()">
            <sb-rich-text [sbDocument]="data().content" />
          </code>
        </pre>
        `,
      })
      class MockCustomCodeBlockComponent {
        readonly data = input.required<SbAngularRichTextProps<"code_block">>();
        lang = () => (this.data()?.attrs?.["class"] as string) || "";
      }

      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [SbRichTextComponent],
        providers: [
          {
            provide: StoryblokRichtextResolver,
            useValue: createMockResolver({ code_block: MockCustomCodeBlockComponent }),
          },
        ],
      }).compileComponents();
      fixture = TestBed.createComponent(SbRichTextComponent);

      const codeBlock: SbRichTextNode = {
        type: "code_block",
        attrs: { class: "js" },
        content: [text("const x: number = 1;")],
      };
      fixture.componentRef.setInput("sbDocument", codeBlock);
      fixture.detectChanges();

      const pre = fixture.nativeElement.querySelector("pre");
      const code = fixture.nativeElement.querySelector("code");
      expect(pre?.className).toBe("language-js");
      expect(code?.getAttribute("data-lang")).toBe("js");
    });

    it("passes sbData to custom components via context input", async () => {
      @Component({
        selector: "app-ctx-text",
        standalone: true,
        template: `<span class="ctx-text">{{ prefix() }}{{ data().text }}</span>`,
      })
      class ContextTextComponent {
        readonly data = input.required<SbAngularRichTextProps<"text">>();
        readonly context = input<SbAngularRichTextRenderContext>();
        readonly prefix = () =>
          (this.context()?.data as { prefix?: string } | undefined)?.prefix ?? "";
      }

      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [SbRichTextComponent],
        providers: [
          {
            provide: StoryblokRichtextResolver,
            useValue: createMockResolver({ text: ContextTextComponent }),
          },
        ],
      }).compileComponents();
      fixture = TestBed.createComponent(SbRichTextComponent);

      const node: SbRichTextNode = {
        type: "paragraph",
        content: [text("world")],
      };
      fixture.componentRef.setInput("sbDocument", node);
      fixture.componentRef.setInput("sbData", { prefix: "hello " });
      fixture.detectChanges();

      const span = fixture.nativeElement.querySelector(".ctx-text");
      expect(span?.textContent).toBe("hello world");
    });

    it("does not throw when a custom component does not declare a context input", async () => {
      // MockCustomParagraphComponent has no context input — setInput should be caught silently.
      const node: SbRichTextNode = { type: "paragraph", content: [text("Hello")] };
      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [SbRichTextComponent],
        providers: [
          {
            provide: StoryblokRichtextResolver,
            useValue: createMockResolver({ paragraph: MockCustomParagraphComponent }),
          },
        ],
      }).compileComponents();
      fixture = TestBed.createComponent(SbRichTextComponent);

      fixture.componentRef.setInput("sbDocument", node);
      fixture.componentRef.setInput("sbData", { foo: "bar" });

      expect(() => fixture.detectChanges()).not.toThrow();
      expect(fixture.nativeElement.querySelector(".custom-node")).toBeTruthy();
    });

    it("passes sbData to custom mark components via context input", async () => {
      @Component({
        selector: "app-ctx-bold",
        standalone: true,
        template: `<b class="ctx-bold" [attr.data-prefix]="prefix()"><ng-content /></b>`,
      })
      class ContextBoldComponent {
        readonly data = input.required<SbAngularRichTextProps<"bold">>();
        readonly context = input<SbAngularRichTextRenderContext>();
        readonly prefix = () =>
          (this.context()?.data as { prefix?: string } | undefined)?.prefix ?? "";
      }

      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [SbRichTextComponent],
        providers: [
          {
            provide: StoryblokRichtextResolver,
            useValue: createMockResolver({ bold: ContextBoldComponent }),
          },
        ],
      }).compileComponents();
      fixture = TestBed.createComponent(SbRichTextComponent);

      const node: SbRichTextNode = {
        type: "paragraph",
        content: [text("hello", [{ type: "bold" }])],
      };
      fixture.componentRef.setInput("sbDocument", node);
      fixture.componentRef.setInput("sbData", { prefix: "test" });
      fixture.detectChanges();

      const bold = fixture.nativeElement.querySelector(".ctx-bold");
      expect(bold).toBeTruthy();
      expect(bold.getAttribute("data-prefix")).toBe("test");
    });

    it("renders custom text component when text type is registered", async () => {
      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [SbRichTextComponent],
        providers: [
          {
            provide: StoryblokRichtextResolver,
            useValue: createMockResolver({ text: MockCustomTextComponent }),
          },
        ],
      }).compileComponents();
      fixture = TestBed.createComponent(SbRichTextComponent);

      const node: SbRichTextNode = {
        type: "paragraph",
        content: [text("hello"), text("world")],
      };
      fixture.componentRef.setInput("sbDocument", node);
      fixture.detectChanges();

      const spans = fixture.nativeElement.querySelectorAll(".custom-text");
      expect(spans.length).toBe(2);
      expect(spans[0].textContent.trim()).toBe("HELLO");
      expect(spans[1].textContent.trim()).toBe("WORLD");
    });

    it("uses the custom text component for linked text", async () => {
      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [SbRichTextComponent],
        providers: [
          {
            provide: StoryblokRichtextResolver,
            useValue: createMockResolver({ text: MockCustomTextComponent }),
          },
        ],
      }).compileComponents();
      fixture = TestBed.createComponent(SbRichTextComponent);

      const node: SbRichTextNode = {
        type: "paragraph",
        content: [
          text("plain"),
          text("linked", [linkMark("/x")]),
          text("bold", [{ type: "bold" }, linkMark("/x")]),
        ],
      };
      fixture.componentRef.setInput("sbDocument", node);
      fixture.detectChanges();

      expect(fixture.nativeElement.querySelectorAll("a").length).toBe(1);
      const spans = fixture.nativeElement.querySelectorAll("a .custom-text");
      expect(spans.length).toBe(2);
      expect(spans[0].textContent.trim()).toBe("LINKED");
      expect(spans[1].textContent.trim()).toBe("BOLD");
    });

    it("uses the custom text component inside a custom link component", async () => {
      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [SbRichTextComponent],
        providers: [
          {
            provide: StoryblokRichtextResolver,
            useValue: createMockResolver({
              text: MockCustomTextComponent,
              link: MockCustomMarkComponent,
            }),
          },
        ],
      }).compileComponents();
      fixture = TestBed.createComponent(SbRichTextComponent);

      const node: SbRichTextNode = {
        type: "paragraph",
        content: [text("bold", [linkMark("/x"), { type: "bold" }])],
      };
      fixture.componentRef.setInput("sbDocument", node);
      fixture.detectChanges();

      const spans = fixture.nativeElement.querySelectorAll(".custom-link .custom-text");
      expect(spans.length).toBe(1);
      expect(spans[0].textContent.trim()).toBe("BOLD");
    });

    it("waits for a lazy text component before creating a custom link component", async () => {
      @Component({
        selector: "app-collapsed-link",
        template: `@if (open()) {
          <span class="custom-link"><ng-content /></span>
        }`,
      })
      class CollapsedLinkComponent {
        readonly data = input.required<SbAngularRichTextProps<"link">>();
        readonly open = signal(false);
      }

      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [SbRichTextComponent],
        providers: [
          {
            provide: STORYBLOK_RICHTEXT_COMPONENTS,
            useValue: { text: async () => MockCustomTextComponent, link: CollapsedLinkComponent },
          },
        ],
      }).compileComponents();
      fixture = TestBed.createComponent(SbRichTextComponent);

      const node: SbRichTextNode = {
        type: "paragraph",
        content: [text("plain "), text("linked", [linkMark("/x")])],
      };
      fixture.componentRef.setInput("sbDocument", node);
      fixture.detectChanges();
      await new Promise((r) => setTimeout(r));

      const link = fixture.debugElement.nativeElement.querySelector("app-collapsed-link");
      getDebugNode(link)!.componentInstance.open.set(true);
      TestBed.tick();

      expect(link.querySelector(".custom-link .custom-text").textContent).toBe("LINKED");
    });

    describe("lazy components inside links", () => {
      const linkedDocument: SbRichTextNode = {
        type: "paragraph",
        content: [
          text("before "),
          text("linked ", [linkMark("/x")]),
          text("bold", [{ type: "bold" }, linkMark("/x")]),
          text(" after"),
        ],
      };

      async function renderWith(components: Record<string, unknown>) {
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
          providers: [{ provide: STORYBLOK_RICHTEXT_COMPONENTS, useValue: components }],
        });
        fixture = TestBed.createComponent(SbRichTextComponent);
        fixture.componentRef.setInput("sbDocument", linkedDocument);
        fixture.detectChanges();
        await fixture.whenStable();
        return fixture.nativeElement as HTMLElement;
      }

      it("uses a lazy custom link component", async () => {
        const el = await renderWith({ link: async () => MockCustomMarkComponent });

        const links = el.querySelectorAll(".custom-link");
        expect(Array.from(links, (link) => link.textContent)).toEqual(["linked ", "bold"]);
        expect(el.querySelector("a")).toBeNull();
        expect(el.textContent).toBe("before linked bold after");
      });

      it("uses a lazy custom mark component inside a native link", async () => {
        const el = await renderWith({ bold: async () => MockCustomMarkComponent });

        expect(el.querySelectorAll("a").length).toBe(1);
        expect(el.querySelector("a .custom-link")?.textContent).toBe("bold");
        expect(el.textContent).toBe("before linked bold after");
      });

      it("keeps the app unstable until lazy components are rendered, so server HTML has them", async () => {
        const load = (component: Type<unknown>) => () =>
          new Promise((resolve) => setTimeout(() => resolve(component), 10));
        const el = await renderWith({
          link: load(MockCustomMarkComponent),
          text: load(MockCustomTextComponent),
        });

        const links = el.querySelectorAll(".custom-link .custom-text");
        expect(Array.from(links, (link) => link.textContent)).toEqual(["LINKED ", "BOLD"]);
      });

      it("falls back to the native mark when its component fails to load", async () => {
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
        const el = await renderWith({
          link: async () => MockCustomMarkComponent,
          bold: () => Promise.reject(new Error("chunk failed")),
        });
        await new Promise((resolve) => setTimeout(resolve));

        expect(el.querySelector("strong")?.textContent).toBe("bold");
        expect(el.textContent).toBe("before linked bold after");
        expect(consoleError).toHaveBeenCalled();
        consoleError.mockRestore();
      });

      it("falls back to the native link when the component fails to load", async () => {
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
        const error = new Error("chunk failed");
        const el = await renderWith({ link: () => Promise.reject(error) });

        expect(el.querySelector("a")?.textContent).toBe("linked bold");
        expect(el.textContent).toBe("before linked bold after");
        expect(consoleError).toHaveBeenCalledWith(expect.stringContaining("[storyblok]"), error);
        consoleError.mockRestore();
      });
    });

    it("prevents infinite loop when a custom text component uses sb-rich-text internally", async () => {
      // RecursiveTextComponent feeds the same text node back into <sb-rich-text>.
      // Without prevention this blows the call stack.
      // With prevention: a child EnvironmentInjector is created with 'text' excluded,
      // so the nested <sb-rich-text> falls back to native text rendering.
      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [SbRichTextComponent],
        providers: [
          {
            provide: StoryblokRichtextResolver,
            useValue: createMockResolver({ text: RecursiveTextComponent }),
          },
        ],
      }).compileComponents();
      fixture = TestBed.createComponent(SbRichTextComponent);

      const node: SbRichTextNode = {
        type: "paragraph",
        content: [text("hello")],
      };
      fixture.componentRef.setInput("sbDocument", node);

      expect(() => fixture.detectChanges()).not.toThrow();
      expect(fixture.nativeElement.textContent).toContain("hello");
    });

    it("preserves all ancestor excluded types across multiple nesting levels", async () => {
      // Scenario: both `paragraph` and `text` have custom components that each
      // re-render their node via <sb-rich-text>.
      //
      // Without the fix the child injector for `text` creates Set(['text']),
      // forgetting that `paragraph` is already excluded. The innermost
      // <sb-rich-text> then re-enables the paragraph custom component and
      // recurses infinitely.
      //
      // With the fix the excluded set accumulates: Set(['paragraph', 'text']),
      // so both types fall back to native rendering at the deepest level.

      @Component({
        selector: "app-recursive-paragraph",
        standalone: true,
        imports: [SbRichTextComponent],
        template: `<sb-rich-text [sbDocument]="data()" />`,
      })
      class RecursiveParagraphComponent {
        readonly data = input.required<SbAngularRichTextProps<"paragraph">>();
      }

      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [SbRichTextComponent],
        providers: [
          {
            provide: StoryblokRichtextResolver,
            useValue: createMockResolver({
              paragraph: RecursiveParagraphComponent,
              text: RecursiveTextComponent,
            }),
          },
        ],
      }).compileComponents();
      fixture = TestBed.createComponent(SbRichTextComponent);

      const node: SbRichTextNode = {
        type: "paragraph",
        content: [text("hello")],
      };
      fixture.componentRef.setInput("sbDocument", node);

      expect(() => fixture.detectChanges()).not.toThrow();
      expect(fixture.nativeElement.textContent).toContain("hello");
    });
  });

  // ============================================================================
  // Tests: Blok Nodes
  // ============================================================================

  describe("blok nodes", () => {
    it("renders blok via StoryblokComponent when body has items", async () => {
      const blokDoc: SbRichTextDoc = {
        type: "doc",
        content: [
          {
            type: "blok",
            attrs: {
              id: "blok-123",
              body: [
                { _uid: "1", component: "button", title: "Click Me" },
                { _uid: "2", component: "button", title: "Submit" },
              ],
            },
          },
        ],
      };
      fixture.componentRef.setInput("sbDocument", blokDoc);
      fixture.detectChanges();

      const html = fixture.nativeElement.innerHTML.trim();

      // Angular renders bloks via StoryblokComponent
      expect(html).toContain("sb-component");
    });

    it("renders nothing for empty body", async () => {
      const emptyBlok: SbRichTextDoc = {
        type: "doc",
        content: [{ type: "blok", attrs: { id: "x", body: [] } }],
      };
      fixture.componentRef.setInput("sbDocument", emptyBlok);
      fixture.detectChanges();

      const html = fixture.nativeElement.innerHTML.trim();

      expect(html).toBe("");
    });

    it("renders nothing for null body", async () => {
      const nullBlok: SbRichTextDoc = {
        type: "doc",
        content: [{ type: "blok", attrs: { id: "x", body: null } }],
      };
      fixture.componentRef.setInput("sbDocument", nullBlok);
      fixture.detectChanges();

      const html = fixture.nativeElement.innerHTML.trim();

      expect(html).toBe("");
    });

    it("renders other content alongside blok", async () => {
      const content: SbRichTextDoc = {
        type: "doc",
        content: [
          { type: "paragraph", content: [text("Before")] },
          { type: "blok", attrs: { id: "x", body: [{ _uid: "1", component: "test" }] } },
          { type: "paragraph", content: [text("After")] },
        ],
      };
      fixture.componentRef.setInput("sbDocument", content);
      fixture.detectChanges();

      const html = fixture.nativeElement.innerHTML.trim();

      // Both paragraphs render, with blok component in between
      expect(html).toContain("<p>Before</p>");
      expect(html).toContain("<p>After</p>");
      expect(html).toContain("sb-component");
    });
  });

  // ============================================================================
  // Tests: XSS Prevention
  // ============================================================================

  describe("xSS prevention", () => {
    it("escapes HTML in text content", async () => {
      const node = text('<script>alert("xss")</script>');
      fixture.componentRef.setInput("sbDocument", node);
      fixture.detectChanges();

      const html = fixture.nativeElement.innerHTML.trim();
      expect(html).toBe('&lt;script&gt;alert("xss")&lt;/script&gt;');
    });

    it("escapes HTML in attributes", async () => {
      const node = text("Link", [linkMark('javascript:alert("xss")')]);
      fixture.componentRef.setInput("sbDocument", node);
      fixture.detectChanges();

      const html = fixture.nativeElement.innerHTML.trim();

      expect(html).toContain('href="javascript:alert(&quot;xss&quot;)"');
    });
  });

  // ============================================================================
  // Tests: Image Optimization
  // ============================================================================

  describe("image optimization", () => {
    // Use type assertion to allow partial image attrs for testing
    const imageNode = {
      type: "image",
      attrs: {
        src: "https://a.storyblok.com/f/12345/800x600/abc123/image.jpg",
        alt: "Test image",
      },
    } as SbRichTextNode;

    it("renders image without optimization when sbOptimizeImage is false", async () => {
      fixture.componentRef.setInput("sbDocument", imageNode);
      fixture.componentRef.setInput("sbOptimizeImage", false);
      fixture.detectChanges();

      const img = fixture.nativeElement.querySelector("img");
      expect(img).toBeTruthy();
      expect(img.getAttribute("src")).toBe(
        "https://a.storyblok.com/f/12345/800x600/abc123/image.jpg",
      );
    });

    it("renders optimized image when sbOptimizeImage is true", async () => {
      fixture.componentRef.setInput("sbDocument", imageNode);
      fixture.componentRef.setInput("sbOptimizeImage", true);
      fixture.detectChanges();

      const img = fixture.nativeElement.querySelector("img");
      expect(img).toBeTruthy();
      // When true, buildStoryblokImage adds /m/ to the URL
      expect(img.getAttribute("src")).toBe(
        "https://a.storyblok.com/f/12345/800x600/abc123/image.jpg/m/",
      );
    });

    it("applies custom optimization options", async () => {
      fixture.componentRef.setInput("sbDocument", imageNode);
      fixture.componentRef.setInput("sbOptimizeImage", {
        width: 400,
        height: 300,
        loading: "lazy",
      });
      fixture.detectChanges();

      const img = fixture.nativeElement.querySelector("img");
      expect(img).toBeTruthy();
      expect(img.getAttribute("src")).toBe(
        "https://a.storyblok.com/f/12345/800x600/abc123/image.jpg/m/400x300/",
      );
      expect(img.getAttribute("width")).toBe("400");
      expect(img.getAttribute("height")).toBe("300");
      expect(img.getAttribute("loading")).toBe("lazy");
    });

    it("handles image without src gracefully", async () => {
      const noSrcImage = {
        type: "image",
        attrs: { alt: "No source" },
      } as SbRichTextNode;
      fixture.componentRef.setInput("sbDocument", noSrcImage);
      fixture.componentRef.setInput("sbOptimizeImage", true);
      fixture.detectChanges();

      const img = fixture.nativeElement.querySelector("img");
      expect(img).toBeFalsy();
    });

    it("renders nested images with optimization", async () => {
      const doc: SbRichTextDoc = {
        type: "doc",
        content: [
          { type: "paragraph", content: [text("Before image")] },
          imageNode,
          { type: "paragraph", content: [text("After image")] },
        ],
      };
      fixture.componentRef.setInput("sbDocument", doc);
      fixture.componentRef.setInput("sbOptimizeImage", { width: 200 });
      fixture.detectChanges();

      const img = fixture.nativeElement.querySelector("img");
      expect(img).toBeTruthy();
      expect(img.getAttribute("src")).toContain("/m/200x0/");
    });
  });
});
