import { cjkFriendlyExtension } from "micromark-extension-cjk-friendly";

type ParserData = { micromarkExtensions?: unknown[] };

/**
 * Lets `**用語（説明）**は` render as bold. CommonMark closes emphasis after punctuation only when a
 * space or more punctuation follows, so Japanese text, which has no spaces between words, showed
 * the raw `**` (#672). Registers the parser extension directly: remark-cjk-friendly would also ship
 * Markdown serialization code to the client, which rendering never uses.
 */
export function remarkCjkEmphasis(this: { data(): object }) {
  const data = this.data() as ParserData;
  data.micromarkExtensions = [...(data.micromarkExtensions ?? []), cjkFriendlyExtension()];
}
