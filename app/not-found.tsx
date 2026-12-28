import Link from "next/link";
import { Button } from "@/components/ui/button";

// Next.js's built-in 404 turns black on dark-mode devices with unlayered CSS that globals.css
// cannot override, so the site needs its own page to stay light.
export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-[50vh] max-w-lg flex-col items-center justify-center px-4 text-center">
      <h1 className="text-2xl font-bold">ページが見つかりません</h1>
      <p className="mt-3 text-muted-foreground">
        URLが間違っているか、ページが非公開または削除された可能性があります。
      </p>
      <Button asChild className="mt-6">
        <Link href="/">ホームへ戻る</Link>
      </Button>
    </main>
  );
}
