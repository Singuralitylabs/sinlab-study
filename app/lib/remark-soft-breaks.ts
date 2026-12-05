import type { Break, Parent, Root, Text } from "mdast";
import { SKIP, visit } from "unist-util-visit";

/**
 * Turns every newline inside text into a line break. Learner memos were plain text whose line
 * breaks showed as typed; standard Markdown would join those lines once memos render as Markdown
 * (#634). Code and inline code are other node types, so their newlines stay as they are.
 */
export function remarkSoftBreaks() {
  return (tree: Root) => {
    visit(tree, "text", (node: Text, index, parent: Parent | undefined) => {
      if (!parent || index === undefined || !node.value.includes("\n")) return;
      const parts = node.value.split("\n");
      const replacement: (Text | Break)[] = [];
      parts.forEach((part, partIndex) => {
        if (partIndex > 0) replacement.push({ type: "break" });
        if (part !== "") replacement.push({ type: "text", value: part });
      });
      parent.children.splice(index, 1, ...(replacement as Parent["children"]));
      return [SKIP, index + replacement.length];
    });
  };
}
