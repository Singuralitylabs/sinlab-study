---
name: verify-app-change
description: アプリ（sinlab-study）の変更が正しく動くことを確かめ、PR に根拠を書くときに使う。変更の種類ごとに実行するコマンド、画面での確かめ方、環境ごとにできること・できないこと、人に回す確認をまとめる。
---

# アプリの変更を確かめる

コードを変えたら、push の前にこの手順で「動くこと」を確かめ、PR の「動作確認内容」に根拠を書く。仕様・テスト方針そのものは `docs/testing.md`、AI レビューの運用は同 6章が正。ここには「何を実行すれば確かめたことになるか」だけを置く。

## 1. 変更の種類 → 実行するもの

まず関係するものだけを回し、直したら失敗したものだけを再実行する。最後に 2 の標準セットを 1 回通す。

| 変えたもの | 実行するもの | 補足 |
| --- | --- | --- |
| `app/services/`・`app/api/`・`app/lib/`・コンポーネント | `bun run test -- <tests/ 以下の対応ファイル>` | テストは `tests/` に `app/` と同じ構造で置かれている（`docs/testing.md` 5章） |
| ライブプレビュー・正規表現（`html-preview` / `preview-console`） | `bun run test:jsc` | Safari 相当の JavaScriptCore で動かす。`bun test` を単独で使わない（Vitest は `bun run test`） |
| コメントだけ | `bun run check:comments` | ロジックが変わっていないことの確認 |
| `supabase/migrations/`・RLS・関数の権限 | pgTAP（`docs/testing.md` 4.3） | Docker が要る。使えない環境では PR の CI `db-privileges.yml` の結果で確かめ、その旨を PR に書く |
| DB スキーマ | `bun run db:types` → 生成物をコミット | 接続情報（`SUPABASE_PROJECT_ID` + `SUPABASE_ACCESS_TOKEN`、または `SUPABASE_DB_URL`）がないと失敗する。その場合は人間タスクに回す |
| 画面の見た目・遷移 | 3 の手順でスクリーンショット | ログインが要る画面は 4 を参照 |

## 2. 標準セット（push の前）

場面によって使うものが違う。

- **Issue テンプレートの完了条件で自動ループしているとき**: テンプレートの「CI通過」に従い、`bun run lint` / `bun run check` / `bunx tsc --noEmit` / `bun run test` / `bun run test:jsc` / `bun run build` を個別に通す。`test:all` は使わない（中の `db:types` が実 DB に接続するため）。DB スキーマを変えたときだけ `bun run db:types` を足す。
- **それ以外（ループの外で push するとき）**: `AGENTS.md` のとおり `bun run test:all` を通す。中身は build → db:types → lint → format → check → test → test:jsc（`package.json`）。`db:types` の接続情報がない環境では途中で止まるので、上の個別コマンドを通し、`db:types` を実行していないことを PR に書く。
- `format` と `check` はファイルを書き換える。実行後に `git status` で、意図しない差分（例: `app/types/lib/database.types.ts`）がないかを見る。
- CI は変更したパスに応じて動く（`.github/workflows/`）。たとえば `supabase/**` だけを変えると `test.yml` は動かず、`db-privileges.yml` が動く。

## 3. 画面で確かめる

1. `bun run dev` をバックグラウンドで起動し、`curl -s -o /dev/null -w "%{http_code}" http://localhost:3000/login` が `200` になるまで待つ。
2. Playwright でページを開いてスクリーンショットを撮る。クラウドでは Chromium が入っていて、`require('playwright')` がそのまま使える。次をファイルに保存して `bun <ファイル>.js` で実行する（`node` では `require` とトップレベル `await` の併用で落ちる）。

   ```js
   const { chromium } = require("playwright");
   const browser = await chromium.launch();
   const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
   await page.goto("http://localhost:3000/demo", { waitUntil: "networkidle" });
   await page.screenshot({ path: "demo.png" });
   await browser.close();
   ```

3. 終わったら dev サーバーを止める。

**ログインなしで見られるページ**: `/login`、`/demo` 以下（お試し公開の Phase 1）、`/rejected`、`/offline`。それ以外の画面は `/login` へリダイレクトされる（`proxy.ts` の `shouldSkipMiddleware()`）。リダイレクト先が正しいかは `curl -s -o /dev/null -w '%{http_code} %{redirect_url}'` で確かめられる。

**注意**

- `bun run dev` は、エージェントから起動すると `AGENTS.md` の末尾に Next.js の `nextjs-agent-rules` ブロックを書き足す。dev サーバーを止めたあと `git checkout AGENTS.md` で戻し、コミットに含めない。
- dev サーバーは、その環境の環境変数が指す Supabase につながる。どのプロジェクトか分からないときは、書き込みを伴う操作（提出・進捗・管理画面の保存）をしない。
- `.env.local` も環境変数もないと、プロキシはフェイルクローズでログインが要る画面をすべて `/login` へ送る。ログイン不要のページはプロキシを通らないので、そのまま開くが、Supabase を読むページ（`/demo` など）はデータの取得に失敗する。

## 4. エージェントでは確かめられないもの

次は PR 本文の【人間タスク】に、確認する画面と手順を書いて人に回す。

- Google ログインが要る画面（ホーム・学習・提出・管理画面・`/manage`・`/admin`）。ロール（admin / maintainer / member / お試し）ごとの見え方
- RLS の実データでの分離（`docs/testing.md` 3.2 の「手動」列）
- Stripe の Checkout・Webhook（テストモード）
- メール送信・Cron（`README.md` の Cron の節）・Web Push
- 本番・開発の DB への `db push`

主要フローの一覧は `docs/testing.md` 3.4。変更が触れるフローを選んで人間タスクに挙げる。

## 5. 環境ごとにできること

| | クラウドのスレッド | 手元の PC | CI |
| --- | --- | --- | --- |
| lint・check・tsc・test・test:jsc・build | ○ | ○ | ○ |
| `db:types` | 環境変数が設定されていれば ○ | `.env.local` があれば ○ | ― |
| pgTAP（`supabase test db`） | × Docker デーモンがない | Docker があれば ○ | ○ `db-privileges.yml` |
| `bun run dev` とスクリーンショット | ○（ログイン不要のページだけ） | ○ | ― |
| ログインが要る画面 | × | ○（人が操作） | ― |

## 6. PR への書き方

「動作確認内容」に次の 3 つを書く。

1. **実行したコマンドと結果**: 例「`bun run test` 228 files / 3537 tests 通過」「`/demo` のスクリーンショット（添付）」
2. **確かめられなかったことと理由**: 例「pgTAP はクラウドに Docker がないため未実行。CI の `db-privileges.yml` で確認」
3. **人間タスク**: 4 から該当するものを、開く画面と見る点まで具体的に
