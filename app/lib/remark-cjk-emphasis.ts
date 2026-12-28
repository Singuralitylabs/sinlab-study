import { cjkFriendlyExtension } from "micromark-extension-cjk-friendly";
import type { Construct, Extension, State, Token, Tokenizer } from "micromark-util-types";

const ASTERISK = 42;

const cjkAttention = cjkFriendlyExtension().text?.[ASTERISK] as Construct;

const doubleAsterisk: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    return (code) => {
      let size = 0;
      effects.enter("data");
      const count: State = (next) => {
        if (next === ASTERISK) {
          size += 1;
          effects.consume(next);
          return count;
        }
        effects.exit("data");
        return size === 2 ? ok(next) : nok(next);
      };
      return count(code);
    };
  },
};

const tokenizeStrong: Tokenizer = function (effects, ok, nok) {
  return effects.check(doubleAsterisk, cjkAttention.tokenize.call(this, effects, ok, nok), nok);
};

const strong: Construct = {
  name: "cjkStrong",
  tokenize: tokenizeStrong,
  resolveAll(events, context) {
    // The CJK resolver reads each run's original size, which the standard tokenizer never records.
    for (const [, token] of events as [string, Token & { _size?: number }, unknown][]) {
      if (token.type === "attentionSequence") {
        token._size ??= token.end.offset - token.start.offset;
      }
    }
    return cjkAttention.resolveAll?.(events, context) ?? events;
  },
};

/**
 * Lets `**用語（説明）**は` render as bold. CommonMark closes emphasis after punctuation only when a
 * space or more punctuation follows, so Japanese text, which has no spaces between words, showed
 * the raw `**` (#672). Only runs of exactly two get the relaxed rule: on `*` or `***` it
 * would turn note marks such as `（*1）…（*2）` into italics. Registers the parser extension directly: remark-cjk-friendly
 * would also ship Markdown serialization code to the client, which rendering never uses.
 */
export function remarkCjkEmphasis(this: { data(): object }) {
  const data = this.data() as { micromarkExtensions?: Extension[] };
  data.micromarkExtensions = [
    ...(data.micromarkExtensions ?? []),
    { text: { [ASTERISK]: strong }, insideSpan: { null: [strong] } },
  ];
}
