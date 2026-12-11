import type { EditableFieldAttributes } from "@storyblok/preview-bridge";

// Mirrors @storyblok/preview-bridge's editableField. Kept local, like
// storyblokEditable, so the bridge module only loads through loadStoryblokBridge().
const fieldAttributeKey = "data-blok-f";

export default function editableField(
  field: string,
): EditableFieldAttributes | Record<string, never> {
  return typeof field === "string" && field ? { [fieldAttributeKey]: field } : {};
}
