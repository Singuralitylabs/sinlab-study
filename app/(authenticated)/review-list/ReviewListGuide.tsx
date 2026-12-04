"use client";

import { ChevronDown } from "lucide-react";
import Image from "next/image";
import { useEffect, useState } from "react";
import { LOGIN_MASCOT } from "@/app/constants/mascot";
import { REVIEW_LIST_GUIDE_STORAGE_KEY } from "@/app/constants/review-list";

const KINDS = [
  {
    title: "AIレビューの指摘",
    what: "演習のAIレビューで「部分的」「未達成」だった要件。",
    how: "提出すると自動で入ります。再提出で達成すると「再提出で達成済み」の印が付きます。",
    accent: "border-t-amber-500",
  },
  {
    title: "自分のメモ",
    what: "気づいたことや覚えておきたいことを、自分で書き残したメモ。",
    how: "記事・スライド・演習の「復習リストに追加」か、このページの「メモを追加」から入れます。",
    accent: "border-t-primary",
  },
  {
    title: "シンラビに聞いたこと",
    what: "シンラビに相談して、残しておきたい回答。",
    how: "「シンラビに相談」の回答の下の「復習リストに残す」か、「この会話をまとめて残す」で入ります。",
    accent: "border-t-purple-500",
  },
] as const;

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(REVIEW_LIST_GUIDE_STORAGE_KEY) === "closed";
  } catch {
    return false;
  }
}

function writeCollapsed(collapsed: boolean) {
  try {
    if (collapsed) {
      window.localStorage.setItem(REVIEW_LIST_GUIDE_STORAGE_KEY, "closed");
    } else {
      window.localStorage.removeItem(REVIEW_LIST_GUIDE_STORAGE_KEY);
    }
  } catch {
    // Storage blocked (private mode etc.): the guide just opens again next time.
  }
}

/**
 * Open on the first visit; once closed it stays folded. Starts open on the server and reads the
 * stored choice after mount, so server and client render the same markup.
 */
export function ReviewListGuide() {
  const [open, setOpen] = useState(true);

  useEffect(() => {
    if (readCollapsed()) {
      setOpen(false);
    }
  }, []);

  function toggle() {
    const next = !open;
    setOpen(next);
    writeCollapsed(!next);
  }

  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-controls="review-list-guide"
        className="flex w-full items-center gap-3 text-left"
      >
        <Image
          src={LOGIN_MASCOT.src}
          width={LOGIN_MASCOT.width}
          height={LOGIN_MASCOT.height}
          alt=""
          className="h-12 w-auto shrink-0"
        />
        <span className="flex-1 font-semibold">ここには3種類の記録がたまるよ</span>
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          {open ? "閉じる" : "使い方を見る"}
          <ChevronDown className={`size-4 transition-transform ${open ? "rotate-180" : ""}`} />
        </span>
      </button>
      {open && (
        <div id="review-list-guide" className="mt-4 space-y-3">
          <ul className="grid gap-3 sm:grid-cols-3">
            {KINDS.map((kind) => (
              <li
                key={kind.title}
                className={`rounded-md border-t-4 bg-muted p-3 text-sm ${kind.accent}`}
              >
                <p className="font-semibold">{kind.title}</p>
                <p className="mt-1 text-muted-foreground">{kind.what}</p>
                <p className="mt-2 text-xs">{kind.how}</p>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">
            AIレビューの指摘は、見直して分かったら「理解した」を押すと「復習済み」に移り、ホームやメールの件数から外れます。移すのは自分のボタンだけで、再提出の結果で勝手に動くことはありません。同じ指摘がまた出たら「また指摘されました」の印が付くので、必要なら「要復習に戻す」を押してください。
          </p>
        </div>
      )}
    </section>
  );
}
