/*
 * Purpose: Presents project details behavior and translates user interaction through the renderer's typed service boundary.
 * Used by:
 *   - apps/desktop/renderer/src/features/project-details/ProjectDetails.tsx
 */
import { interactionKey } from "../../services";
import { useState } from "react";
import { Button } from "../../components";
import type { ProjectTreeNode } from "./project-details.types";

function expandedFolders(nodes: readonly ProjectTreeNode[]) {
  const expanded = new Set<string>();

  const visit = (node: ProjectTreeNode) => {
    if (node.kind === "folder") {
      expanded.add(node.key);
      node.children?.forEach(visit);
    }
  };

  nodes.forEach(visit);
  return expanded;
}

function TreeNode({
  pending,
  expanded,
  node,
  onReveal,
  onToggle,
}: {
  pending: ReadonlySet<string>;
  expanded: ReadonlySet<string>;
  node: ProjectTreeNode;
  onReveal: (nodeKey: string) => void;
  onToggle: (nodeKey: string) => void;
}) {
  if (node.kind === "folder") {
    const isExpanded = expanded.has(node.key);

    return (
      <li aria-expanded={isExpanded} className="dn-project-tree__item" role="treeitem">
        <div className="dn-project-tree__row">
          <button
            aria-label={`${isExpanded ? "Collapse" : "Expand"} ${node.name}`}
            className="dn-project-tree__disclosure"
            type="button"
            onClick={() => onToggle(node.key)}
          >
            <span aria-hidden="true">{isExpanded ? "▾" : "▸"}</span>
          </button>
          <span aria-hidden="true" className="dn-project-tree__kind">
            ◫
          </span>
          <span>{node.name}</span>
        </div>
        {isExpanded && node.children?.length ? (
          <ul className="dn-project-tree__group" role="group">
            {node.children.map((child) => (
              <TreeNode
                key={child.key}
                pending={pending}
                expanded={expanded}
                node={child}
                onReveal={onReveal}
                onToggle={onToggle}
              />
            ))}
          </ul>
        ) : null}
      </li>
    );
  }

  return (
    <li className="dn-project-tree__item" role="treeitem">
      <div className="dn-project-tree__row">
        <span aria-hidden="true" className="dn-project-tree__spacer" />
        <span aria-hidden="true" className="dn-project-tree__kind">
          ◇
        </span>
        <span className="dn-project-tree__name">{node.name}</span>
        <Button disabled={pending.has(interactionKey({ type: "revealFile", nodeKey: node.key }))} size="compact" variant="utility" onClick={() => onReveal(node.key)}>
          Reveal in Finder
        </Button>
      </div>
    </li>
  );
}

export function ProjectTree({
  pending = new Set(),
  nodes,
  onReveal,
}: {
  pending?: ReadonlySet<string>;
  nodes: readonly ProjectTreeNode[];
  onReveal: (nodeKey: string) => void;
}) {
  const [expanded, setExpanded] = useState(() => expandedFolders(nodes));

  if (nodes.length === 0) {
    return (
      <div className="dn-project-tree__empty">
        <strong>Local files will appear after the first sync.</strong>
        <span>Use Sync when the connection and storage are available.</span>
      </div>
    );
  }

  const toggle = (nodeKey: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(nodeKey)) {
        next.delete(nodeKey);
      } else {
        next.add(nodeKey);
      }
      return next;
    });
  };

  return (
    <ul aria-label="Local mirror files" className="dn-project-tree" role="tree">
      {nodes.map((node) => (
        <TreeNode
          key={node.key}
          pending={pending}
          expanded={expanded}
          node={node}
          onReveal={onReveal}
          onToggle={toggle}
        />
      ))}
    </ul>
  );
}
