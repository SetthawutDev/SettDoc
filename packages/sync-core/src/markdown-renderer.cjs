/*
 * Purpose: Renders supported normalized blocks while keeping unsupported content and escaping explicit.
 * Used by:
 *   - packages/sync-core/src/markdown-converter.cjs
 */
function escapeMarkdown(value) {
  return String(value).replace(/([\\`*_[\]<>])/g, "\\$1");
}

function escapeDestination(value) {
  return value.replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/ /g, "%20");
}

function localDestination(value) {
  return value.split("/").map((segment) =>
    segment === ".."
      ? segment
      : encodeURIComponent(segment).replace(/\(/g, "%28").replace(/\)/g, "%29"))
    .join("/");
}

function renderRichText(items) {
  return items.map((item) => {
    let text = item.code
      ? `\`${item.text.replace(/`/g, "\\`")}\``
      : escapeMarkdown(item.text);
    if (!item.code) {
      if (item.bold) text = `**${text}**`;
      if (item.italic) text = `*${text}*`;
      if (item.strikethrough) text = `~~${text}~~`;
    }
    if (item.href) text = `[${text}](${escapeDestination(item.href)})`;
    return text;
  }).join("");
}

function codeFenceFor(value) {
  const runs = value.match(/`+/g) || [];
  const longest = runs.reduce((maximum, run) => Math.max(maximum, run.length), 0);
  return "`".repeat(Math.max(3, longest + 1));
}

function referenceTarget(references, kind, identity) {
  const targets = references?.[kind];
  return targets && Object.hasOwn(targets, identity) ? targets[identity] : null;
}

function plainRichText(items) {
  return escapeMarkdown(items.map((item) => item.text).join(""));
}

function escapeCodeLabel(value) {
  return String(value).replace(/`/g, "\\`");
}

class MarkdownWriter {
  constructor() {
    this.parts = [];
    this.length = 0;
  }

  append(value) {
    this.parts.push(value);
    this.length += value.length;
  }

  toString() {
    return this.parts.join("");
  }
}

function mainOutput(block, { depth, orderedIndex, references }) {
  const indent = "  ".repeat(depth);
  const text = block.richText ? renderRichText(block.richText) : "";

  switch (block.type) {
    case "paragraph":
      return `${indent}${text || "<!-- Empty paragraph -->"}`;
    case "heading":
      return `${"#".repeat(block.level)} ${text}`;
    case "bulleted_list_item":
      return `${indent}- ${text}`;
    case "numbered_list_item":
      return `${indent}${orderedIndex}. ${text}`;
    case "to_do":
      return `${indent}- [${block.checked ? "x" : " "}] ${text}`;
    case "quote":
      return text.split("\n").map((line) => `${indent}> ${line}`).join("\n");
    case "divider":
      return `${indent}---`;
    case "code": {
      const fence = codeFenceFor(block.code);
      const lines = `${fence}${block.language}\n${block.code}\n${fence}`.split("\n");
      return lines.map((line) => `${indent}${line}`).join("\n");
    }
    case "callout":
      return text.split("\n").map((line, index) =>
        `${indent}> ${index === 0 ? `${block.emoji} ` : ""}${line}`).join("\n");
    case "toggle":
      return `${indent}<details>\n${indent}<summary>${text || "Details"}</summary>`;
    case "equation":
      return `${indent}$$\n${indent}${block.expression}\n${indent}$$`;
    case "bookmark": {
      const caption = renderRichText(block.caption) || block.url;
      return `${indent}[${caption}](${escapeDestination(block.url)})`;
    }
    case "image": {
      const caption = renderRichText(block.caption) || block.assetReference.name || "Image";
      const target = referenceTarget(references, "assetTargets", block.assetReference.referenceId);
      if (!target) {
        const fallback = plainRichText(block.caption)
          || escapeMarkdown(block.assetReference.name || "Image unavailable");
        return `${indent}${fallback}`;
      }
      return `${indent}![${caption}](${localDestination(target)})`;
    }
    case "file": {
      const caption = renderRichText(block.caption) || block.assetReference.name || "File";
      const target = referenceTarget(references, "assetTargets", block.assetReference.referenceId);
      if (!target) {
        const fallback = plainRichText(block.caption)
          || escapeMarkdown(block.assetReference.name || "File unavailable");
        return `${indent}${fallback}`;
      }
      return `${indent}[${caption}](${localDestination(target)})`;
    }
    case "page_reference": {
      const label = escapeMarkdown(block.label);
      const target = referenceTarget(references, "pageTargets", block.targetPageId);
      return target
        ? `${indent}[${label}](${localDestination(target)})`
        : `${indent}${label}`;
    }
    default:
      return `${indent}> Unsupported Notion block \`${escapeCodeLabel(block.type)}\` (ID: \`${escapeCodeLabel(block.id)}\`)`;
  }
}

function renderTableCell(cell) {
  return renderRichText(cell)
    .replace(/\|/g, "\\|")
    .replace(/\r\n|\r|\n/g, "<br>");
}

function tableRowOutput(cells, depth) {
  const indent = "  ".repeat(depth);
  return `${indent}| ${cells.map(renderTableCell).join(" | ")} |`;
}

function tableSeparatorOutput(columnCount, depth) {
  const indent = "  ".repeat(depth);
  return `${indent}| ${Array(columnCount).fill("---").join(" | ")} |`;
}

function appendMappedTableRow(row, writer, mappings, depth) {
  const startOffset = writer.length;
  writer.append(tableRowOutput(row.cells, depth));
  mappings.push({ notionBlockId: row.id, startOffset, endOffset: writer.length });
}

function renderTable(block, writer, mappings, depth) {
  const rows = block.children;
  const columnCount = rows[0].cells.length;
  let firstBodyIndex = 0;

  if (block.hasHeaderRow) {
    appendMappedTableRow(rows[0], writer, mappings, depth);
    firstBodyIndex = 1;
  } else {
    writer.append(tableRowOutput(Array.from({ length: columnCount }, () => []), depth));
  }

  writer.append("\n");
  writer.append(tableSeparatorOutput(columnCount, depth));

  for (let index = firstBodyIndex; index < rows.length; index += 1) {
    writer.append("\n");
    appendMappedTableRow(rows[index], writer, mappings, depth);
  }
}

function renderBlocks(blocks, writer, mappings, options = {}) {
  const depth = options.depth || 0;
  const separator = options.separator || "\n\n";
  const references = options.references;
  let orderedIndex = 0;

  blocks.forEach((block, index) => {
    if (index > 0) writer.append(separator);
    if (block.type === "numbered_list_item") orderedIndex += 1;
    else orderedIndex = 0;

    const mappingIndex = mappings.length;
    const startOffset = writer.length;
    mappings.push({ notionBlockId: block.id, startOffset, endOffset: null });
    if (block.type === "table") {
      renderTable(block, writer, mappings, depth);
      mappings[mappingIndex].endOffset = writer.length;
      return;
    }

    writer.append(mainOutput(block, { depth, orderedIndex, references }));

    if (block.children.length) {
      const listParent = new Set(["bulleted_list_item", "numbered_list_item", "to_do"]).has(block.type);
      writer.append(listParent ? "\n" : "\n\n");
      renderBlocks(block.children, writer, mappings, {
        depth: listParent ? depth + 1 : depth,
        separator: listParent ? "\n" : "\n\n",
        references,
      });
    }
    if (block.type === "toggle") writer.append(`\n${"  ".repeat(depth)}</details>`);
    mappings[mappingIndex].endOffset = writer.length;
  });
}

function renderNormalizedPage(page, options = {}) {
  const writer = new MarkdownWriter();
  const mappings = [];
  writer.append(`# ${escapeMarkdown(page.title)}`);
  if (page.blocks.length) {
    writer.append("\n\n");
    renderBlocks(page.blocks, writer, mappings, { references: options.references });
  }
  writer.append("\n");
  return Object.freeze({
    markdown: writer.toString(),
    blockMappings: Object.freeze(mappings.map((mapping) => Object.freeze({ ...mapping }))),
  });
}

module.exports = { renderNormalizedPage, renderRichText };
