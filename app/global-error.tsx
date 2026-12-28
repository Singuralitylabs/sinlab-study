"use client";

import "./globals.css";
import { Button } from "@/components/ui/button";

// Replaces the root layout, so it must render <html> and import globals.css itself. Without this
// file Next.js shows its built-in error page, which turns black on dark-mode devices.
export default function GlobalError() {
  return (
    <html lang="ja">
      <body className="antialiased">
        <title>エラーが発生しました | Sinlab Study</title>
        <main className="mx-auto flex min-h-[50vh] max-w-lg flex-col items-center justify-center px-4 text-center">
          <h1 className="text-2xl font-bold">エラーが発生しました</h1>
          <p className="mt-3 text-muted-foreground">
            ページを再読み込みしてください。直らないときは、時間をおいてもう一度お試しください。
          </p>
          <Button className="mt-6" onClick={() => window.location.reload()}>
            再読み込み
          </Button>
        </main>
      </body>
    </html>
  );
}
