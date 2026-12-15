"use client";

import { CircleHelp } from "lucide-react";
import Image from "next/image";
import { useState } from "react";
import { LOGIN_MASCOT } from "@/app/constants/mascot";
import { RecordTag } from "./ReviewListEntries";

const KINDS = [
  {
    kind: "ai",
    what: "演習のAIレビューで「部分的」「未達成」だった要件。",
    how: "提出すると自動で入ります。分かったら「理解した」を押すと、件数から外れて隠れます。",
  },
  {
    kind: "memo",
    what: "気づいたことや覚えておきたいことを、自分で書き残したメモ。",
    how: "記事・スライド・演習の「復習リストに追加」か、このページの「メモを追加」から入れます。",
  },
  {
    kind: "chat",
    what: "シンラビに相談して、残しておきたい回答。",
    how: "「シンラビに相談」の回答の下の「復習リストに残す」か、「この会話をまとめて残す」で入ります。",
  },
] as const;

/**
 * A small link, opened on demand: a guide card open by default sat above every record and made
 * the page look busier than it is (#632). Empty states still say how records get here.
 */
export function ReviewListGuide() {
  const [open, setOpen] = useState(false);

  return (
    <div className="space-y-3">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls="review-list-guide"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <CircleHelp className="size-4" />
        {open ? "使い方を閉じる" : "使い方"}
      </button>
      {open && (
        <section
          id="review-list-guide"
          className="space-y-3 rounded-lg border border-border bg-card p-4"
        >
          <div className="flex items-center gap-3">
            <Image
              src={LOGIN_MASCOT.src}
              width={LOGIN_MASCOT.width}
              height={LOGIN_MASCOT.height}
              alt=""
              className="h-10 w-auto shrink-0"
            />
            <p className="font-semibold">ここには3種類の記録が、コンテンツごとにまとめてたまるよ</p>
          </div>
          <ul className="space-y-2">
            {KINDS.map((entry) => (
              <li key={entry.kind} className="text-sm">
                <RecordTag kind={entry.kind} />
                <span className="ml-2">{entry.what}</span>
                <p className="mt-0.5 text-xs text-muted-foreground">{entry.how}</p>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">
            AIの指摘は、自分のボタンでだけ動きます。再提出の結果で勝手に消えることはありません。同じ指摘がまた出たら「また指摘されました」の印が付きます。理解した指摘は「理解した指摘も表示」で見直せて、「要復習に戻す」で戻せます。
          </p>
        </section>
      )}
    </div>
  );
}
