# Sinlab Study - Web技術学習支援サービス

「AIと学ぶ実践Web技術講座」の学習フェーズを支援するWebアプリケーション。
受講生向けの学習コンテンツ配信・進捗管理・課題提出・AIレビュー機能と、運営向けの管理機能を提供する。

## 主な機能

- **学習コンテンツ配信** — Theme > Phase > コンテンツの3階層構造で、動画・テキスト・演習・スライドを配信
- **進捗管理** — コンテンツ単位の完了トグルと、ダッシュボードでの進捗率表示
- **課題提出** — コード貼り付けまたはURL共有による演習課題の提出
- **AIレビュー** — 提出コードに対してGemini APIによる自動レビューを実施
- **管理機能** — コンテンツCRUD（テーマ管理含む）、受講生進捗一覧、提出管理、統計ダッシュボード

## 技術スタック

| 項目 | 技術 |
|:--|:--|
| フレームワーク | Next.js 16 (App Router) |
| UI | React 19 / Tailwind CSS 4 / Shadcn/UI |
| 言語 | TypeScript 5 |
| ランタイム | Bun |
| バックエンド / DB / 認証 | Supabase (PostgreSQL + Auth + RLS + Storage) |
| AI | Google Gemini API (@google/genai) |
| コードエディタ | CodeMirror 6 |
| コード品質 | Biome |
| ホスティング | Vercel |

## セットアップ

### 前提条件

- [Bun](https://bun.sh/) がインストール済みであること（バージョンは下記「Bun のインストール手順」を参照）
- Supabase プロジェクトが作成済みであること
- 本番（Vercel）の Node.js は `package.json` の `engines.node` で決まる（Vercel はプロジェクト設定より `engines` を優先し、範囲内の最新メジャーを選ぶ）。上限を付けているのは、新しいメジャーが出たときに無確認で切り替わらないようにするため。上げるときは `engines` と Vercel のプロジェクト設定を揃えて更新する
- Vercel の関数リージョンは Supabase プロジェクトと同じ東京（`hnd1`）にする（`vercel.json` の `regions`）。離れているとリクエストごとの往復遅延が支配的になる（#358, #359）

### Bun のインストール手順

Bun は **`1.3.8`** に固定している（`.bun-version` と `package.json` の `packageManager`。CI も `.bun-version` を参照）。[公式ドキュメント](https://bun.sh/docs/installation) に従って導入し、`bun --version` で確認する。[mise](https://mise.jdx.dev/) なら `mise settings add idiomatic_version_file_enable_tools bun` を一度実行すると `mise install` で自動導入される。

> バージョンを上げるときは `.bun-version` / `package.json` の `packageManager` / この節を**同時に**更新する（ずれると CI とローカルの環境差異が再発する）。

### 環境変数

`.env.local` を作成し、以下の環境変数を設定する（`.env.local.example` 参照）。

```
NEXT_PUBLIC_SUPABASE_URL=<Supabase プロジェクトURL>
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=<Supabase の Publishable Key（sb_publishable_...）。旧 anon キー（eyJ...）は使わない>
SUPABASE_SERVICE_ROLE_KEY=<Supabase の Secret Key（sb_secret_...）。変数名は旧 service_role キーの名残。旧 JWT 形式のキー（eyJ...）は使わない>
SUPABASE_PROJECT_ID=<Supabase プロジェクトID>
GEMINI_API_KEY=<Gemini API Key（会員用・有料ティア。AIレビュー機能）>
CLOUDFLARE_STREAM_CUSTOMER_CODE=<任意。Cloudflare Stream の再生URL customer-<code>.cloudflarestream.com の <code>。講座動画の署名付き再生（Stream の動画IDを video_url に入れた回）に必要>
CLOUDFLARE_STREAM_SIGNING_KEY_ID=<任意。Stream 署名鍵の result.id>
CLOUDFLARE_STREAM_SIGNING_KEY_PEM=<任意。Stream 署名鍵の result.pem（API が返す Base64 の1行をそのまま）。サーバー側のみ・NEXT_PUBLIC_ を付けない。3つのどれかが欠けると Stream 動画は再生できない>
GEMINI_API_KEY_TRIAL=<任意。お試しユーザー用・無料ティア。未設定時は GEMINI_API_KEY にフォールバック>
SLACK_NOTIFICATION_WEBHOOK_URL=<任意。初回ログイン承認依頼・Stripe支払い失敗・フィードバック・AI機能の失敗のSlack通知。未設定時は通知をスキップ>
FEEDBACK_ENABLED=<フィードバック機能の有効化。"true" 以外はフェイルクローズで無効>
AI_CHAT_ENABLED=<シンラビに相談（AIチャット）の有効化。"true" 以外はフェイルクローズで無効。お試しユーザーも GEMINI_API_KEY を使う（GEMINI_API_KEY_TRIAL は使わない）>
RESEND_API_KEY=<任意。受講生向けメール通知（Resend）の API キー。未設定時はメール送信をスキップ>
EMAIL_FROM_ADDRESS=<任意。メールの送信元（返信不可の noreply@...。開発時は onboarding@resend.dev）。未設定時はメール送信をスキップ>
CRON_SECRET=<任意。定期メールの Cron ルートの認証（Vercel Cron が Bearer で送る）。未設定時は Cron ルートが常に 401>
EMAIL_UNSUBSCRIBE_SECRET=<任意。案内メールの配信停止リンクの署名鍵。未設定時は定期メールを送らない。変更すると送信済みのリンクが無効になる>
STRIPE_ENABLED=<Stripe決済機能の有効化フラグ。"true" 以外はフェイルクローズで無効>
STRIPE_SECRET_KEY=<Stripe Secret Key>
STRIPE_WEBHOOK_SECRET=<Stripe Webhook 署名シークレット>
STRIPE_PRICE_ID=<月額サブスクリプションの Price ID>
STRIPE_PRICE_ID_YEARLY=<任意。年額サブスクリプションの Price ID（JPY・1年ごと）。未設定時は年額プランを出さず、Checkout も受け付けない>
CERTIFICATE_ISSUER_NAME=<任意。修了証に印刷する運営団体名。未設定・空なら団体名の行を出さない（印刷済みの修了証は訂正できないため、文言が確定してから設定する）>
NEXT_PUBLIC_APP_URL=<Checkout/Portal のリダイレクト先URL・メール本文のリンク生成・OGP の metadataBase・修了証の LINE/Facebook 共有（未設定なら非表示）に使用>
NEXT_PUBLIC_WEB_PUSH_VAPID_PUBLIC_KEY=<任意。Web Push の公開鍵。未設定時は購読ボタンを出さず送信しない>
WEB_PUSH_VAPID_PRIVATE_KEY=<任意。Web Push の秘密鍵。サーバー側のみ。未設定時はプッシュ全体を無効>
WEB_PUSH_SUBJECT=<任意。VAPID の mailto: 連絡先。未設定時はプッシュ全体を無効>
```

一覧の正本はこの節と `.env.local.example`。本番リリース時の確認は Wiki の [本番環境リリース手順](https://github.com/Singuralitylabs/sinlab-study/wiki/本番環境リリース手順) Step 4 を参照。

### インストール・起動

**既にマイグレーション適用履歴があるプロジェクトに接続する場合は、`db push` の前に `bunx supabase migration list --remote` でローカルとリモートの履歴が一致していることを確認すること**（未整合だと既存オブジェクトの作成でエラーになる。対処は Issue #185 のコメント、本番適用は Wiki の[本番環境リリース手順](https://github.com/Singuralitylabs/sinlab-study/wiki/本番環境リリース手順)を参照）。マイグレーションの配置規約は `AGENTS.md` を参照。

```bash
# 依存関係のインストール
bun install

# データベースマイグレーション（Supabase CLI v3 は対象省略時にローカルDBへ向くため --remote でリンク先へ。既存環境は上記の注意を参照）
bunx supabase db push --remote

# 開発サーバー起動
bun dev
```

`http://localhost:3000` でアクセス可能。

### 主要なスクリプト

| コマンド | 説明 |
|:--|:--|
| `bun dev` | 開発サーバー起動（Turbopack） |
| `bun run build` | プロダクションビルド |
| `bun start` | プロダクションサーバー起動 |
| `bun run lint` | Biome によるリント |
| `bun run format` | Biome によるフォーマット |
| `bun run check` | Biome によるリント + フォーマット |
| `bun run db:types` | Supabase から TypeScript 型定義を生成（`SUPABASE_DB_URL` があればその DB へ、なければ `SUPABASE_PROJECT_ID` + `SUPABASE_ACCESS_TOKEN` でリモート（いずれも `--remote=<…>`）。`.env.local` は未設定の変数だけ補う。CLI は devDependency の `supabase`。`DATABASE_URL` は使わない） |
| `bun run test` | Vitest によるユニットテスト実行 |
| `bun run check:comments [基準ref]` | 変更した TS/JS がコメント・整形のみの差分か（AST同一・`@ts-*`/`biome-ignore` の増減なし）を検証。未追跡ファイルも対象、コード以外の変更ファイルは「未検証」として一覧表示。差異・パース失敗があれば該当ファイルを列挙して非ゼロ終了（既定の基準は `origin/main`） |
| `bun scripts/grading-dry-run.ts --confirm-dev [--content-id N] [--limit 5] [--repeat 1] [--model <モデルID>]` | 採点基準付きの演習の既存コード提出を現行ロジックで再採点し、点数分布・合格率・平均トークンを表示する（**DB へは書き込まない**。Gemini を呼び課金される。`SUPABASE_SERVICE_ROLE_KEY` と `GEMINI_API_KEY` が必要で、**本番には向けない**。合格点 `CERTIFICATE_PASS_SCORE` を決める材料にする。未指定は本番と同じフォールバックになるため、モデル比較では `--model` で 1 つに固定する） |
| `bun scripts/gemini-model-check.ts [--json] [--available a,b]` | Gemini `models.list` と `app/constants/gemini.ts` の登録モデルを比較する（#369。Actions 用。キーは `GEMINI_MODEL_CHECK_API_KEY`。dry-run はしない） |
| `bun scripts/ga-weekly-report.ts [--dry-run] [--end YYYY-MM-DD] [--fixture <json>]` | LP の GA4 データを週次で集計し、Gemini の所見付きで Slack に送る（#645。Actions 用。`--dry-run` は送らずに標準出力へ） |
| `bun run test:all` | build/db:types/lint/format/check/test を一括実行 |

### Claude Code から Supabase MCP を使う

Claude Code で Supabase MCP サーバーを使う場合、**必ず read-only モードで登録する**。`execute_sql` はこのモードだと読み取り専用の Postgres ユーザーで実行され、書き込みが DB 側で拒否される。

- リモート（推奨）: `https://mcp.supabase.com/mcp?project_ref=<SUPABASE_PROJECT_ID>&read_only=true`
- ローカル（npm）: `npx -y @supabase/mcp-server-supabase@latest --project-ref=<SUPABASE_PROJECT_ID> --read-only`

詳細は [Supabase MCP Server](https://supabase.com/docs/guides/ai-tools/mcp) を参照。サーバーの登録名は任意（`.claude/settings.json` のフックはどの名前でも `execute_sql` に反応する）。

`.claude/settings.json` の PreToolUse フック（`.claude/hooks/allow-readonly-sql.mjs`）は、読み取り専用（SELECT 等）と判定できた `execute_sql` の許可確認をスキップする**利便性のための仕組み**で、書き込み防止の実体ではない（副作用のある関数を呼ぶ SELECT は通る）。read-only モードを省略せず、`execute_sql` を `permissions.allow` に登録しないこと（`CLAUDE.md`「自動実行の許可」参照）。

## 定期メール（Vercel Cron）の運用

`vercel.json` の `crons` で、毎日 UTC 23 時台（JST 8 時台）に `GET /api/cron/email-digest` を呼び、週次進捗・未学習リマインド・お試しユーザー向け案内を送る（仕様は `docs/specification.md` 10.7〜10.9節）。同じ時間帯に `GET /api/cron/ai-failure-summary` を呼び、前日の AI機能の失敗件数を Slack に送る（9.5.3節。手動実行も同じく `CRON_SECRET` 付きの `curl`）。Cron は Production デプロイでのみ動き、Preview・ローカルでは動かないため、動作確認は `curl -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/cron/email-digest` で手動実行する。環境変数（`RESEND_API_KEY` / `EMAIL_FROM_ADDRESS` / `CRON_SECRET` / `EMAIL_UNSUBSCRIBE_SECRET`）を設定しても、受講生向けメールは `/admin/emails` の全体の送信スイッチ（`email_settings.sending_enabled`。既定は無効）を有効にするまで一通も送られない。本番で有効にするのは、利用規約の改定（案内メールの送信に関する条項）後（手順は `docs/specification.md` 10.9節）。

## Vercel Web Analytics

本番のページビューとカスタムイベントは、Vercel のプロジェクト設定で Analytics を ON にすると記録される（環境変数の追加は無い。Preview と開発環境では `@vercel/analytics` が既定で送信しない）。

## Dependabot PR のマージ運用

[Dependabot](./.github/dependabot.yml) が週次（Bun）・月次（GitHub Actions）で更新 PR を作成する。マイナー・パッチはグループ集約、メジャーは個別 PR。担当は [@yamashin01](https://github.com/yamashin01)（週次確認）。

- マイナー・パッチのグループ PR は、CI（Biome / 型チェック / ユニットテスト / ビルド）が通れば そのままマージしてよい。
- メジャー更新は Breaking Changes（特に `next` はリリースノート）を確認してからマージする。

## Gemini モデル自動検知（GitHub Actions）

`.github/workflows/gemini-model-check.yml` が週1回（および手動 `workflow_dispatch`）で Gemini API の `models.list` を取得し、`app/constants/gemini.ts` の登録モデル（主: `GEMINI_MODEL_NAME` / 代替: `GEMINI_ALTERNATE_MODEL_NAME`）と比較する。

| 検知内容 | 動作 |
|:--|:--|
| 同系統（安定版 Flash）でより新しいモデル | `env/gemini-model-<id>` ブランチで定数更新 PR を作成（同一モデルへの open / closed PR があれば作らない） |
| 登録モデルが一覧に無い | 緊急度高の Issue を作成（`priority-high` + `enhancement`。同一タイトルの open Issue があれば作らない） |
| 変化なし | 何もしない |

- **リポジトリ Secret**: `GEMINI_MODEL_CHECK_API_KEY` — `models.list` 読み取り専用に発行した Gemini キー。本番の `GEMINI_API_KEY` / `GEMINI_API_KEY_TRIAL` とは分ける。ログに出さない。
- **権限**: ワークフローの `permissions` は `contents: write` / `pull-requests: write` / `issues: write` のみ。
- **【人間タスク】dry-run は CI で実行しない。** 自動 PR 本文の【人間タスク】に従い、料金確認と `scripts/grading-dry-run.ts` での旧/新比較を人が開発環境で実施してからマージする（開発 DB 読み取りと Gemini 課金が発生するため）。
- **`-latest` エイリアスは使わない**（仕様は `docs/specification.md` 6.1.2）。
- `GITHUB_TOKEN` で作った PR は `pull_request` トリガの CI が動かないことがある。マージ前に Actions から Biome / Typecheck / Test / Build を `workflow_dispatch` で再実行する。

手動確認の例（キーはログに出さない）:

```bash
# 比較ロジックのみ（API 不要）
bun scripts/gemini-model-check.ts --available gemini-3.8-flash,gemini-4.0-flash --json

# 実 API（ローカル。Secret と同名の環境変数）
GEMINI_MODEL_CHECK_API_KEY=... bun scripts/gemini-model-check.ts --json
```

## LP の週次 GA レポート（GitHub Actions）

`.github/workflows/ga-weekly-report.yml` が毎週日曜 8:00（JST）に、LP（`https://sinlab.future-tech-association.org/sinlab-study/`。GitLab で管理）の GA4 データを前日の土曜までの 1 週間（日〜土）とその前の週で比べ（日曜 9:00 のミーティングの前に届けるため。GA4 は 1 日分の確定に 24〜48 時間かかるので、直近 1〜2 日は少なめに出ることがある）、Gemini の短い所見を付けて Slack に送る（#645）。LP のリポジトリには触らず、GA4 Data API から読むだけ。測定 ID は WordPress 本体と共通のため、`pagePath` が `/sinlab-study` で始まるページに絞って集計する。

| 種類 | 名前 | 内容 |
|:--|:--|:--|
| Secret | `GA4_PROPERTY_ID` | GA4 のプロパティ ID（数字。測定 ID `G-...` ではない） |
| Secret | `GA_SERVICE_ACCOUNT_KEY` | GA4 を読むサービスアカウントの JSON 鍵（中身をそのまま貼る） |
| Secret | `GA_REPORT_SLACK_WEBHOOK_URL` | 送り先チャンネルの Incoming Webhook URL（アプリの `SLACK_NOTIFICATION_WEBHOOK_URL` とは別に持つ。同じチャンネルなら同じ URL でよい） |
| Secret | `GA_REPORT_GEMINI_API_KEY` | 任意。所見用の Gemini キー（アプリの本番キーとは分ける）。未設定・失敗時は所見なしで送る |
| Variable | `GA_LP_PATH_PREFIX` | 任意。集計するパスの先頭（既定 `/sinlab-study`） |

初回の設定:

1. Google Cloud のプロジェクトで **Google Analytics Data API** を有効にし、サービスアカウントを作って JSON 鍵を発行する（Actions では JSON 鍵が前提。スクリプトは環境変数 `GA_ACCESS_TOKEN` があればそちらを使うが、これは手元で実行するとき用。Actions で Workload Identity 連携を使うなら、ワークフローに認証ステップと `permissions: id-token: write` を足す必要がある）。
2. GA4 の「管理 → プロパティのアクセス管理」で、サービスアカウントのメールアドレスを **閲覧者** として追加する。プロパティ ID は「管理 → プロパティの詳細」にある。
3. Slack で Incoming Webhook を作り、上の Secret を GitHub の「Settings → Secrets and variables → Actions」に登録する。
4. Actions の「GA Weekly Report」を `workflow_dispatch` で実行し、Slack に届くことを確かめる。

このリポジトリは公開なので、集計値は Actions のログ・ジョブサマリーに出さず Slack にだけ送る（`--dry-run` は手元専用）。

失敗したときは Slack に「作れなかった」とだけ送り、原因は Actions のログに出る（鍵・トークン・Webhook URL はログに出さない）。

手元での確認:

```bash
# API を呼ばずに整形だけ確認（Slack にも送らない）
bun scripts/ga-weekly-report.ts --fixture tests/scripts/fixtures/ga-weekly-report.json --dry-run

# 実データ（Secret と同名の環境変数）。--end で過去の週（土曜日）を指定できる
GA4_PROPERTY_ID=... GA_SERVICE_ACCOUNT_KEY="$(cat key.json)" bun scripts/ga-weekly-report.ts --dry-run
```

## プロジェクト構成

```
app/
├── (authenticated)/     # 認証必須のページ群
│   ├── admin/           #   管理者専用画面（/admin/users・/admin/emails・/admin/emails/templates・/admin/ai-review のみ。他は /manage にリダイレクト）
│   ├── manage/          #   コンテンツ管理画面（admin + maintainer 共通）
│   ├── instructor/      #   講師向け画面（/manage にリダイレクト）
│   ├── learn/           #   学習コンテンツ画面（Theme > Phase > Content の3階層）
│   ├── playground/      #   コードを試す（講座の外でコードを書いて動かす。ひな形のリンク /playground/t/[slug]）
│   ├── settings/        #   設定画面（案内メールの配信停止・再開）
│   ├── submissions/     #   提出履歴画面
│   ├── components/      #   認証済みレイアウト用コンポーネント
│   └── page.tsx         #   ダッシュボード
├── api/                 # API Routes
│   ├── admin/users/     #   ユーザー承認・却下・ロール変更・配信停止の管理
│   ├── admin/email-settings/ #   メール通知の設定（admin のみ）
│   ├── admin/email-templates/ #   メール文面・サービス名の編集、プレビュー、テスト送信（admin のみ）
│   ├── admin/email-logs/ #   メール送信履歴（admin のみ）
│   ├── ai-review/       #   AIレビュー（Gemini API）
│   ├── manage/          #   コンテンツ管理（phases/contents/themes/playground-templates）
│   ├── onboarding/      #   初回利用ガイドの完了記録
│   ├── progress/        #   進捗更新
│   ├── settings/email/  #   案内メールの配信停止・再開（本人用）
│   ├── submissions/     #   課題提出
│   └── upload-pdf/      #   PDFスライドアップロード（Supabase Storage）
├── components/          # 共通UIコンポーネント
├── constants/           # 定数定義
├── providers/           # React Context Providers
├── services/            # サービスレイヤー
│   ├── api/             #   Supabase クエリ・Gemini APIクライアント
│   └── auth/            #   認証・権限チェック
└── types/               # TypeScript 型定義
supabase/
├── migrations/          # DBマイグレーションSQL
└── tests/database/      # pgTAP（関数の EXECUTE 権限。docs/testing.md 4.3）
proxy.ts                 # 認証プロキシ（Next.js 16 の Middleware 後継）
docs/                    # 設計ドキュメント
```

## ドキュメント

| ドキュメント | 内容 |
|:--|:--|
| [要件定義書](./docs/requirements.md) | プロジェクト概要、機能要件、非機能要件、画面一覧 |
| [データベース設計書](./docs/database.md) | DB・RLS の設計意図・不変条件（定義の正は `supabase/migrations/` と `app/types/lib/database.types.ts`） |
| [機能設計書](./docs/specification.md) | アーキテクチャ、認証・認可、API 仕様、画面設計、コンポーネント設計 |
| [テスト設計書](./docs/testing.md) | テスト方針、テスト対象と観点、CI / ツール構成、テスト規約 |
