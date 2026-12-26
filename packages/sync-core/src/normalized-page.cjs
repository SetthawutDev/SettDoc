/*
 * Purpose: Defines the normalized page/block representation used before conversion or persistent mutation.
 * Used by:
 *   - packages/sync-core/src/asset-planner.cjs
 *   - packages/sync-core/src/markdown-converter.cjs
 *   - packages/sync-core/src/notion-reader.cjs
 *   - tests/engine/conflict-resolution.test.cjs
 *   - tests/engine/project-cleanup.test.cjs
 *   - tests/engine/sync-progress.test.cjs
 *   - tests/helpers/sync-reconciliation-engine-fixture.cjs
 *   - tests/integration/desktop-conflicts.test.cjs
 *   - tests/integration/desktop-project-removal.test.cjs
 *   - tests/integration/restart-recovery.test.cjs
 */
const RICH_TEXT_BLOCKS = new Set([
  "paragraph",
  "bulleted_list_item",
  "numbered_list_item",
  "quote",
  "toggle",
]);

const BLOCK_FIELDS = {
  paragraph: ["richText"],
  heading: ["level", "richText"],
  bulleted_list_item: ["richText"],
  numbered_list_item: ["richText"],
  to_do: ["checked", "richText"],
  quote: ["richText"],
  divider: [],
  code: ["code", "language"],
  callout: ["emoji", "richText"],
  toggle: ["richText"],
  equation: ["expression"],
  bookmark: ["url", "caption"],
  image: ["assetReference", "caption"],
  file: ["assetReference", "caption"],
  page_reference: ["targetPageId", "label"],
  table: ["hasHeaderRow"],
  table_row: ["cells"],
};

function requireObject(value, name) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${name} must be an object.`);
  }
  return value;
}

function requireNonEmptyString(value, name) {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${name} must be a non-empty string.`);
  }
  return value;
}

function requireStableIdentity(value, name) {
  requireNonEmptyString(value, name);
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    throw new TypeError(`${name} must not contain control characters.`);
  }
  return value;
}

function requireSingleLineString(value, name) {
  requireNonEmptyString(value, name);
  if (/[\r\n]/.test(value)) throw new TypeError(`${name} must be a single line.`);
  return value;
}

function requireExactKeys(value, allowed, name) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new TypeError(`${name} contains unsupported fields.`);
  }
}

function normalizeUrl(value, name) {
  requireNonEmptyString(value, name);
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new TypeError(`${name} must be an absolute HTTP or HTTPS URL.`);
  }
  if (!new Set(["http:", "https:"]).has(parsed.protocol)) {
    throw new TypeError(`${name} must be an absolute HTTP or HTTPS URL.`);
  }
  return parsed.href;
}

function normalizeRichText(value, name = "richText") {
  if (!Array.isArray(value)) throw new TypeError(`${name} must be an array.`);
  return Object.freeze(value.map((input, index) => {
    const item = requireObject(input, `${name}[${index}]`);
    requireExactKeys(
      item,
      new Set(["text", "bold", "italic", "strikethrough", "code", "href"]),
      `${name}[${index}]`,
    );
    if (typeof item.text !== "string") throw new TypeError(`${name}[${index}].text must be a string.`);
    for (const field of ["bold", "italic", "strikethrough", "code"]) {
      if (item[field] !== undefined && typeof item[field] !== "boolean") {
        throw new TypeError(`${name}[${index}].${field} must be a boolean.`);
      }
    }
    const normalized = {
      text: item.text,
      ...(item.bold ? { bold: true } : {}),
      ...(item.italic ? { italic: true } : {}),
      ...(item.strikethrough ? { strikethrough: true } : {}),
      ...(item.code ? { code: true } : {}),
      ...(item.href !== undefined ? { href: normalizeUrl(item.href, `${name}[${index}].href`) } : {}),
    };
    return Object.freeze(normalized);
  }));
}

function normalizeAssetReference(input, name) {
  const value = requireObject(input, name);
  requireExactKeys(value, new Set(["referenceId", "name"]), name);
  const referenceId = requireStableIdentity(value.referenceId, `${name}.referenceId`);
  if (value.name !== undefined && (typeof value.name !== "string" || value.name.length === 0)) {
    throw new TypeError(`${name}.name must be a non-empty string when provided.`);
  }
  if (value.name !== undefined && /[\r\n]/.test(value.name)) {
    throw new TypeError(`${name}.name must be a single line.`);
  }
  return Object.freeze({
    referenceId,
    ...(value.name !== undefined ? { name: value.name } : {}),
  });
}

function normalizeBlock(input, location = "block", parentType = null) {
  const block = requireObject(input, location);
  const id = requireStableIdentity(block.id, `${location}.id`);
  const type = requireStableIdentity(block.type, `${location}.type`);
  const typeFields = BLOCK_FIELDS[type] || [];
  requireExactKeys(block, new Set(["id", "type", "children", ...typeFields]), location);

  const children = block.children === undefined
    ? Object.freeze([])
    : (() => {
      if (!Array.isArray(block.children)) throw new TypeError(`${location}.children must be an array.`);
      return Object.freeze(block.children.map((child, index) =>
        normalizeBlock(child, `${location}.children[${index}]`, type)));
    })();

  const normalized = { id, type, children };
  if (RICH_TEXT_BLOCKS.has(type)) normalized.richText = normalizeRichText(block.richText, `${location}.richText`);

  switch (type) {
    case "heading":
      if (![1, 2, 3].includes(block.level)) throw new TypeError(`${location}.level must be 1, 2, or 3.`);
      normalized.level = block.level;
      normalized.richText = normalizeRichText(block.richText, `${location}.richText`);
      break;
    case "to_do":
      if (typeof block.checked !== "boolean") throw new TypeError(`${location}.checked must be a boolean.`);
      normalized.checked = block.checked;
      normalized.richText = normalizeRichText(block.richText, `${location}.richText`);
      break;
    case "code":
      if (typeof block.code !== "string") throw new TypeError(`${location}.code must be a string.`);
      if (block.language !== undefined
        && (typeof block.language !== "string" || /[\r\n`]/.test(block.language))) {
        throw new TypeError(`${location}.language is invalid.`);
      }
      normalized.code = block.code;
      normalized.language = block.language || "";
      break;
    case "callout":
      if (block.emoji !== undefined && (typeof block.emoji !== "string" || block.emoji.length === 0)) {
        throw new TypeError(`${location}.emoji must be a non-empty string when provided.`);
      }
      if (block.emoji !== undefined && /[\r\n]/.test(block.emoji)) {
        throw new TypeError(`${location}.emoji must be a single line.`);
      }
      normalized.emoji = block.emoji || "💡";
      normalized.richText = normalizeRichText(block.richText, `${location}.richText`);
      break;
    case "equation":
      normalized.expression = requireNonEmptyString(block.expression, `${location}.expression`);
      break;
    case "bookmark":
      normalized.url = normalizeUrl(block.url, `${location}.url`);
      normalized.caption = block.caption === undefined
        ? Object.freeze([])
        : normalizeRichText(block.caption, `${location}.caption`);
      break;
    case "image":
    case "file":
      normalized.assetReference = normalizeAssetReference(block.assetReference, `${location}.assetReference`);
      normalized.caption = block.caption === undefined
        ? Object.freeze([])
        : normalizeRichText(block.caption, `${location}.caption`);
      break;
    case "page_reference":
      normalized.targetPageId = requireStableIdentity(block.targetPageId, `${location}.targetPageId`);
      normalized.label = requireSingleLineString(block.label, `${location}.label`);
      break;
    case "table": {
      if (block.hasHeaderRow !== undefined && typeof block.hasHeaderRow !== "boolean") {
        throw new TypeError(`${location}.hasHeaderRow must be a boolean when provided.`);
      }
      if (children.length === 0) throw new TypeError(`${location} must contain at least one table_row.`);
      if (children.some((child) => child.type !== "table_row")) {
        throw new TypeError(`${location}.children must contain only table_row blocks.`);
      }
      const columnCount = children[0].cells.length;
      if (columnCount === 0) throw new TypeError(`${location} rows must contain at least one cell.`);
      if (children.some((row) => row.cells.length !== columnCount)) {
        throw new TypeError(`${location} rows must have consistent column counts.`);
      }
      normalized.hasHeaderRow = block.hasHeaderRow || false;
      break;
    }
    case "table_row":
      if (parentType !== "table") {
        throw new TypeError(`${location} must be a child of a table block.`);
      }
      if (children.length !== 0) throw new TypeError(`${location} must not have child blocks.`);
      if (!Array.isArray(block.cells)) throw new TypeError(`${location}.cells must be an array.`);
      normalized.cells = Object.freeze(block.cells.map((cell, index) =>
        normalizeRichText(cell, `${location}.cells[${index}]`)));
      break;
    default:
      break;
  }

  return Object.freeze(normalized);
}

function createNormalizedPage(input) {
  const page = requireObject(input, "page");
  requireExactKeys(page, new Set(["pageId", "title", "blocks"]), "page");
  const pageId = requireStableIdentity(page.pageId, "page.pageId");
  const title = requireSingleLineString(page.title, "page.title");
  if (!Array.isArray(page.blocks)) throw new TypeError("page.blocks must be an array.");

  return Object.freeze({
    pageId,
    title,
    blocks: Object.freeze(page.blocks.map((block, index) => normalizeBlock(block, `page.blocks[${index}]`))),
  });
}

module.exports = { createNormalizedPage };
