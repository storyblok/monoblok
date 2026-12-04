/** Narrows an untyped story field to a rich text document. */
export const isRichTextDoc = (value: unknown): value is StoryblokRichTextDoc =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  value.type === "doc" &&
  "content" in value &&
  Array.isArray(value.content);
