# データベース設計書

本書は、Web技術学習支援サービスのデータベース設計について記載する。

> 本書は現在の仕様のみを記載する。変更履歴は git / PR 履歴で管理し、改訂履歴節は設けない（#185）。調査ログ・一時的な運用手順は本書に残さない。
>
> **カラム・型・DEFAULT・CHECK/FK 制約・インデックス・RLS ポリシーの定義そのものは `supabase/migrations/` と `app/types/lib/database.types.ts` が正**であり、本書には転記しない。本書は、そこから読み取れない意図・不変条件・設計判断だけを記載する。

---

## 1. 概要

### 1.1 データベース基盤
- **DBMS**: PostgreSQL（Supabase マネージドサービス）
- **認証**: Supabase Auth（`auth.uid()` による認証ユーザー識別）
- **アクセス制御**: Row Level Security（RLS）
- **日時**: すべて TIMESTAMPTZ

### 1.2 設計方針
論理削除・公開制御・カスケード削除・進捗 upsert の方針は「8. 設計上の補足事項」を参照。

---

## 2. ER図

```mermaid
erDiagram
    learning_themes ||--o{ learning_phases : "1:N"
    learning_phases ||--o{ learning_contents : "1:N"
    learning_contents ||--o{ user_progress : "1:N"
    learning_contents ||--o{ submissions : "1:N"
    users ||--o{ user_progress : "1:N"
    users ||--o{ submissions : "1:N"
    submissions ||--o| ai_reviews : "1:1"
    users ||--o| stripe_subscriptions : "1:1"
    users ||--o{ email_logs : "1:N"
    users ||--o{ email_kind_settings : "updated_by"
    users ||--o{ email_settings : "updated_by"
    users ||--o{ ai_review_settings : "updated_by"
    users ||--o{ email_templates : "updated_by"
    users ||--o{ email_test_sends : "user_id"
    users ||--o{ certificates : "1:N"
    learning_themes ||--o{ certificates : "1:N"
    users ||--o{ review_notes : "1:N"
    learning_contents ||--o{ review_notes : "1:N"
    users ||--o{ learner_notes : "1:N"
    learning_themes ||--o{ learner_notes : "0..N"
    learning_contents ||--o{ learner_notes : "0..N"
    announcements ||--o{ announcement_reads : "1:N"
    users ||--o{ announcement_reads : "1:N"
    users ||--o{ playground_templates : "created_by"
```

`stripe_events` / `cron_locks` は他テーブルと関連を持たない独立テーブル。`email_kind_settings` / `email_settings` / `email_templates` / `ai_review_settings` は更新者（`updated_by`）でのみ `users` を参照する。

---

## 3. テーブル定義

### 3.1 learning_themes（学習テーマ）

学習カリキュラムの最上位カテゴリ。複数の学習フェーズをまとめる（例：GAS学習）。

`learning_themes` / `learning_phases` / `learning_contents` は共通して `display_order`（昇順の表示順）・`is_published`（公開フラグ、既定 false）・`is_deleted`（論理削除フラグ）を持つ。

- `image_url`: サムネイル画像。Storage 配信分は環境非依存の相対パス `/storage/v1/object/public/thumbnails/theme-{id}/thumbnail.{ext}?v={timestamp}` を保存する。未設定時はプレースホルダー表示
- `theme_color`: テーマカラー（`#RRGGBB`。CHECK で形式を固定。NULL 可）。サムネイル画像の背景色を `/manage` で登録し、修了証の配色に使う（[機能設計書](./specification.md)13.4節）。NULL は未設定で、修了証は `theme_id` で選ぶ既定のパレットになる。本番と開発で `theme_id` が違うため、値はマイグレーションで入れず `/manage` で環境ごとに登録する
- `hero_image_url`: フェーズ一覧（`/learn/[themeId]`）の冒頭に出す横長（16:5）の専用画像（任意）。`image_url` と同じ形式で `/storage/v1/object/public/thumbnails/theme-{id}/hero.{ext}?v={timestamp}` を保存する。NULL のときは `image_url` を中央基準で切り抜いて使い、どちらも無ければヒーローを出さない
- `ai_review_code_examples`: AIレビューの直し方のヒント・指摘箇所でコード例を示すか（NOT NULL、既定 true。#610）。受講生がコードを手で書かないテーマ（AI駆動開発）では false にし、AI への頼み方と確かめ方を書かせる（[機能設計書](./specification.md)6.1.2節）。秘匿ではなく、AIレビュー API は受講生の通常クライアントで読む。定義は `20261205090000_add_theme_ai_review_code_examples.sql`
- `is_coming_soon`: 準備中として表示するか（NOT NULL、既定 false。#593）。`is_published` が true でない間だけ意味を持ち、受講者の `/learn` に「coming soon...」のカードとして出し、開くとフェーズの名前と説明の一覧を見せる（[機能設計書](./specification.md)3.3節）。公開済みの行では無視する。受講者は RLS で未公開テーマの行を読めないため、表示用の値は `get_coming_soon_themes()`（`SECURITY DEFINER`。`is_coming_soon = true AND is_published IS NOT TRUE AND is_deleted = false` の行の `id, name, description, image_url, hero_image_url, display_order` だけを返し、呼び出し元の `get_user_status()` が `active` / `trial` でなければ0行。EXECUTE は `authenticated` / `service_role` のみ）から取る。**RLS を広げて見せない**（フェーズ・コンテンツの取得や進捗の集計は RLS に頼って未公開テーマを除いているため、混ざる）。定義は `20261124090000_add_theme_coming_soon.sql`（返す列は `20261231100000_add_hero_image_to_coming_soon_themes.sql` で作り直し）。フェーズの一覧（#678）は、同じ条件のテーマに属する `is_deleted = false` のフェーズの `id, theme_id, name, description, is_appendix` だけを返す `get_coming_soon_phases()`（ステータス判定・EXECUTE 権限は同じ。本編 → 付録の順）から取る。**フェーズ自体の `is_published` は見ない**（公開前のテーマではフェーズも非公開のまま登録されていることが多いため。見せたくないフェーズは、テーマを準備中にしている間は登録しないか削除する）。コンテンツの情報はタイトルや件数も含めて返さない。テーマの条件を変えるときは2つの関数をそろえて直す。定義は `20261231090000_add_coming_soon_phases_rpc.sql`

### 3.2 learning_phases（学習フェーズ）

テーマ配下のグループ（例：Phase 1 - GAS基礎）。`theme_id` が親（`ON DELETE CASCADE`）。

- `is_appendix`（`NOT NULL`、既定 false。#556）: 付録のフェーズなら true。付録は内容を差し替える前提のため、テーマの修了判定・進捗率・続きから学習・週次メール／Push の集計から外す（アプリの `applyMainCourseNestedThemeFilters()`。[機能設計書](./specification.md)4.2・13.1節）。受講生の画面では本編の後ろに「付録」として分けて表示する（`comparePhaseLevel()` で本編 → 付録の順）。RLS・公開判定は変わらない

### 3.3 learning_weeks（廃止）

フェーズとコンテンツの間にあった「週」のテーブル。#426 で廃止した（`20261018000000_remove_learning_weeks.sql`）。他節の参照番号を保つため、この節番号は欠番として残す。

- 移行: `learning_contents.phase_id` を追加して旧 `week.phase_id` を写し、週の `is_published = false` / `is_deleted = true` はコンテンツ側へ畳み込んだ（畳み込まないと、週ごと非公開にしていたコンテンツがフェーズ直下で公開される）。`display_order` は旧順序（週の順 → 週内の順）でフェーズ内の1からの連番に振り直し、論理削除行は末尾に回した。そのうえで `week_id` と `learning_weeks`（RLS・トリガー・インデックス含む）を削除した。
- 作り直したもの: `slides` の SELECT ポリシー、`content_visible_to_caller()`、`bulk_update_sibling_display_order()` の許可テーブル、`learning_contents` の列 GRANT（`week_id` → `phase_id`）。

### 3.4 learning_contents（学習コンテンツ）

個別の学習教材。動画・テキスト・スライド・演習・クイズの5種別（`content_type`）をサポートする。`phase_id` が親（`ON DELETE CASCADE`）。階層はテーマ → フェーズ → コンテンツの3階層。

**種別ごとの利用カラム**（未使用カラムは NULL）:

| content_type | 使用するカラム |
|:--|:--|
| video | `video_url`（YouTube URL または Cloudflare Stream の動画 UID＝32桁の小文字16進。判定は `parseVideoSource()`）、`description`（任意） |
| text | `text_content`（Markdown） |
| exercise | `exercise_instructions`、`reference_answer`（AIレビューの参照用の模範回答・**提出前の受講生には非公開**。列権限から外し、提出後だけ `get_exercise_reference_answer()`（6.18）で読む）、`grading_rubric`（採点基準 JSONB。下記）、`hint`（受講生に公開）、`starter_files`（初期コード JSONB。下記。受講生に公開）、`submission_file_slots`（提出ファイル構成 JSONB。下記。受講生に公開）、`show_preview` / `show_console`（ライブプレビューとコンソール。下記。受講生に公開）、`allowed_submission_types`、`code_language` |
| slide | `pdf_url`、`description`（任意）、`text_content`（解説記事・Markdown・任意。テキスト種別と共用。空なら NULL） |
| quiz | `description`（導入文・任意）。設問は `quiz_questions`（3.20）に持つ |

- `has_grading_requirements`（生成列・STORED）: `grading_rubric` の `requirements` が配列かつ1件以上なら true、NULL と墓石（空配列）は false。本文ではないので `authenticated` の列権限に含める。修了判定（specification.md 13.2）は通常クライアントでこの列だけを見て、`grading_rubric` は select しない
- `grading_rubric`（演習のみ・NULL 可）: AIレビューの採点基準。`{ "version": 1, "max_key_number": 1, "requirements": [{ "key": "r1", "name": "...", "description": "..." }] }`。NULL は一度も設定されていない行で、**削除した基準は NULL に戻さず「墓石」（`requirements` が空の基準。`{ "version": 3, "max_key_number": 2, "requirements": [] }`）にする**（#344）。墓石は採点では基準なしとして扱い、AI が要件を推測する参考採点（`ai_reviews.score_kind = 'estimated'`）になる。`passed` は付かない。修了判定にも使わない（`has_grading_requirements` は false）。完了の合格必須は演習かつ `grading_rubric IS NOT NULL` かつ提出方法が URL のみでないときなので、墓石の演習も含まれ、合格が無いため完了できない。URL のみは対象外（3.5）。墓石の `version` は消す前の版 + 1、`max_key_number` は発行済みの最大番号を引き継ぎ、次に設定した基準の版は墓石の版 + 1 から、キーは `max_key_number` の次から始まる。これで「版 + キー」が別の要件を指すことがなくなり、版とキーでの集計・比較（修了判定 #332）が成り立つ。NULL への UPDATE はトリガー `keep_grading_rubric_tombstone()`（`BEFORE UPDATE OF grading_rubric`。`PUBLIC` / `anon` / `authenticated` から EXECUTE 不可）が墓石へ置き換えるので、どの書き込み経路でも振り直しは起きない。CHECK 制約は形（object・version は正の整数・requirements は配列。空は墓石）と、演習以外の行が基準を持たないこと（墓石は許す: `content_type = 'exercise' OR grading_rubric IS NULL OR requirements が空`）を検証し、件数上限・key 重複・名前の長さは API（`GradingRubricInputSchema`）が検証する。`authenticated` のテーブル SELECT を外し、`grading_rubric` と `reference_answer` 以外の列だけを付与する（列だけの REVOKE ではテーブル権限が残るため隠れない）。詳細取得もこの列を選ばない。AIレビューと管理画面（一覧の version を含む）は service_role で読む。編集画面は、表示中の要件が属する版（無ければ null）を `grading_rubric_version` で送り、保存直前に読んだ版と違えば書き込む前に 409 にする。成功した更新は保存した版を返し、フォームは次の保存でそれを送る（画面に残ったまま props だけが新しい基準になっても追従しない）。PUT はこの項目を、採点基準を含む（null も）か演習以外へ種別を変えるときに必須にする。省略した呼び出しは読んだ版だけでロックする。そのうえで、保存は読んだ `version`（未設定なら NULL。削除と演習以外への変更も同じ）に一致する行だけを、兄弟の `display_order` 再採番より先に更新する。種別も同時に変えるときは同じ UPDATE に含め、演習以外の行へ基準を書けない CHECK を満たす。0件なら 409 で、表示順は動かさない。CHECK は通るが zod で読めない保存値でも `version` が正の整数ならその番号で一致させ、列が NULL のときだけ `IS NULL` を使う。その行から読めた key と `max_key_number` も再利用チェックに使う。key は trim して比べ、空白だけの違いは現役の key とみなす。zod で読めない行は、読めた行への投影と送信内容が一致しても version を +1 する（投影が説明の欠落や要件の脱落を隠すため）。再採番や残りの更新が失敗したら、この保存が書いた版に一致する行だけ、先に書いた採点基準と種別を戻す。初めて保存した基準を戻すときは、NULL を書くとトリガーが墓石にするため、同じ値（版 + 1・空の `requirements`）を明示して書く（画面の版は null のままなので、再読込するまで次の保存は 409 になる）。削除も墓石の版で一致させる（もともと基準の無い行の削除は NULL のままなので、その場合だけ `updated_at` も一致させる）。0件ならより新しい保存を上書きしない。クイズ設問を先に置き換えた保存は、競合・key の再利用・更新失敗で設問も戻す。発行済み番号以下の新しい `r{n}` は 400（`r{n}` 以外の key は再利用とみなさない）。`version` は**クライアントを信用せず**サーバーが保存済みの値から導出し、要件の内容が実際に変わった保存のときだけ +1 する（`nextGradingRubric()`）。`key` は基準内で再利用しない（並べ替え・削除後も過去レビューの `key` が同じ要件を指すため）。削除した番号を覚えるため、発行済みの最大番号を `max_key_number` に保存し（これもサーバーが導出し下がらない。無い旧データは現存する key の最大値で補う）、編集画面はそれより大きい番号で採番する。基準を削除する（または演習以外へ種別変更する）と墓石になり、`version` と採番は引き継がれる（管理一覧は墓石を「未設定」と表示する）
- `text_content`: テキストの本文と、スライドの解説記事（Markdown・任意。#375）。動画・演習・クイズでは NULL。一覧用の列（`LEARNING_CONTENT_LIST_COLUMNS`）と service_role のサマリー列（`CONTENT_VISIBILITY_SUMMARY_COLUMNS`）には含めない。詳細取得（`LEARNING_CONTENT_DETAIL_COLUMN_LIST`）には元から含まれる
- `description`: 概要（Markdown・任意入力）。未入力（NULL）の場合、詳細ページの概要欄カードを表示しない
- `pdf_url`: `slides` バケット内の**オブジェクトキーのみ**（例: `gas/slide-01.pdf`）。URL を保存せず、配信時にサーバー側で署名付きURLを発行する（6.8参照）
- `allowed_submission_types`（`code` / `url` / `both`）: 演習で許可する提出方法。`code` / `url` は提出方法の選択UIを出さず、`both` のみ選択可（既定 `code`）
- `code_language`: コードエディタの言語（既定 `javascript`）。許可値は `javascript` / `typescript` / `gas` / `html` / `css` / `sql` / `bash` / `markdown` / `python` / `json`（#307）/ `yaml`（#551）/ `hcl`（#555）。CHECK 制約とアプリの `CODE_LANGUAGES` は `tests/lib/learning-contents-check-parity.test.ts` で一致を検査する。React の `.jsx` / `.tsx` は `javascript` / `typescript` のまま提出する（別の値は設けない）
- `starter_files`（演習のみ・NULL 可）: 提出フォームに事前表示する初期コード。形式は `submissions.code_files` と同じ `[{ filename, language, content }]`（#341）。秘匿ではないため `reference_answer` と違い列権限に含め、詳細取得（`LEARNING_CONTENT_DETAIL_COLUMN_LIST`）でも読む。`submission_file_slots` が NULL のとき、ここがファイル名を持っていればそのファイル名・言語が提出構成になる。両方 NULL のときは `code_language` の空ファイル1つから開始する。service_role のツリー／サマリー用許可カラムリストには含めない
- `submission_file_slots`（演習のみ・NULL 可）: 提出ファイルの構成 `[{ filename, language }]`（#377）。中身（初期コード）は持たない。NULL は未指定で、上記のとおり `starter_files` か `code_language` の既定ファイル1つとして解決する。CHECK は演習以外の行で NULL であることだけを見、ファイル名・言語・件数・重複は API（zod）が検証する。秘匿ではないため `authenticated` の列権限と詳細取得に含める。`grading_rubric` と `reference_answer` は引き続き付与しない。service_role のツリー／サマリー用許可カラムリスト（`CONTENT_VISIBILITY_SUMMARY_COLUMNS`）には含めない
- `show_preview` / `show_console`（演習のみ・NULL 可）: ライブプレビューとコンソールを課題ごとに上書きする（#380）。NULL はファイル構成からの自動で、既存行は移行しなくても自動の規則で動く。CHECK は演習以外の行で両方 NULL であることだけを見る。矛盾する「オン」（HTML を含まないプレビュー、HTML でも JavaScript でもない、またはほかの言語を含むコンソール）は API が 400 にする。秘匿ではないため列権限と詳細取得（`LEARNING_CONTENT_DETAIL_COLUMN_LIST`）と提出履歴の content 取得に含める。`CONTENT_VISIBILITY_SUMMARY_COLUMNS` には含めない
- `preview_base_html`（演習のみ・NULL 可）: CSS 単独提出のプレビュー土台 HTML（#351）。受講生は提出せず管理者が登録する。NULL は未設定で、CSS だけの課題はプレビュー不可のまま。CHECK は演習以外で NULL。列権限と詳細取得に含める
- `is_open_to_trial`: お試し公開フラグ。`is_open_to_trial` はお試しユーザー向けの公開範囲のみを制御し、お試しユーザーに実際に見えるのは `is_published = true AND is_open_to_trial = true AND is_deleted = false` の行に限られる（`is_published` が優先。「6.1 学習コンテンツ系テーブル」参照）

### 3.5 user_progress（学習進捗）

受講生のコンテンツ完了状態。`UNIQUE(user_id, content_id)`（1ユーザー・1コンテンツにつき1レコード）で、進捗API は upsert（`ON CONFLICT`）で完了/未完了をトグルする（8.4参照）。

`grading_rubric` が NULL でなく提出方法が URL のみでない演習（`content_type = 'exercise'`。空の墓石を含む。NULL と `allowed_submission_types = 'url'` は対象外。`both` は対象）は、合格レビュー（`ai_reviews.status = 'completed' AND passed = true`）があるときだけ完了にできる。強制は BEFORE INSERT/UPDATE トリガー `enforce_user_progress_review_pass()`（6.2）。すでに `is_completed = true` の行は遡って取り消さない。合格判定対象を未完了へ戻す更新は拒否する。空の墓石は合格にならないため完了できない。

`retry_started_at`（TIMESTAMPTZ・NULL 可）: 演習の「再度課題に取り組む」を押した時刻。NULL は再挑戦していない。再挑戦中かどうかはアプリの純粋関数が最新提出の `submitted_at` と比較する（#355。仕様は `docs/specification.md` 3.2・5.7）。完了列（`is_completed` / `completed_at` / `ever_completed`）とは独立で、再挑戦 API は `retry_started_at` だけを upsert する。

`last_viewed_at`（TIMESTAMPTZ・NULL 可）: コンテンツ詳細を最後に開いた時刻（#396）。閲覧記録 API（`POST /api/progress/view`）は RPC `record_content_view()` 経由でこの列だけを upsert する（#501）。完了 / 完了解除の upsert はこの列を送らず消さない。閲覧だけの行が増えても `inactivity_reminder` は `ever_completed = true` または `submissions` があるユーザーだけを「学習済み」とみなす。

### 3.6 submissions（課題提出）

演習課題に対する提出データ。

- 同一コンテンツへの複数回提出が可能（ユニーク制約なし）
- コード提出は `code_content`（TEXT）と `code_files`（JSONB。`[{filename, language, content}]`）の**どちらか一方のみ**が値を持つ（もう一方は NULL）。既定は単一ファイル → `code_content`、複数ファイル（例: `コード.gs` + `index.html`）→ `code_files`。単一ファイルでもファイル名・言語を残す必要があるとき（初期コードやカスタム名）は `code_files` に1要素で保存してよい。URL 提出は `url` のみ。`code_content` のみの既存提出もそのまま有効（後方互換）

### 3.7 ai_reviews（AIレビュー）

提出に対する Gemini API の自動レビュー結果。`submission_id` は UNIQUE（1提出につき1レビュー。再実行時は既存レコードを upsert で更新）。

- ステータス遷移: `pending` → `processing` → `completed` / `failed`
- 回数上限の判定と行の確保は RPC `claim_ai_review()`（`SECURITY INVOKER`・service_role のみ実行可）がユーザー単位の `pg_advisory_xact_lock` の中で行う（#343。仕様は specification.md 6.1.2）
- 受講生は自分の提出に紐づくレビューのみ閲覧でき、admin / maintainer は全件閲覧できる（6.4参照）
- `counts_toward_limit`（NOT NULL・既定 `true`）: 管理者のリセット（#482）で `false` になった行は、回数の上限の集計に数えない。行・履歴・合格判定・トークン記録は残す。**1提出1行の枠は解放しない**（レビュー済みの提出を再実行するには再レビューの許可が要る）。再レビューの許可は完了済みの行（**合格済みは除く**。修了証の根拠になるため）を `failed` に戻し、あわせて `false` にする（再実行は回数を消費しない。`claim_ai_review()` は再利用時にこの列を触らない）
- 管理者の操作は RPC `admin_reset_ai_review_limits()` / `admin_reopen_ai_review()`（service_role のみ。`claim_ai_review()` と同じユーザー単位の advisory lock の中で実行）。操作履歴は `ai_review_limit_resets`（3.25）
- `review_json`（JSONB）: 構造化結果 `{ requirements: [{ key, name, status, comment, hint? }], code_quality: { level, comment }, suggestions, advice, annotations? }`。`hint`（partial / unmet の直し方）と `annotations`（`[{ file, start_line, end_line, comment, requirement_key? }]`。提出コードの指摘箇所）は #610 以降のコード提出だけが持つ任意項目で、点数・合否・復習リストには使わない（[機能設計書](./specification.md)6.1.2節）。`review_content` には同じ内容を Markdown に描画した文字列を保存し、旧来の表示との互換を保つ
- `score_kind`（NOT NULL・既定 `legacy`・CHECK）: `rubric` = 採点基準に基づく採点 / `estimated` = 基準未設定の参考採点 / `none` = URL 提出で採点対象外 / `legacy` = 構造化採点以前の自由文レビュー / `incomplete` = このシステムが作成し、まだ採点が完了していない行（`pending` / `processing` / `failed`）。既定は `legacy` のままなので既存行は再採点せず、新規の確保と再利用だけが `incomplete` を書く。完了時に `rubric` / `estimated` / `none` へ置き換わる
- `overall_score`: コードが判定ラベルから計算した 0〜100（AI の出した数値ではない）。`none` は NULL
- `rubric_version`: `score_kind = 'rubric'` のとき、採点に使った `grading_rubric.version`
- `passed`: `score_kind = 'rubric'` のとき、`isReviewPassed()` の結果（未達成の要件が無く、点数 ≥ `CERTIFICATE_PASS_SCORE`。70）。それ以外は NULL。合格点が 0 以下の間だけ rubric でも NULL。導入前の NULL は `scripts/backfill-review-passed.ts` が `review_json` から再計算して埋める（AI は再実行しない）
- `prompt_tokens` / `completion_tokens` / `thoughts_tokens`: Gemini の使用量。`completion_tokens` は回答本文のみで、思考トークンは `thoughts_tokens` に分ける（過去分は NULL）。検証失敗による再生成では両方の応答を合算し、`failed` 行にも消費分を記録する。同じ提出の再試行は `failed` 行を再利用するので、3列は試行をまたいだ累計（再試行で NULL に戻さず加算する）。管理画面（admin / maintainer）専用で、受講生向けの SELECT 列には含めない（RLS は行単位のため、列の出し分けはアプリ層で担保する）

### 3.8 users（ユーザー）

本サービス独自の Supabase プロジェクトで管理する。初回 Google ログイン時に OAuth コールバックで自動作成される（`status=trial`, `role=member`, `membership_type=NULL`, `terms_accepted_at=登録時刻`）。管理者が承認すると `status=active` になり、承認時に会員種別（`membership_type`）も同時に設定する。

- `role`: `admin` / `maintainer` / `member`。`status`: `trial` / `active` / `rejected`（いずれも CHECK 制約）。既定は `member` / `trial`
- `membership_type`: `community`（コミュニティ会員）/ `general`（一般有料会員）。承認前・却下ユーザーは NULL
- `terms_accepted_at`: 利用規約・プライバシーポリシーへの同意日時。新規登録時のみ記録し、既存ユーザーは NULL のまま利用継続できる（再同意は求めない）
- `onboarding_completed_at`: 初回利用ガイド（ウェルカムダイアログ）の完了日時。閉じたときに記録し、既存ユーザーは NULL のまま
- `display_name`: 画面・管理画面・修了証で共用する表示名（修了証用の氏名は別に持たない）。初回ログイン時に Google アカウントの名前を写し、既存ユーザーの再ログインでは上書きしない。本人の変更は設定画面の `PATCH /api/settings/profile` が service_role でこの列だけを更新する（RLS の本人 UPDATE は許可しない。6.5節）。修了証は発行時点のスナップショット（`certificates.recipient_name`）なので、変更はまだ発行していない修了証にだけ効く
- `email_opt_out_at`: 案内メール（定期メール）の配信停止日時。NULL は配信対象。配信停止リンク（`/api/email/unsubscribe`）で記録し、停止・再開は、本人が設定画面（`/settings`。`PATCH /api/settings/email`）から、または管理者がユーザー管理画面（`PATCH /api/admin/users` の `opt_out_email` / `resume_email`）から行える。トランザクションメールには影響しない（[機能設計書](./specification.md)10.8節）
- `notification_email`: 通知の送り先。NULL はログイン用の `email` に送る。`email` 自体は変えない。確認が済むまでこの列は更新しない（[機能設計書](./specification.md)10.4節）
- `notification_email_pending` / `notification_email_token_hash` / `notification_email_expires_at`: 確認待ちのアドレス、トークンの SHA-256 ハッシュ、有効期限。3つとも NULL か、3つとも値がある（CHECK）。ハッシュの部分ユニーク。平文のトークンは保存しない。確認メールの回数上限は `claim_notification_email_confirm(p_user_id, p_reference_key, p_since, p_limit)` が `pg_advisory_xact_lock` の中で数えて claim する（上限なら NULL。`PUBLIC` / `anon` / `authenticated` には実行権限を与えず、service_role のみ）。列の追加だけで、既存行は NULL のまま（7章の破壊的変更には当たらない）
- `auth_id`: Supabase Auth UUID（UNIQUE）

> CHECK制約は値の妥当性のみを検証する。「`status = 'active'` なら `membership_type` は NOT NULL」という不変条件はDBでは保証しておらず、承認・却下処理（`approveUser()` / `rejectUser()`）を通るアプリ層でのみ担保している。

### 3.9 stripe_subscriptions（Stripeサブスクリプション）

ユーザーごとのStripe課金状態のミラー（1ユーザー1行、`user_id` は UNIQUE）。アプリの認可判定は従来どおり `users.status` / `users.membership_type` が唯一の真実であり、このテーブルは課金状態の参照・管理画面表示用に徹する。加えて、`user_id` のUNIQUE制約をCheckout作成の排他制御（処理権のclaim）にも用いる（後述）。書き込みはWebhook（`/api/stripe/webhook`）・successページ（`/upgrade/success`）・Checkout作成API（`/api/stripe/checkout`、claim/releaseのみ）から service_role 経由でのみ行われ、通常クライアントからの書き込みポリシーは存在しない（6.6参照）。

- `stripe_customer_id`（UNIQUE）: ユーザーごとに一意で、確保後は必ず再利用する。claim直後〜Customer作成前のみ NULL
- `stripe_subscription_id`（UNIQUE）
- `cancel_at_period_end` / `cancel_at`: Stripe の `subscription.cancel_at_period_end` / `cancel_at`（解約予定日時）をそのままミラーする（下記「解約予約の判定は2列で行う」）
- `status`: Stripeの `subscription.status` をそのままミラーする。CHECK制約は設けず、Stripe側の値追加にそのまま追従する。例外として、Checkout作成の処理権を確保している間だけ番兵値 `checkout_pending`（Stripe側には存在しない値）が入る
- `checkout_claimed_at`: Checkout作成の処理権を確保した日時。NULLは処理権なし（未確保・解放済み・契約記録済み）
- `checkout_session_id`: 処理権が確保しているCheckout Session（`cs_...`）。次のリクエストがStripeで有効性を確認するために保持する
- `became_active_at` / `became_terminal_at`: 週次ファネル用。`status` が初めて `active` になった時刻と、そのあと初めて終端になった時刻。未課金の終端では `became_terminal_at` を埋めない。トリガーが初回だけ埋め、後続の更新と再契約では動かさない（`created_at` は処理権の INSERT、`updated_at` は毎回動くため使わない）

> **解約予約の判定は2列で行う**: flexible billing mode（Stripe API 2025-09-30.clover 以降の新規サブスクの既定）では、Customer Portal での解約は `cancel_at` に終了日時が入り、`cancel_at_period_end` は false のままになる。このため「解約予約中」は `cancel_at_period_end = true` または `cancel_at IS NOT NULL`、利用期限は `cancel_at`（無ければ `current_period_end`）で判定する。判定は `isCancellationScheduled()` / `cancellationEndsAt()`（`app/lib/subscription-period.ts`）に集約し、`/upgrade` の表示と解約予約メールで共有する。両列ともStripeの値をそのままミラーし、アプリ側で合成した値は書かない。
>
> **行が解約後も残り続ける点に注意**: `DELETE` は行わず常に `user_id` を key に `upsert` するため、一度でも契約したユーザーの行は解約後（`status` が `canceled` / `unpaid` / `incomplete_expired` / `paused` などの終端状態）も残り続ける。Checkout手続きを中断したユーザーの行（`checkout_pending`）も同様に残る。「現在契約中かどうか」を判定する箇所（`/upgrade` の契約中表示・管理画面のバッジ表示など）は、行の有無だけでなく `status` が契約を表す値であることも確認する必要がある（アプリ側では `NON_CURRENT_SUBSCRIPTION_STATUSES` 定数＝終端状態＋`checkout_pending` を除外して判定）。
>
> **Checkout作成の排他（claim/release）**: `POST /api/stripe/checkout` は、Checkout Sessionを作る**前に** `status = 'checkout_pending'` の行をINSERTして処理権を確保する（`claimCheckoutSlot()`）。`user_id` のUNIQUE制約により、同一ユーザーの並行リクエストは片方だけがclaimに成功する（`stripe_events` のclaimと同じパターン）。既に行がある場合は「契約が記録されておらず（`NON_CURRENT_SUBSCRIPTION_STATUSES`）、かつ奪ってよいclaimの」行だけを条件付きUPDATEで奪う（条件評価と書き込みが1文で完結するためレースにならない）。claim時に契約の痕跡（`stripe_subscription_id`・`cancel_at_period_end`・`current_period_end`）は消さない。`paused` / `unpaid` はStripe側で復帰しうるため、`stripe_subscription_id` を消すと復帰時のWebhookを `syncSubscriptionStatus()` が照合できず取りこぼす。
>
> Checkoutを作れなかった場合は `checkout_claimed_at` をNULLに戻して解放し（`releaseCheckoutSlot()`。確保済みCustomerを失わないよう行自体は削除しない）、決済完了時は昇格処理のミラー更新が実ステータスと `checkout_claimed_at = NULL` を書き込むことで解除される。
>
> **有効なclaimが残っている場合の判断**: `checkout_session_id` のセッション状態をStripeへ問い合わせ、`open`（まだ決済できる）ならそのURLを再利用し、`expired` なら参照した claim をそのまま奪い（claimの確保時刻をCASの条件にする）、`complete`（決済済みで反映待ち）なら奪わず、呼び出し元がそのセッションを反映してから claim をやり直す（挙動の詳細は[機能設計書](./specification.md)2.11節）。`checkout_session_id` が記録されていない場合は、Customerに紐づく「claim確保以降に作られたセッション」を照会して同じ判定を行う（作成時刻の下限をclaim確保時刻に置き、過去の契約で完了したセッションを拾わない。`complete` と `open` が並存する場合は `complete` を優先し、`open` を失効させてから反映する）。Stripeへ照会できない場合のみ、`CHECKOUT_CLAIM_TTL_MS`（`app/services/api/stripe-server.ts`）経過で再claim可能とする救済に委ねる。TTLはセッション有効期限（32分）＋猶予（10分）としてコードで導出し、「TTL経過時点で当該セッションは必ず失効している」という不等号を構造的に保証する。
>
> **処理権を解放してよい条件**: Checkout作成に失敗した場合でも、解放してよいのは「Stripe側に有効なセッションが残っていないと確定できる」ときだけ（Stripeが4xxで拒否した場合、またはセッションを失効させられた場合）。通信タイムアウト・5xxのように作成済みか判別できない場合は解放せず、次回claim時の照会かTTLに委ねる。セッションidを記録できなかった場合は、作成したセッションを失効させてから失敗させる（記録できないと、そのセッションと処理権を紐付けられず、リプレイで処理権が解除されたときに二重契約の窓が開くため）。
>
> **ミラー更新のCAS**: 「既存行の確認 → ミラー更新」は複数ステートメントに分かれるため、`activateUserFromCheckoutSession()` の書き込みは、確認した時点の `checkout_claimed_at` / `stripe_subscription_id` が変わっていないことを条件にした条件付きUPDATE（行が無い場合はINSERT）で行う。0行更新なら読み直して判断からやり直す。これが無いと、古い成功ページURLの処理が、確認後に発生した新しい処理権を後から消してしまう。
>
> **行が消えるのは `users` の物理削除時のみ**: `user_id` は `ON DELETE CASCADE` のため、`users` を物理削除するとミラー行も消える。Webhookはミラー行に無いサブスク・Customerのイベント（解約・支払い失敗）を他用途としてスキップするため（[機能設計書](./specification.md)2.11節）、課金中のユーザーの行が消えると解約の反映も支払い失敗通知も止まる。`users` は論理削除のみで物理削除しない（8章）。手作業で物理削除する場合は、先にStripe側のサブスクを解約しておく。
>
> **Stripe Customerはユーザーごとに一意**: `stripe_customer_id` は最初のCheckout作成時に確保して保存し、以後は必ず再利用する（`ensureCheckoutCustomer()`）。Checkoutごとに新しいCustomerが作られると、ミラーに載らないCustomerの契約が生まれ、`/api/stripe/portal`（ミラーの `stripe_customer_id` しか見ない）から解約できなくなるため。
>
> **`users` への昇格反映は「現に有効」なときのみ**: `stripe_subscriptions` のミラー自体はStripeから取得したステータスをそのまま保存するが、`users.status`/`membership_type` を昇格させるのは `status` が `ACTIVATABLE_SUBSCRIPTION_STATUSES`（`active` / `trialing`）のときのみ（`app/services/api/stripe-server.ts`）。Checkout Sessionは決済後もStripe側に不変オブジェクトとして残るため、`payment_status` だけで判定すると解約後・未入金時にも昇格してしまう経路を防ぐための制御（[機能設計書](./specification.md)2.11節）。

### 3.10 stripe_events（Webhookイベント記録）

Stripe Webhookイベントの処理権（claim）記録。`event.id`（`evt_...`）をPKにすることで、TTL以内の再送・重複配信を安全にスキップできる。`type` はイベント種別、`processed_at` はclaim（処理権確保）した日時。

> **claim/releaseによる原子的な冪等性**: `event.id` への素のINSERT（upsertではない）を「claim」として使う（`claimEvent()`）。同一event.idの並行配信はDBの一意制約により片方だけがclaimに成功するため、真に排他的。ハンドラが失敗した場合のみ行を削除して処理権を解放する（`releaseEventClaim()`）。先に成功扱いで記録し、ハンドラが後から失敗するような設計だと、Stripeの自動リトライ時に「処理済み」と誤判定され二度とハンドラに到達できなくなるため、claim（実行前）とrelease（失敗時のみ）を明確に分離している。`/api/stripe/webhook` はclaimに成功した場合のみハンドラを実行する。共用Stripeアカウントの他用途の決済のイベントと、処理対象外の種別のイベントはclaimより前にスキップするため、行を作らない（[機能設計書](./specification.md)2.11節）。
>
> **TTLによる救済**: サーバーレス関数のタイムアウト・強制終了等でclaim後にrelease処理へ到達できなかった場合、claim行が残り続け以後の再送が永久にスキップされてしまう。これを防ぐため、一意制約違反（既にclaim済み）の場合は既存claimの`processed_at`が`EVENT_CLAIM_TTL_MINUTES`（`app/services/api/stripe-webhook-server.ts`）を超えて放置されていないかを確認し、放置されていれば`processed_at`を更新して再claimする。ハンドラは冪等に設計されているため、まれに完了済みイベントを再claim・再実行しても実害は小さい（Slack通知の重複程度）。
>
> **Webhook以外の用途（通知の重複抑止）**: Checkout自動復旧不可通知（[機能設計書](./specification.md)2.11節）の重複抑止にも、同じclaimを流用する。キーは `checkout_recovery_notice:<users.id>:<Checkout Session id,...>`、`type` は `app.checkout_recovery_notice` で、Stripeの `event.id`（`evt_...`）とは衝突しない。TTLは60分（`claimEvent()` の `ttlMinutes` で指定）で、releaseはしない（60分経過後に再claimできた場合のみ再通知する）。
>
> **releaseの3者競合対策**: `releaseEventClaim()` は `id` に加えて `claimEvent()` が返した `processed_at` の一致もDELETE条件に含める。TTL経過後に別プロセスが再claimした直後、旧claim保持者が遅れて解放処理に到達すると、`id` のみの無条件DELETEでは新しいclaimまで消してしまい3重処理の窓が開くため。

### 3.11 email_logs（メール送信ログ）

受講生向けメール（トランザクションメール・定期メール。[機能設計書](./specification.md)10章）の送信記録。送信前のINSERTを処理権（claim）として使い、同一事象の二重送信を防ぐ。`UNIQUE (user_id, kind, reference_key)`。

- `kind`: メール種別。値はアプリの `EMAIL_KIND` で管理し、種別の追加に追従できるよう CHECK 制約は設けない（種別とトリガーは[機能設計書](./specification.md)10.4・10.7・11.4節）。週次進捗の繰り越し予約 `weekly_digest_reserved` は送信しない記録用の行で、`sent_at` / `error` は NULL のまま
- `reference_key`: 同一事象の識別子（種別ごとの値は機能設計書10.4・10.7節）
- `sent_at`（送信成功日時）/ `provider_message_id`（Resend のメッセージid）/ `error`（失敗時の内容。APIキー等の秘匿情報は含めない）

> **claimによる二重送信防止**: 送信前に `(user_id, kind, reference_key)` をINSERTし、一意制約違反（23505）なら送信しない（`stripe_events` のclaimと同じパターン。`deliverUserEmail()`）。Webhook と `/upgrade/success` の両経路・Webhookの再送・同時配信でも、INSERTに成功した1つだけが送信する。送信失敗時は行を削除せず `error` を記録する（再送はしない。例外として、お知らせの一斉送信は Resend が受け付けなかったことが確実な失敗の行を公開から3日以内に限り翌日以降に削除して送り直す。機能設計書11.4節）。claim後に処理が中断した行は `sent_at` / `error` が共に NULL のまま残り、以後その事象のメールは送られない（重複よりも欠落を許容する）。

### 3.12 cron_locks（Cron バッチの実行ロック）

定期メールの日次バッチ（[機能設計書](./specification.md)10.7節）の並行実行を防ぐロック（`name` が PK、`locked_at`）。`name` への INSERT を処理権（claim）とし、主キー違反なら別の実行が進行中として何もしない（`claimCheckoutSlot()` と同じパターン。`claimCronLock()`）。終了時に自分が取った行（`locked_at` が一致する行）を削除して解放する（`releaseCronLock()`）。関数のハードタイムアウト等で残った行は、アプリ側の TTL（`EMAIL_DIGEST_LOCK_TTL_MS`）を過ぎたら削除して取り直す。

### 3.13 announcements（お知らせ）

運営（admin / maintainer）から受講生へのお知らせ（[機能設計書](./specification.md)11章）。

- `published_at`: NULL なら下書き
- `target_statuses`（`active` / `trial` の1つ以上。CHECK）/ `target_membership_types`（`community` / `general` の1つ以上。CHECK。NULL は全種別。指定するとお試しユーザー（会員種別 NULL）には見えない）
- `image_url`: 見出し画像（任意・1枚。#682）。`learning_themes.image_url` と同じ相対パス（`/storage/v1/object/public/content-images/announcements/<UUID>.{ext}`）で保存し、表示時に `resolveStorageUrl()` で URL にする。NULL は画像なし
- `send_email`: メールでも一斉送信するか。Cron の日次バッチが送り、対象者全員に送り終えた日に `email_sent_at` を記録する（対象を変更すると NULL に戻す）
- `push_sent_at`: Web Push の一斉送信を終えた日時（`email_sent_at` と独立。対象変更で NULL に戻す。過去完了分は新規購読者へ積まない）
- `created_by`: 作成者（`users.id`、`ON DELETE SET NULL`）。`is_deleted` で論理削除

### 3.14 announcement_reads（お知らせの既読）

本人が詳細を開いたときに記録する既読（1人1お知らせ1行、`PRIMARY KEY (announcement_id, user_id)`）。既読は取り消さない。

### 3.15 email_kind_settings（メール種別ごとの設定）

メール種別（`EMAIL_KIND`）ごとの有効・無効と送信タイミング（[機能設計書](./specification.md)10.10節）。1種別1行で、マイグレーションが初期値を投入する。繰り越し予約 `weekly_digest_reserved` は送信種別ではないため行を持たない。

- `kind`（PK）: `EMAIL_KIND` と同じ値。CHECK 制約は設けない（`email_logs.kind` と同じく、種別の追加に追従できるようにするため。行の欠落は案内系の送信側でフェイルクローズ扱いになる）
- `enabled`: 有効・無効（既定 true）
- `push_enabled`: 同じ種別を Web Push でも送るか（既定 false。#301）。送る日・曜日・上限の列は増やさない
- `send_days`: 「登録から N 日目」の配列。`inactivity_reminder` / `trial_nurture` のみ使用（それ以外は NULL）。CHECK は要素数1〜10。値の範囲（1〜60）・重複・昇順は API の zod で保証する
- `send_weekday`: 週次進捗の送信曜日（0 = 日曜〜6 = 土曜。CHECK）。`weekly_digest` のみ使用
- `updated_at` / `updated_by`（`users.id`、`ON DELETE SET NULL`）

`certificate_issued`（修了証の発行メール。13章）は #291 のマイグレーション（`20261012000000_add_certificates.sql`）が追加する。

初期値: 全種別が有効、`inactivity_reminder` は 7・14 日目、`trial_nurture` は 2・5・7・14 日目、`weekly_digest` は月曜（1）。#253 時点の定数と一致する（テストで確認している）。

### 3.16 email_settings（メール通知の共通設定）

案内系メールの1日の上限（`digest_daily_limit`）を持つ、1行だけのテーブル（`id = 1` の CHECK 制約）。`digest_daily_limit` は CHECK で1〜95（Resend 無料枠の日次100通未満）。初期値は 80。`updated_at` / `updated_by` は `email_kind_settings` と同じ。

受講生向けメール送信の全体スイッチ `sending_enabled`（`NOT NULL DEFAULT false`。#315）も、この行に持つ。既定が無効なので、マイグレーションの適用と送信用の環境変数の設定をどの順に行っても、管理者が管理画面で有効にするまで一通も送られない。送信側（`deliverToUser()` / `runEmailDigest()`）は service_role で読み、`true` 以外・読めないときは送らない（[機能設計書](./specification.md)10.1・10.10節）。切り替えの記録は `sending_updated_at` / `sending_updated_by`（未操作なら NULL。同じ値の保存では更新しない）で、1日の上限の `updated_at` / `updated_by` とは別に持つ。定期メールは `sending_updated_at` を「全体スイッチが今サイクルの途中で切り替わった」判定にも使う（10.10節）。

メールの差出人名・件名の先頭・見出し・フッターに使うサービス名も、この行に持つ（#286。[機能設計書](./specification.md)10.11節）。

- `service_name`: TEXT NOT NULL、既定 `'Sinlab Study'`（コードの `EMAIL_SERVICE_NAME` と同じ。テストで一致を確認している）。長さ・改行の検証は API の zod（1〜50文字、改行不可）
- `service_subtitle`: TEXT、既定 `'AIと学ぶ実践Web技術講座'`（`EMAIL_SERVICE_SUBTITLE`）。NULL は「補足なし」。API の zod は0〜100文字・改行不可
- `service_updated_at` / `service_updated_by`（`users.id`、`ON DELETE SET NULL`）: サービス名・補足の最終更新。NULL は未編集。`updated_at` / `updated_by` は1日の上限の最終更新なので共用しない

### 3.17 email_templates（メール文面の上書き）

テンプレートキーごとの件名・本文（Markdown）の上書き。**行が無いキーはコードの既定値で送る**（既定値はアプリ側の `EMAIL_TEMPLATE_DEFINITIONS`）。「既定に戻す」は行の削除。

- `template_key`（PK）: `EMAIL_TEMPLATE_KEYS` と同じ値（`signup` / `trial_nurture.day2` など）。CHECK 制約は設けない（キーの追加に追従できるようにするため。許可キーとプレースホルダーの検証はアプリ側の zod と送信側の `validateEmailTemplateText()`）
- `subject` / `body`: TEXT NOT NULL。本文は Markdown で `{{placeholder}}` を書ける。長さの上限は API の zod（件名100・本文5,000）
- `updated_at` / `updated_by`（`users.id`、`ON DELETE SET NULL`）。変更履歴（版管理）は持たない

### 3.18 email_test_sends（テスト送信の記録）

管理画面のテスト送信（[機能設計書](./specification.md)10.11節）の1日の回数を数えるための記録（`id` / `user_id`（`ON DELETE SET NULL`）/ `created_at`）。`email_logs` とは別にし、案内系メールの1日の上限の集計に影響させない。本文・宛先は保存しない。枠の確保は関数 `claim_email_test_send(p_user_id, p_day_start, p_limit)` が `pg_advisory_xact_lock` の中で「数える → 上限未満なら INSERT」を行う（上限なら NULL。`authenticated` / `anon` には実行権限を与えず、service_role のみ）。

### 3.19 certificates（修了証）

テーマ修了時に自動発行する修了証（[機能設計書](./specification.md)13章）。

- **`UNIQUE (user_id, theme_id)`**: 1テーマ1枚。発行処理はこの違反を「発行済み」として扱い、冪等にする（二重発行・二重メールを防ぐ）
- **`certificate_no`**: `SS-YYYYMM-XXXXXX`。一意（`UNIQUE`）で、形式は CHECK で縛る。将来の公開検証ページ用
- **`recipient_name` / `theme_name`**: 発行時点の `users.display_name`（設定画面と同じ `parseDisplayName()` を通した文字列。空・50文字超・制御文字は発行しない。13.2節）/ `learning_themes.name` の**スナップショット**。後から表示名やテーマ名を変えても、発行済みの修了証は変わらない。修了証用の氏名は別に持たず、`users.display_name` を共用する（本人は設定画面で表示名を変える。3.8節）
- `user_id` は `ON DELETE CASCADE`、`theme_id` は `ON DELETE RESTRICT`（テーマの物理削除で、印刷済みの証明番号ごと修了証が消えないようにする。テーマは論理削除が基本）
- 書き込みは service_role のみ（`POST /api/progress` の完了直後。`user_id` は認証済みの本人に固定）。受講生・管理画面からの INSERT / UPDATE / DELETE の経路は無い

### 3.20 quiz_questions（クイズの設問）

`content_type = 'quiz'` のコンテンツの設問（1コンテンツにつき1〜3問。#306）。`content_id` が親（`ON DELETE CASCADE`）、`UNIQUE(content_id, display_order)`。

- `question_type`: `single`（単一選択）/ `multiple`（複数選択）/ `text`（入力式）
- `question`（設問・Markdown）、`choices`（選択肢・TEXT[]・各 Markdown）、`correct_choices`（正解・`choices` の0始まりの添字・INTEGER[]）、`model_answer`（入力式の模範解答・Markdown）、`explanation`（解説・Markdown）、`hint`（ヒント・プレーンテキスト）。項目名は原稿の「設問 / 形式 / 選択肢 / 正解 / 解説 / ヒント」に対応する
- CHECK `quiz_questions_shape_check`: 選択式は選択肢2〜6個・`single` は正解1つ・`multiple` は正解1つ以上、入力式は選択肢・正解なしで `model_answer` 必須。`quiz_questions_correct_choices_check`（関数 `quiz_correct_choices_valid()`。CHECK は書き込んだロールの権限で評価されるため EXECUTE は `authenticated` / `service_role` のみ、`PUBLIC, anon` は REVOKE）: 正解の添字が `choices` の範囲内で重複しない。`display_order` は 1〜3 で、`UNIQUE(content_id, display_order)` と合わせて 1 コンテンツ 3 問まで。アプリ側（`QuizQuestionSchema`。`app/lib/quiz.ts`）も同じ条件で検証し、REST で直接書いても採点できない設問は作れない
- **正解を含むため受講者には SELECT させない**（6.17）。learning_contents の JSONB 列にしなかったのは、learning_contents は受講者が REST で SELECT できるため（列に正解を入れると回答前に読めてしまう）
- 入力式は自動採点しない（回答後に模範解答と解説を表示）。回答内容は保存せず、回答を送ると `user_progress` を完了にする（進捗 API 経由）

### 3.21 review_notes（復習リストのメモ）

復習リストの**項目自体は持たない**（`ai_reviews.review_json` から都度導出。[機能設計書](./specification.md)15章）。本人の一言メモと「理解した」チェックだけを保存する（#309）。

- `user_id`（`users.id`、`ON DELETE CASCADE`）、`content_id`（`learning_contents.id`、`ON DELETE CASCADE`）
- `requirement_key`（TEXT NULL）: 要件キー。NULL はコンテンツ単位の自由記述メモ（旧「学習メモ」）。**#607 PR 2 で `learner_notes` へ複写し、アプリは読み書きしない**（行は残す）
- `memo`（TEXT NULL、最大 500 文字。CHECK。超過はアプリが 400）
- `understood_at`（TIMESTAMPTZ NULL）: 「理解した」を押した時刻（「要復習に戻す」で NULL）
- `reopened_at`（TIMESTAMPTZ NULL。#623）: 「要復習に戻す」を押した時刻（「理解した」で NULL）。`understood_at` が NULL のとき、「まだ押していない」と「要復習に戻した」を見分けるために持つ
- 関数 `review_list_manual_status_since()`（#623）: `20261204090000_review_list_learner_status.sql` を当てた時刻を返す（関数の本体に固定。`authenticated` と `service_role` が EXECUTE）。これより前に再提出で達成した項目は、どちらのボタンも押していなければ復習済みとみなす（[機能設計書](./specification.md)15.1節）。データは書き換えない
- 一意性: `UNIQUE INDEX (user_id, content_id, COALESCE(requirement_key, ''))`（NULL キーは 1 コンテンツ 1 行）
- RLS は 6.19 節

### 3.22 push_subscriptions（Web Push の購読）

ブラウザの Push 購読（[機能設計書](./specification.md)14.2節）。`endpoint` は UNIQUE。`p256dh` / `auth` は購読鍵。`disabled_at` は送信先が 404 / 410 を返した日時で、NULL の行だけ送る。

- `user_id`（`users.id`、`ON DELETE CASCADE`）
- RLS は有効化し、ポリシーは作らない。読み書きは `getServerAuth()` 済みの API から service_role で、書き込む `user_id` は認証済みの本人に固定する。同じ endpoint を別アカウントが購読したら、端末の所有者としてその本人へ付け替える（共有端末）

### 3.23 push_logs（Web Push の送信ログ）

`email_logs` と同じ claim（`user_id` / `kind` / `reference_key` / `sent_at` / `error`）。`UNIQUE (user_id, kind, reference_key)` で同一事象の二重送信を防ぐ。RLS は有効化し、ポリシーは作らない（service_role 専用）。

### 3.24 feedbacks（受講生フィードバック）

受講生の不具合報告・改善要望・質問・プランの相談（#392 / #394）。`category`（`bug` / `improvement` / `question` / `other` / `plan_inquiry`）、`body`、`page_url`、`user_agent`、`status`（`open` / `in_progress` / `done`）、`created_at`。`user_id` は `users` への FK。

RLS は有効化しポリシーは作らない（`push_subscriptions` と同じ）。読み書きは `getServerAuth()` 済みの API が service_role で行い、INSERT 時の `user_id` は認証ユーザーに固定する。管理画面の一覧・詳細も service_role（admin / maintainer ゲートはアプリ層）。


### 3.25 ai_review_limit_resets（AIレビュー回数の管理者操作の履歴）

`user_id`（対象）、`content_id`（リセットを課題に絞った場合のみ）、`submission_id`（再レビューの許可のみ）、`action`（`reset` / `reopen`）、`affected_count`、`performed_by`（操作した admin）、`created_at`。追記のみ。RLS は有効でポリシーなし（service_role 専用）。

### 3.27 ai_chat_usage（シンラビに相談の利用記録）

1行 = 質問1回（[機能設計書](./specification.md)17章）。**質問・回答の本文は持たない**（回数制限と費用の集計だけに使う）。

- `user_id`（`users.id`、`ON DELETE CASCADE`）、`content_id`（`learning_contents.id`、`ON DELETE SET NULL`）
- `status`（`pending` / `completed` / `failed`）: `claim_ai_chat()` が `pending` で INSERT し、API が `completed`（回答済み）か `failed`（Gemini の失敗。回数に数えない）に更新する
- `counts_toward_limit`（既定 true）: false の行は回数に数えない（管理者のリセット用。行は残す）
- `model_used`、`prompt_tokens`、`completion_tokens`、`thoughts_tokens`: 費用の集計用
- 回数の数え方: `failed` と、`AI_CHAT_STALE_AFTER_MS`（60秒）より古い `pending` は数えない。有料会員は JST の当日分、お試しは通算

### 3.28 ai_chat_settings（シンラビに相談の上限値）

`id = 1` の1行だけ（CHECK）。`ai_review_settings`（3.26節）と同じ形。

- `active_per_day`（既定 20、1〜100）: 有料会員の1日（JST）の回数
- `trial_lifetime`（既定 5、1〜30）: お試しの通算の回数
- `updated_at` / `updated_by`（`users.id`、`ON DELETE SET NULL`）

範囲は `AI_CHAT_LIMIT_BOUNDS`（`app/constants/ai-chat.ts`）と同じ。**行が読めない・範囲外のときは、アプリが `AI_CHAT_LIMITS` で動く**。

### 3.29 ai_chat_saved_notes（シンラビに聞いたこと）

受講生が「復習リストに残す」を押したシンラビの回答と、その直前の質問。`user_id`（`ON DELETE CASCADE`）、`content_id`（`ON DELETE CASCADE`）、`question`（1〜500文字。CHECK）、`answer`（1〜2,000文字。CHECK）、`created_at`。1人あたりの件数の上限（300件）はアプリが確かめる。

- `follow_ups`（JSONB。NULL 可。#607）: 「この会話をまとめて残す」で保存したときの2往復目以降（`[{ question, answer }]`、古い順）。1往復目は `question` / `answer` に入れるので、既存の読み手と CHECK はそのまま効く。1件だけ残したときは NULL。会話は最大 10 往復（`AI_CHAT_SAVED_CONVERSATION_MAX_TURNS`。長い会話は最後の 10 往復）で、CHECK は配列・1〜9 件・JSON 全体 100,000 バイトまで。各往復の形と文字数（質問 500・回答 2,000）は API が確かめる。読むときは形の合わない要素を飛ばす（`parseSavedChatFollowUps()`）
- `memo`（NULL 可。500 文字まで。CHECK。#607）: 受講生がその回答に付けたメモ。空は NULL
- 作成後に変えられるのは `memo` だけ（`authenticated` の UPDATE は列単位で GRANT）。定義は `20261203100000_add_ai_chat_saved_note_memo_and_follow_ups.sql`

### 3.31 learner_notes（自分のメモ）

受講生が復習リスト・コンテンツ詳細の「復習リストに追加」で残すメモ（#607。[機能設計書](./specification.md)15章）。1人が何件でも持てる（上限 300 件はアプリが確かめる。`LEARNER_NOTES_MAX_PER_USER`）。

- `user_id`（`ON DELETE CASCADE`）、`theme_id`（NULL 可。`learning_themes`、`ON DELETE CASCADE`）、`content_id`（NULL 可。`learning_contents`、`ON DELETE CASCADE`）
- 置き場所: `theme_id` と `content_id` が両方あればそのコンテンツ、`theme_id` だけならテーマ全体、両方 NULL なら「その他」。CHECK で `content_id` があれば `theme_id` も必須。コンテンツがそのテーマに属することは INSERT の RLS が確かめる
- `title`（1〜80 文字。CHECK）、`body`（2,000 文字まで。既定 `''`）、`created_at` / `updated_at`（トリガー）
- 作成後に変えられるのは `title` / `body` だけ（`authenticated` の UPDATE は列単位で GRANT）
- 作成時に、`review_notes` の `requirement_key IS NULL` で本文のある行を、タイトル「学習メモ」・テーマはコンテンツの属するテーマとして複写する（`20261203090000_add_learner_notes.sql`）。元の行は消さないため破壊的変更ではない
- リリース手順: migration を当ててからデプロイまでの間に旧画面で書かれた学習メモは、複写から漏れる。デプロイの後に、同じ migration ファイルの末尾の INSERT（「copy existing free memos」以下）を SQL Editor でもう一度実行して拾う。`NOT EXISTS` で同じ本文は二重に入らない。間に旧画面で書き換えたメモは、別のメモとしてもう1件入る（消えはしない）。**再実行はデプロイ直後の1回だけにする**（本文で照合するため、デプロイ後に受講生が新画面で直した・消した「学習メモ」は、再実行すると元の本文でもう一度入る）
- RLS は 6.23 節

### 3.30 playground_templates（コードを試す のひな形）

運営が作り、短いリンク（`/playground/t/<slug>`）で配るコード一式（[機能設計書](./specification.md)18.3節）。**利用者が書いたコードは DB に持たない**（ブラウザの `localStorage` だけ。18.2節）。

- `slug`（UNIQUE。`^[a-z0-9]{10}$` の CHECK）: アプリが作成時に発行するランダム文字列。編集では変えない
- `title`（空白だけ不可・100 文字まで）、`kind`（`web` / `python` / `sql` / `markdown` / `json` / `yaml` / `terminal`。`PLAYGROUND_KINDS` と同じ。#583 で追加した4つは `20261118120000_add_playground_template_kinds.sql`）
- `files`（JSONB）: `[{ filename, language, content }]`（`submissions.code_files` と同じ形。`language` は拡張子からアプリが決める）。CHECK は配列・1〜10 件・JSON 全体で 700,000 バイトまで（アプリの合計 200,000 文字に全角と記号の分を足した余裕）。ファイル名・拡張子・1ファイルの上限はアプリ（`playgroundFilesError()`）が検証する
- `is_published`（既定 false）、`created_by`（`users.id`、`ON DELETE SET NULL`）、`created_at` / `updated_at`（トリガー）
- 削除は物理削除（参照する行が無い）

### 3.32 ops_alert_throttles（運用アラートの重複抑止）

AIレビュー・シンラビ相談の失敗を Slack に知らせる通知（[機能設計書](./specification.md)9.5.3節）の重複抑止。`alert_key`（PK）、`last_notified_at`（最後に通知した日時）、`suppressed_count`（その後、間隔内のため送らなかった件数）。読み書きは `claim_ops_alert(p_alert_key, p_interval_seconds)` だけで行う。行がない、または最後の通知から間隔を過ぎていれば `notify = true` と抑えていた件数を返して数え直し、間隔内なら件数を1足して `notify = false` を返す。行ロックで並行する失敗のうち1つだけが送る。日次まとめは固定の `alert_key`（`ai_failure_daily_summary`）と12時間の間隔で二重送信を防ぐ。行は消さない（キーは機能×分類×キー種別と日次まとめの分だけで、数十行で止まる）。定義は `20261205100000_add_ops_alert_throttles.sql`。

---

## 4. インデックス

定義は `supabase/migrations/` が正（`20260911010345_add_query_pattern_indexes.sql` ほか）。設計上の意図のみ記す。

- 階層テーブルは親IDと `display_order` の複合インデックス（`ORDER BY display_order` の一覧取得向け）
- `submissions` は `(submitted_at DESC, id DESC)` 系（提出一覧の offset ページネーション向け。ユーザー別は先頭に `user_id`）
- `user_progress` の部分インデックス（`is_completed = true`）は、RPC `get_students_progress_summary` の完了集計向け
- `learning_contents.pdf_url` の部分インデックス `idx_learning_contents_pdf_url`（`pdf_url IS NOT NULL`）は、slides の Storage SELECT ポリシーの `EXISTS`（`pdf_url = storage.objects.name`）向け（6.8参照）
- `announcements` は公開済み・未削除に絞った `published_at DESC` の部分インデックス（受講生向け一覧と、一斉送信の送信待ち抽出向け）、`announcement_reads` は `user_id`（未読件数の算出向け）
- `review_notes` は `(user_id, content_id, COALESCE(requirement_key, ''))` の一意インデックス（NULL キーの自由記述を 1 コンテンツ 1 行に制限）と `user_id` / `content_id` の検索用
- `learner_notes` は `(user_id, created_at)`（本人の一覧・件数）と、`theme_id` / `content_id`（外部キーの CASCADE 削除向け）
- UNIQUE 制約が暗黙に作るインデックス（`user_progress(user_id, content_id)`・`ai_reviews(submission_id)`・`users(auth_id)`・`quiz_questions(content_id, display_order)` 等）と重複する covering インデックスは追加しない。`users(auth_id)` は RLS ヘルパー（5.2）の検索を賄う

---

## 5. トリガー


### 3.26 ai_review_settings（AIレビュー回数の上限値）

`id = 1` の1行だけのテーブル（CHECK 制約）で、管理者が `/admin/ai-review` から変える（#482）。値の範囲は CHECK で固定する（コスト急増を防ぐため上限も設ける。アプリ側は `AI_REVIEW_LIMIT_BOUNDS` で同じ範囲を検証する）。

- `active_per_content_per_day`（既定 2、1〜20）: 有料会員の1課題あたり1日（JST）の回数
- `active_per_day`（既定 10、1〜100）: 有料会員の全課題合計の1日（JST）の回数。**`active_per_content_per_day` 以上**（CHECK）
- `trial_per_content_lifetime`（既定 1、1〜10）: お試しの1課題あたりの生涯回数
- `updated_at` / `updated_by`（`users.id`、`ON DELETE SET NULL`）: 最終更新。変更履歴は持たない

初期値は `app/constants/gemini.ts` の `AI_REVIEW_LIMITS` と同じなので、適用直後の挙動は変わらない。**行が読めない・範囲外のときは、アプリが `AI_REVIEW_LIMITS` で動く**（設定の障害でレビューを止めない）。

### 5.1 updated_at 自動更新トリガー

`updated_at` を持つテーブルに `BEFORE UPDATE` トリガー（関数 `update_updated_at_column()`）を設定し、更新時に自動で `updated_at` を更新する。定義は `20260412010000_create_tables.sql`。

### 5.2 RLSヘルパー関数

RLSポリシーのロール判定・本人判定・ステータス判定に使用する `SECURITY DEFINER` 関数。ポリシーが `users` テーブルを直接参照すると再帰（無限ループ）が発生するため、RLSをバイパスするこれらの関数経由で判定する。

| 関数 | 返り値 | 説明 |
|:--|:--|:--|
| `get_user_role()` | TEXT | 認証ユーザー（`auth.uid()`）の `role` を返す（`is_deleted = false` かつ `status <> 'rejected'` が対象）。却下（`rejected`）ユーザーは NULL となり、admin/maintainer 向けポリシーのロールバイパスに一切乗らない。却下前に付与されていたロールを保持したまま Auth セッションが有効な間に認可を突破する事故を防ぐ（#104）。`trial` は対象外にしない（アプリ層は元々 rejected のみを弾く設計であり、`active` 限定にすると trial の admin/maintainer でアプリ層とRLSの認可判定が食い違うため） |
| `get_user_id()` | INTEGER | 認証ユーザーの `users.id` を返す（`is_deleted = false` が対象） |
| `get_user_status()` | TEXT | 認証ユーザーの `status` を返す（`is_deleted = false` が対象）。お試しユーザーのコンテンツ制限に使用する |
| `get_user_membership_type()` | TEXT | 認証ユーザーの `membership_type` を返す（`is_deleted = false` が対象。お試し・却下は NULL）。お知らせの対象会員種別の判定に使用する（#254） |

いずれも `STABLE SECURITY DEFINER`・`SET search_path = public` で定義し、EXECUTE 権限は `authenticated` / `service_role` にのみ付与する（`PUBLIC` へのデフォルト付与を取り消し、`anon`（未認証）からの REST RPC 経由の実行は許可しない）。新たにヘルパー関数を追加する際も同じパターン（`PUBLIC, anon` からの REVOKE + `authenticated, service_role` への GRANT）を踏襲する。ヘルパーの GRANT/REVOKE や関数本体は認可ロジックの変更時以外いじらない。

**この `SECURITY DEFINER` の規約は、ポリシー内から呼ぶRLSヘルパーに限る。** アプリから直接叩くRPC（例: `get_students_progress_summary()`。6.2節参照）は逆に `SECURITY DEFINER` にしてはならない。`SECURITY DEFINER` にするとRLSを迂回するため、`authenticated` にGRANTしたままだと任意のmemberが他ユーザーの行まで取得できてしまう。呼び出し元の権限のままRLSに従わせる `SECURITY INVOKER`（デフォルト）を維持すること。

例外はクイズの `get_quiz_questions()` / `grade_quiz_answers()`（6.17）、演習の `get_exercise_reference_answer()`（6.18）、および `content_requires_review_pass()` / `content_review_pass_unachievable()`（6.2。採点基準の中身は返さず、可視な演習かどうかの真偽値だけ）。いずれも呼び出し元に権限の無い列を、条件を満たすときだけ読ませることが目的なので INVOKER では成り立たない。代わりに関数の中で呼び出し元の可視性を自前で確認し、返す列も限定する。この形以外で DEFINER の RPC を増やさない。

---

## 6. Row Level Security（RLS）

全テーブルに対してRLSが有効化されている。ポリシーは `authenticated` ロール（Supabase Authで認証済みユーザー）に対して適用される。ポリシーの正確な条件式は `supabase/migrations/` の `*_rls_policies.sql` 以降が正で、本節は各ポリシーの意図を記す。

パフォーマンスのため、以下の方針でポリシーを定義している（Supabase Performance Advisor の `multiple_permissive_policies` / `auth_rls_initplan` 警告対応）。

- 同一テーブル・同一操作に対する許可ポリシーは `OR` 条件で1つに統合する
- ポリシー内の関数呼び出しは `(select get_user_role())` のように `(select ...)` で包み、行ごとの再評価を防いでクエリ実行時に1回だけ評価（InitPlan化）させる
- 同一ヘルパーを1ポリシー内で複数回書くと、Postgres は別の InitPlan になり各1回評価される（共有されない）。分岐が必要なときは `CASE (select get_user_status()) ...` のように1本に折り畳む
- 外側の行と結びつく条件が書けるときは `EXISTS (SELECT 1 ...)` を用いる（相関 `EXISTS` にすると点検索で PK プローブも選べる）。ヘルパー呼び出しは引き続き `(select ...)` で包む（`ai_reviews` SELECT）

以降、ロール判定は `(select get_user_role()) IN ('admin', 'maintainer')`（5.2参照）、本人判定は `user_id = (select get_user_id())` を用いる。

**テーブル権限（#520）**: RLS に加えて、テーブル権限でも絞る。RLS を誤って無効にしたり、ロール指定の無いポリシーを足したりしても開かないようにするため。

- `anon` には `public` のテーブル・シーケンスの権限を一切与えない（アプリは未認証でテーブルを読み書きしない。未認証の画面は `auth` の呼び出しだけで、`/demo` は service_role）。`postgres` が作る新しいテーブル・シーケンスにも付かないよう既定の付与を外してあるので、列を足すときの `GRANT SELECT (列)` も `authenticated` だけに書く
- `authenticated` には `TRUNCATE` / `REFERENCES` / `TRIGGER` を与えない（`TRUNCATE` は RLS が効かない）。こちらも既定の付与から外してある
- ポリシーが0本で service_role だけが使うテーブル（`email_logs` `cron_locks` `stripe_events` `push_subscriptions` `push_logs` `feedbacks` `email_test_sends` `ai_review_limit_resets`）は `authenticated` の権限も外す。この形のテーブルを足すときは、作成する migration で同じく `REVOKE ALL ... FROM authenticated` する
- REST の RPC として呼べる関数（トリガー関数を除く）で `anon` が EXECUTE できるのは `keepalive()`（`SELECT 1` を返すだけで表を読まない）だけ。Supabase Keepalive ワークフロー（`.github/workflows/supabase-keepalive.yml`）が publishable key で `POST /rest/v1/rpc/keepalive` を毎日呼び、無料プランの自動停止を防ぐ（#591）。到達先を変えるときは、このワークフローも直す
- 検証は `supabase/tests/database/table_privileges.test.sql`（CI の DB Privileges Test）

### 6.1 学習コンテンツ系テーブル

`learning_themes`、`learning_phases`、`learning_contents` に共通のポリシーパターン。ただし SELECT のみ、`learning_contents` はお試しユーザー向けの制限が加わるため別パターンとなる（後述）。

| 操作 | 対象 | 条件 |
|:--|:--|:--|
| SELECT | 認証済み全ユーザー（公開分）/ admin・maintainer（全件） | `(is_published = true AND is_deleted = false)` または admin・maintainer |
| INSERT / UPDATE / DELETE | admin・maintainer | ロールが admin・maintainer |

コンテンツ管理は admin・maintainer 共通で、全件の参照・作成・更新・削除が可能。

**learning_contents の SELECT（お試しユーザー制限）**:

公開済み・未削除行のうち、`get_user_status()` が `active` なら全行、`trial` なら `is_open_to_trial = true` の行のみ、`rejected` / その他は不可（`CASE (select get_user_status()) WHEN 'active' THEN true WHEN 'trial' THEN is_open_to_trial ELSE false END`）。admin / maintainer は `get_user_role()` の OR 枝で未公開行も含め全件可視。却下時のロールバイパス抑止は `get_user_role()` の契約に従う（5.2参照）。

親階層（`learning_themes` / `learning_phases`）はステータスによる絞り込みを行わず、公開分を認証済み全ユーザーが参照できる。お試しユーザーにもコースツリーの骨格（テーマ・フェーズ）を見せてロック表示するための設計であり、これによりステータス判定の対象は `learning_contents` の1テーブルに閉じる。

この制限により、お試し非公開コンテンツはタイトルを含めて通常クライアント（`authenticated`）から取得できなくなる。ツリー表示のロック項目と、詳細ページ直リンク時のロック画面表示に必要な最小限の情報は、アプリ層が service_role クライアント + カラム許可リスト（本文カラムを含めない）で取得する（詳細は[機能設計書](./specification.md)の2.6を参照）。service_role は RLS を素通りするため、この経路のクエリでは `is_published = true AND is_deleted = false` をアプリ側で必ず指定し、通常の公開制御を再現する。条件を省くと未公開・論理削除済みコンテンツのタイトルが露出し、`active` ユーザーにすら見えないものがお試しユーザーに見える逆転が生じる。

**兄弟要素の display_order 一括更新**: 管理画面の挿入位置指定は、RPC `bulk_update_sibling_display_order(p_table, p_updates)` で変化した兄弟行の `display_order` を1回の `UPDATE … FROM` で更新する。upsert ではなく純粋な UPDATE のため INSERT 経路に乗らず、`updated_at` の BEFORE UPDATE トリガーも通常どおり発火する。`SECURITY INVOKER` で呼び出し元の UPDATE ポリシーに従う（許可テーブルは `learning_themes` / `learning_phases` / `learning_contents` のみ）。EXECUTE は `authenticated` / `service_role` のみ（`PUBLIC, anon` を REVOKE）。

### 6.2 user_progress

| 操作 | 対象 | 条件 |
|:--|:--|:--|
| SELECT | 本人 / admin・maintainer（全件） | 本人または admin・maintainer。コンテンツの公開状態では絞らない |
| INSERT / UPDATE | 本人（かつ可視コンテンツのみ） | `user_id` が自身のユーザーIDと一致 **かつ** 対象 `content_id` が自身に可視であること（EXISTS 条件） |

`ever_completed` は一度完了したら true のまま残す（完了解除は `is_completed` と `completed_at` だけを戻す）。維持はトリガー関数 `keep_user_progress_ever_completed()` が行い、`PUBLIC` / `anon` からの EXECUTE を REVOKE している（REST の RPC から呼べない）。`first_content_completed` の初回判定は、解除や再完了で件数が 0 に戻らないようにこの列を数える。SELECT は公開状態で隠れないので、非公開になったコンテンツの完了も本人の件数に残る。コンテンツ行の物理削除は `ON DELETE CASCADE` で進捗行ごと消える。

`retry_started_at`（#355）の書き込みも同じ INSERT / UPDATE ポリシーに従う。再挑戦 API（`POST /api/progress/retry`）は通常クライアントで upsert し、`is_completed` / `completed_at` / `ever_completed` は送らない。可視性はアプリ層の `isContentVisible()` が親階層まで見る（下の EXISTS 注意と同じ）。

`last_viewed_at`（#396）の書き込みも同じ INSERT / UPDATE ポリシーに従う。閲覧記録 API（`POST /api/progress/view`）は RPC `record_content_view(p_content_id, p_debounce_ms)`（`SECURITY INVOKER`。#501）で可視性チェック・debounce・upsert を 1 トランザクションにまとめる。完了列と `retry_started_at` は送らない。可視性は `learning_contents` / phase / theme を `is_published = true AND is_deleted = false` 付きで EXISTS し、INVOKER の RLS（お試しの `is_open_to_trial` 等）も効く。0 行なら `42501`（API は 403）。同一コンテンツへの連続書き込みは `p_debounce_ms`（アプリの `LAST_VIEWED_AT_DEBOUNCE_MS`）以内かつ、その行が本人の最新 `last_viewed_at` のときだけ `{ success, skipped: true }` でスキップする（別コンテンツを見た後の再表示は上書き。#396）。`enforce_user_progress_review_pass()` は `is_completed` が変わらない更新では完了制約を課さない。EXECUTE は `authenticated` / `service_role` のみ（`PUBLIC, anon` を REVOKE）。

maintainer は受講生進捗一覧（`/manage/students`）で全受講生の進捗を参照するため、admin と同様に全件の SELECT を許可する。

**受講生進捗一覧の集計**: `/manage/students` はユーザーごとの完了数・最終活動日時を、RPC `get_students_progress_summary()`（`GROUP BY user_id`）から取得する。この関数は `SECURITY DEFINER` を使わないプレーンな SQL 関数（デフォルトの `SECURITY INVOKER`）で、呼び出し元の権限のまま上記SELECTポリシーに従う。そのため member が直接呼び出しても本人の1行しか返らず、admin/maintainer が呼び出したときだけ全件が返る（RPC側でのロールチェックは不要）。EXECUTE は `authenticated` / `service_role` のみ（`PUBLIC, anon` を REVOKE）。

**可視コンテンツ限定の EXISTS 条件**:

お試しユーザーがお試し非公開コンテンツの進捗を書き込めないよう、INSERT / UPDATE に `EXISTS (SELECT 1 FROM learning_contents WHERE id = content_id)` を課す。`learning_contents` の SELECT ポリシー（6.1）が適用されるため、この EXISTS はお試しユーザーではお試し公開分のみ真になる。**親階層（phase / theme）の公開・削除は見ない**ため、コンテンツ行が公開済みでも親が未公開・論理削除の場合に EXISTS だけでは防げない。進捗APIはアプリ層の `isContentVisible()` で親階層まで判定すること（Storage 側のみ方針Aで親階層を閉じ、こちらはアプリ層に残す。6.8参照）。

- **`active` ユーザーへの影響**: この条件はステータスを問わず適用されるため、`active` ユーザーも不可視コンテンツ（未公開・存在しないID）への書き込みができない（正常なUI経路では不可視コンテンツに到達しないため、正常系への影響はない）
- **INSERT だけでなく UPDATE にも課す理由**: 進捗API（`/api/progress`）は upsert（`onConflict: user_id,content_id`）で、既存行がある場合は UPDATE 経路を通る。INSERT のみに条件を課すと2回目以降の更新がすり抜けるため、UPDATE にも同じ条件が必要。これにより、お試し公開フラグを後から `false` に戻したコンテンツの進捗も書き換えられなくなる

**合格判定対象の完了（#367）**: RLS は本人が `is_completed` を立てられるため、BEFORE INSERT/UPDATE トリガー `enforce_user_progress_review_pass()` が追加の制約になる。対象は `learning_content_requires_review_pass()`（演習かつ `grading_rubric IS NOT NULL` かつ URL のみでない。空の墓石も含む。NULL と URL のみは false）。空配列で合格できないことは `content_review_pass_unachievable()` が真偽値だけ返す。`is_completed` が true になる操作で、`NEW.user_id` の提出に合格レビューが無ければ `42501`。すでに true の行の他列更新は判定しない。対象を未完了に戻す、または完了行を別コンテンツへ移す更新も拒否する。関数は `SECURITY DEFINER`・`search_path = public`。`learning_content_requires_review_pass()` は API ロールから EXECUTE できない。`enforce_user_progress_review_pass()` は `anon` から EXECUTE できない（受講生の書き込みがトリガーを起動できるよう `authenticated` は残す）。進捗 API・証明書判定は RPC `content_requires_review_pass(p_content_id)` / `content_review_pass_unachievable(p_content_id)`（`authenticated` / `service_role`。不可視は false）で同じ真偽値を読む。**演習コンテンツ詳細ページ**は往復削減のため RPC `get_exercise_review_pass_state(p_content_id)`（`SECURITY INVOKER`。#502）を 1 回呼び、`{ requires_pass, pass_unachievable, has_passing_review }` を得る（採点基準・模範回答の本文は返さない。前2値は既存 DEFINER ヘルパー経由、合格有無は呼び出し元 RLS 下の `submissions` / `ai_reviews`）。既存の 2 RPC は残す。EXECUTE は `authenticated` / `service_role` のみ（`PUBLIC, anon` を REVOKE）。既存の RLS ポリシーは維持する。

### 6.3 submissions

| 操作 | 対象 | 条件 |
|:--|:--|:--|
| SELECT | 本人 / admin・maintainer（全件） | 本人または admin・maintainer |
| INSERT | 本人（かつ可視コンテンツのみ） | `user_id` が自身のユーザーIDと一致 **かつ** 対象 `content_id` が自身に可視であること（EXISTS 条件、6.2 と同じパターン） |

提出物は作成後に受講生が更新・削除することはないため、UPDATE / DELETE のポリシーは定義していない。したがって EXISTS 条件は INSERT のみでよい（進捗のように upsert で UPDATE 経路を通ることがない）。EXISTS は親階層を見ないため、提出APIもアプリ層の `isContentVisible()` で親階層まで判定すること（6.2 と同じ注意）。

### 6.4 ai_reviews

SELECT のみ: 自分の提出（`submissions.user_id` が自身）に紐づくレビュー、または admin・maintainer（全件）。INSERT / UPDATE のRLSポリシーは定義していない。レビューの作成・更新は AIレビューAPI（`/api/ai-review`）がサーバー側で Service Role キーを用いて行い、RLSをバイパスする。

### 6.5 users

| 操作 | 対象 |
|:--|:--|
| SELECT | 本人（未削除のみ）/ admin（全件）。**maintainer は不可**（#414） |
| INSERT | 本人（`auth_id = auth.uid()`） |
| UPDATE | admin のみ |

初回ログイン時のレコード作成（INSERT）は本人の `auth_id` に限定される。ユーザーの承認・却下・ロール変更（UPDATE）は admin のみ可能。maintainer には `users` の SELECT を付けない（メール等の個人情報を直接読めないようにする。#414）。RLS は行単位のため「`display_name` だけ読めて `email` は読めない」はポリシーだけでは書けない。管理画面で他ユーザーの表示名が必要な経路は service_role で取得し、select する列にメールを含めない（[機能設計書](./specification.md)6.2節・#416）。管理ダッシュボードの受講生数も service_role で数える（maintainer の JWT では `users` を数えられないため）。admin は従来どおり `users` を直接読む。受講生進捗（`/manage/students`）は admin のみ（同 6.2節）。未使用の `security_invoker = false` ビューは Security Advisor（`0010_security_definer_view`）の警告になるため置かない。

本人による `onboarding_completed_at` の更新は、API Route（`POST /api/onboarding/complete`）が service_role 経由で行い、RLS では許可しない（`role` / `status` の自己書き換えを防ぐため）。`email_opt_out_at` も同様に、配信停止ルート（`/api/email/unsubscribe`。署名付きリンクでログイン不要）と、設定画面の API（`PATCH /api/settings/email`。`getServerAuth()` で特定した本人の行だけを更新する）が service_role 経由で記録する。`display_name` も同様に、設定画面の API（`PATCH /api/settings/profile`。`getServerAuth()` で特定した本人の行のこの列だけ）が service_role 経由で更新する。`notification_email` と確認待ちの3列も同様に、設定画面の API と確認ルート（`/api/settings/notification-email`。変更依頼・解除・取り消しは `getServerAuth()` の本人の行だけ。確認の確定はトークンのハッシュが指す行だけ）が service_role 経由で更新する。受講者の UPDATE ポリシーは足さない。`email` は書かない。

### 6.6 stripe_subscriptions

SELECT のみ: 本人 / admin（全件。maintainer は不可）。INSERT / UPDATE / DELETE のポリシーは定義していない。昇格・降格を伴う書き込みはアプリの認可判定と密結合しているため、Webhook（`/api/stripe/webhook`）・successページ（`/upgrade/success`）・Checkout作成API（`/api/stripe/checkout` の処理権claim/release）から service_role 経由でのみ行う。

### 6.7 stripe_events

RLSは有効化しているが、ポリシーは一切定義していない（service_role専用。`authenticated` ロールでは SELECT を含め一切のアクセスができない）。

### 6.8 storage.objects（thumbnails / slides / content-images バケット）

テーマのサムネイルを保存する `thumbnails` と、Markdown 埋め込み画像の `content-images`（#376）は公開バケット（`public = true`）のため参照は制限しない。`content-images` は `file_size_limit = 5MiB`、`allowed_mime_types = png/jpeg/webp/gif`。キーは、コンテンツの画像が `content-{contentId}/<ランダムID>.{ext}`、お知らせの画像（#682）が `announcements/<UUID>.{ext}`。スライドPDFを保存する `slides` は**非公開バケット**（`public = false`）で、参照はコンテンツの可視性に連動させる。書き込み系（INSERT / UPDATE / DELETE）は各バケットともコンテンツ管理者（admin / maintainer）に限定し、操作ごとに1本のポリシーへ統合している（`multiple_permissive_policies` 対策）。`get_user_role()` は `(select ...)` で包む。

`slides` の SELECT ポリシーは、admin / maintainer はロールで無条件に許可（未公開プレビューのため。[機能設計書](./specification.md)2.12節）、それ以外は「`learning_contents.pdf_url = storage.objects.name` の行が存在し、そのフェーズ・テーマを含む3階層すべてが `is_published = true AND is_deleted = false`」の場合のみ許可する（`learning_contents → learning_phases → learning_themes` を JOIN）。

- `EXISTS` サブクエリには呼び出しユーザーの RLS が適用されるため、`learning_contents` の SELECT ポリシー（`is_published` / `is_deleted` / `status` / `is_open_to_trial`）がコンテンツ行の可視範囲として効く。加えて phase / theme への JOIN で、**member / お試しユーザー**に対してはアプリ層の `isContentVisible()` と同じ3階層条件にする（#216 方針A: Storage 側のみ拡張し、`learning_contents` の SELECT RLS 自体は親階層を見ないまま。方針Bを採らない理由は、お試しユーザー向けの階層骨格表示と `user_progress` / `submissions` の書き込み RLS まで波及するため）。`isContentVisible()` 自体はロール非依存のフェイルクローズなので、admin / maintainer が未公開階層・orphan を見る場合はポリシーと `isContentVisible()` の真理値は一致しない
- member / お試しでは、可視コンテンツが存在する場合だけ署名付きURLの発行（`createSignedUrl()`）やダウンロードが許可され、お試しユーザーがロック済みスライドのキーを推測しても取得できない。この等値比較のため、`pdf_url` にはオブジェクトキー以外（公開URL等）を保存してはならない
- `anon` 向けのポリシーは無く、未認証のデモ画面はサーバー側で service_role によりお試し公開スライドのみ署名する（[機能設計書](./specification.md)3.2）
- `learning_contents` の SELECT ポリシーは引き続きコンテンツ行自身の `is_published` / `is_deleted` しか見ない。進捗・提出・AIレビューAPIの可視性はアプリ層の `isContentVisible()` が親階層まで補う（6.2 / 6.3 の EXISTS もコンテンツ行の可視性に委譲するだけなので、親階層判定を省いてはならない）
- アップロード・削除APIは `createAdminSupabaseClient()` を使うため、`SUPABASE_SERVICE_ROLE_KEY` が必須である（未設定時は throw。通常クライアントへの暗黙フォールバックはしない）。キー設定時は RLS をバイパスし、Storage の RLS ポリシーは、呼び出し側が通常クライアントを明示的に選んだ経路に対する防御層として機能する

### 6.9 email_logs / 6.10 cron_locks

いずれもRLSは有効化しているが、ポリシーは一切定義していない（service_role専用。`stripe_events` と同じ）。受講生・管理画面からは参照せず、`authenticated` ロールでは SELECT を含め一切のアクセスができない。`cron_locks` は Cron ルートからのみ読み書きする。

### 6.24 ops_alert_throttles

RLS は有効化し、ポリシーは定義しない（service_role 専用）。`anon` / `authenticated` からはテーブルの全権限を REVOKE し、`claim_ops_alert()` の EXECUTE も service_role だけに付ける。

### 6.13 email_kind_settings / email_settings

| 操作 | 対象 | 条件 |
|:--|:--|:--|
| SELECT | admin | `(select get_user_role()) = 'admin'` |
| UPDATE | admin | 同上（USING / WITH CHECK とも） |

同一操作のポリシーは1本にまとめ、`get_user_role()` は `(select ...)` で包む。INSERT / DELETE のポリシーは定義しない（行はマイグレーションで投入し、消さない）。maintainer には開放しない。Cron（`runEmailDigest()`）とメール送信（`deliverToUser()`）は service_role で読む（RLS をバイパスする）。

### 6.20 ai_review_settings

| 操作 | 対象 | 条件 |
|:--|:--|:--|
| SELECT | 認証済み全員 | `true`（受講生の画面に上限を表示するため。機微な値ではない） |
| UPDATE | admin | `(select get_user_role()) = 'admin'`（USING / WITH CHECK とも） |

INSERT / DELETE のポリシーは定義しない（行はマイグレーションで投入し、消さない）。maintainer には開放しない。`claim_ai_review()` を呼ぶ前の読み出しは service_role で行い、**キャッシュしない**（コスト上限は常に最新。`fetchAIReviewLimits()`）。ホーム・コンテンツ詳細・`/upgrade` の表示用だけ `fetchCurrentAIReviewLimits()` が `unstable_cache`（約 60 秒・タグ `ai-review-limits`）する（#502）。管理画面の `PUT /api/admin/ai-review-settings` 成功後に `revalidateTag` で即時無効化する。読めない・範囲外のときは `AI_REVIEW_LIMITS` へ戻す。

### 6.21 ai_chat_usage / ai_chat_settings / ai_chat_saved_notes

| テーブル | 操作 | 対象 | 条件 |
|:--|:--|:--|:--|
| `ai_chat_usage` | SELECT | 本人・admin | `user_id = (select get_user_id()) OR (select get_user_role()) = 'admin'`（本人は残り回数の表示、admin は費用の集計） |
| `ai_chat_settings` | SELECT | 認証済み全員 | `true`（機微な値ではない） |
| `ai_chat_settings` | UPDATE | admin | `(select get_user_role()) = 'admin'`（USING / WITH CHECK とも） |
| `ai_chat_saved_notes` | SELECT / DELETE | 本人のみ | `user_id = (select get_user_id())` |
| `ai_chat_saved_notes` | UPDATE | 本人のみ | `user_id = (select get_user_id())`（USING / WITH CHECK。列は `memo` だけ GRANT） |
| `ai_chat_saved_notes` | INSERT | 本人のみ | `user_id = (select get_user_id()) AND EXISTS (SELECT 1 FROM learning_contents lc WHERE lc.id = content_id)`（可視性は `learning_contents` の SELECT RLS に委ねる。お試しはお試し公開のコンテンツだけ） |

`ai_chat_usage` の INSERT / UPDATE / DELETE は `authenticated` から REVOKE し、書き込みは `claim_ai_chat()`（service_role のみ EXECUTE。ユーザー単位の advisory lock の中で、回答待ちの `pending` 行があれば `busy`、無ければ数えて INSERT）と API の service_role だけにする。`ai_chat_settings` の INSERT / DELETE も REVOKE する。`ai_chat_saved_notes` の UPDATE は REVOKE したうえで `memo` 列だけを GRANT する（#607）。**admin / maintainer も他人の保存した回答は読めない**。定義は `20261117090000_add_ai_chat.sql`。

### 6.23 learner_notes

| 操作 | 対象 | 条件 |
|:--|:--|:--|
| SELECT / DELETE | 本人のみ | `user_id = (select get_user_id())` |
| INSERT | 本人のみ | `user_id = (select get_user_id())` かつ、`theme_id` があれば `learning_themes` に、`content_id` があれば `learning_contents`（`learning_phases` 経由でその `theme_id` に属する）に EXISTS（可視性は各テーブルの SELECT RLS に委ねる。お試しはお試し公開のコンテンツだけ） |
| UPDATE | 本人のみ | `user_id = (select get_user_id())`（USING / WITH CHECK とも）。列は `title` / `body` だけ GRANT |

**admin / maintainer も他人のメモは読めない**。

### 6.22 playground_templates

| 操作 | 対象 | 条件 |
|:--|:--|:--|
| SELECT | 受講者（公開中だけ） / admin・maintainer（全件） | `(is_published = true AND (select get_user_status()) IN ('active', 'trial')) OR (select get_user_role()) IN ('admin', 'maintainer')` |
| INSERT / UPDATE / DELETE | admin・maintainer | ロールが admin・maintainer |

却下ユーザーは `get_user_status()` が `rejected` で、ロールも NULL のため何も見えない。admin / maintainer が非公開のひな形を読めるのは、配る前にリンクで確かめるため（画面に「非公開」と出す）。定義は `20261118090000_add_playground_templates.sql`。

### 6.11 announcements

| 操作 | 対象 | 条件 |
|:--|:--|:--|
| SELECT | 対象の受講生 / admin・maintainer（全件） | 公開済み（`published_at IS NOT NULL`）・未削除で、`get_user_status()` が `target_statuses` に含まれ、`target_membership_types` が NULL または `get_user_membership_type()` が含まれる。または admin・maintainer |
| INSERT / UPDATE / DELETE | admin・maintainer | ロールが admin・maintainer |

却下ユーザーは `get_user_status()` が `rejected`（対象ステータスに含められない）で、`get_user_role()` が NULL のため、どのお知らせも見えない。admin / maintainer は管理画面のため全件を読めるので、受講生向け画面はアプリ層でも同じ条件で絞る（[機能設計書](./specification.md)11.2節の二層防御）。メールの一斉送信の抽出は Cron の service_role で行う。

### 6.12 announcement_reads

SELECT は本人のみ。INSERT は本人かつ、`announcements` の SELECT ポリシーが適用される `EXISTS` により自分に見える（公開済み・未削除の）お知らせに限る。UPDATE / DELETE のポリシーは定義していない（既読は取り消さない）。

### 6.14 email_templates / email_test_sends

`email_templates` は SELECT / INSERT / UPDATE / DELETE とも admin のみ（条件は `(select get_user_role()) = 'admin'`。INSERT は WITH CHECK、UPDATE は USING / WITH CHECK）。同一操作のポリシーは1本にまとめる。maintainer には開放しない。メール送信（`deliverToUser()`・`runEmailDigest()`）は service_role で読む（RLS をバイパスする）。`email_test_sends` は RLS を有効にしポリシーを定義しない（service_role 専用。`email_logs` と同じ）。

### 6.16 certificates

| 操作 | 対象 | 条件 |
|:--|:--|:--|
| SELECT | 本人 / admin・maintainer | `user_id = (select get_user_id())` または `(select get_user_role()) IN ('admin', 'maintainer')`（OR で1本） |

INSERT / UPDATE / DELETE のポリシーは定義しない（受講生・管理者のセッションからは書き込めない。発行は service_role のみ）。`get_user_xxx()` は `(select ...)` で包み、同一操作のポリシーは1本にまとめる。却下ユーザーは `get_user_id()` / `get_user_role()` が NULL のため読めない。`/certificates/[id]` は RLS に加えてアプリ層で `user_id` を本人に絞り、admin / maintainer でも他人の修了証ページは開けない（[機能設計書](./specification.md)13.3節）。

### 6.19 review_notes

| 操作 | 対象 | 条件 |
|:--|:--|:--|
| SELECT | 本人のみ | `user_id = (select get_user_id())` |
| INSERT | 本人のみ | `user_id = (select get_user_id())`（WITH CHECK） |
| UPDATE | 本人のみ | USING / WITH CHECK とも `user_id = (select get_user_id())` |
| DELETE | 本人のみ | `user_id = (select get_user_id())` |

各操作 1 本。**admin / maintainer も他人のメモは読めない**（本人の学習記録のため）。`content_id` の可視性は `learning_contents` の SELECT RLS に委ね、アプリ層でも `isContentVisible()` で確認する（提出 API と同じ二層）。定義は `20261015012000_add_review_notes.sql`。

### 6.15 get_weekly_funnel

`/manage` の週次ファネル（[機能設計書](./specification.md)6.3節・12章）。`get_weekly_funnel(weeks integer DEFAULT 8)` は `SECURITY INVOKER` のプレーン SQL 関数（`SECURITY DEFINER` にしない）。`REVOKE EXECUTE FROM PUBLIC, anon, authenticated` / `GRANT TO service_role` のみ（`claim_email_test_send` と同じ。`20261012133635_revoke_weekly_funnel_from_authenticated.sql`）。週境界は JST の月曜始まり（`timezone('Asia/Tokyo', timestamptz)` の後に `date_trunc('week')`）。`upgraded` は `became_active_at`（初めて `active` になった時刻。`created_at` は `checkout_pending` の処理権なので使わない。`past_due` は `active` の証拠ではないので埋めない）、`ended` は `became_active_at` がある行の `became_terminal_at`（有料化のあと初めて終端になった時刻。後続の `updated_at` では動かさない。未課金の終端は含めない）。どちらも再契約の UPDATE で消さない。列の定義は機能設計書 6.3節とマイグレーションのヘッダが同じ内容。`weeks` は 1〜104 に丸める。トリガー関数 `stamp_stripe_subscription_funnel_times()` は `BEFORE INSERT OR UPDATE` でこの2列の初回だけを埋め、`PUBLIC` / `anon` / `authenticated` から EXECUTE できない。

アプリの呼び出しは `fetchWeeklyFunnel()` に限る。admin / maintainer（`checkContentPermissions()`）を確認したあと service_role で実行する。`stripe_subscriptions` の SELECT は本人か admin だけなので、maintainer のセッションのまま INVOKER で呼ぶと有料化・解約が過少になる。ポリシーは広げず、集計だけ service_role に寄せる。`authenticated` には EXECUTE が無いので、member の REST 直呼びは権限エラーになる。`weeks` の 1〜104 クランプは、service_role 経由でも `generate_series` が無制限にならない防御として残す。関数を DROP して作り直すと、Supabase の public の既定権限で `anon` / `authenticated` に EXECUTE が戻る（`CREATE OR REPLACE` は ACL を保つ）。再作成する migration では同じ REVOKE を繰り返す。権限の期待値は CI の pgTAP（`supabase/tests/database/function_privileges.test.sql`、`docs/testing.md` 4.3）が実DBで検証する。`20261004050556` のヘッダ「authenticated に GRANT するためクランプする」は適用当時の理由で、現行の権限ではない（適用済み SQL は書き換えない）。

### 6.17 quiz_questions とクイズ RPC

`quiz_questions` は RLS を有効にし、ポリシーは admin・maintainer の全操作（`FOR ALL`。`(select get_user_role()) IN ('admin', 'maintainer')`）の1本だけ。member / お試しユーザーは直接 SELECT できない（正解・模範解答・解説を回答前に読ませない）。受講者には次の RPC だけを通す。

| 関数 | 権限 | 内容 |
|:--|:--|:--|
| `get_quiz_questions(p_content_id)` | `authenticated` / `service_role` | 出題用の列（`id, display_order, question_type, question, choices, hint, revision`）。正解・模範解答・解説は返さない。`revision` は形式・設問文・選択肢のハッシュ（`quiz_question_revision()`） |
| `grade_quiz_answers(p_content_id, p_answers)` | `authenticated` / `service_role` | 全設問に回答している（選択式は1つ以上選択、入力式は空白以外）ときだけ、設問ごとの `is_correct`（入力式は NULL）・`correct_choices`・`model_answer`・`explanation` を返す。1問でも未回答、回答の数が設問の数と違う（削除された設問への回答を黙って捨てて部分採点しないため）、各回答の `revision` が現在の設問と違う（ページを開いた後に設問の中身が差し替わった。id を保つ置換では id だけで検出できず、古い設問への答えを新しい設問の正解と比べてしまうため）、または同じ `question_id` が重複していれば0行。これは「回答を送る前に正解を表示しない」ための形式上の条件で、ダミーの回答を送れば正解・解説は得られる（回答内容を保存しないため、それ以上は守らない）。選択の重複・範囲外は不正解 |
| `quiz_content_visible_to_caller(p_content_id)` | なし（上の2関数の内部用。`content_visible_to_caller(p_content_id, 'quiz')` を呼ぶだけの薄い関数） | `content_type = 'quiz'` かつ未削除で、admin・maintainer（未公開プレビュー。[機能設計書](./specification.md)2.12）か、3階層すべて公開・未削除で `active`、またはお試しで `is_open_to_trial = true`。`learning_contents` の SELECT RLS と `isContentVisible()` を合わせた条件 |
| `quiz_question_revision(p_question_type, p_question, p_choices)` | なし（内部用） | 上記の `revision` を計算する。正解・解説だけの修正では変わらない |
| `replace_quiz_questions(p_content_id, p_questions)` | `service_role` のみ | 管理画面の保存。1トランザクションで、配列の順を `display_order` にして同じ位置の行は UPDATE（id を保つ。回答中の受講者の `question_id` を無効にしない）、増えた分を INSERT、減った分を DELETE する |

前の3つは `SECURITY DEFINER`・`SET search_path = public`（5.2の例外）。未認証の `/demo` は service_role で読むが、`quiz_questions` は読まない（クイズはログイン後に解答する旨だけを表示する）。

### 6.18 模範回答（reference_answer）の読み取り

`learning_contents.reference_answer` は受講生の列権限（6.1）から外し、REST で直接 select できない。受講生向けの読み取りは RPC `get_exercise_reference_answer(p_content_id)` だけで、AIレビュー API は採点基準と同じ service_role の絞り込み読み（`is_published = true AND is_deleted = false`）で取る。管理画面（`/api/manage/contents/*`）は service_role で読む。

| 関数 | 権限 | 内容 |
|:--|:--|:--|
| `get_exercise_reference_answer(p_content_id)` | `authenticated` / `service_role` | `content_type = 'exercise'` かつ未削除で、admin・maintainer（未公開プレビュー。提出は不要）か、3階層すべて公開・未削除で `active`、またはお試し公開（`is_open_to_trial`）の `trial` が、そのコンテンツに1件以上提出しているときだけ模範回答を1行返す。それ以外（提出なし・未公開・論理削除・お試し非公開・模範回答が NULL）は0行 |

可視性の判定は、クイズと共通の内部関数 `content_visible_to_caller(p_content_id, p_content_type)`（API ロールには EXECUTE を与えない）に一本化している。RLS の可視条件を変えるときはこの1か所を直す。`SECURITY DEFINER`・`SET search_path = public`（5.2の例外）。`CREATE OR REPLACE` は ACL を保つが、DROP して作り直すと EXECUTE が `PUBLIC` に戻る点は6.17と同じ。`anon` / `PUBLIC` は REVOKE する。

---

## 7. マイグレーション管理

マイグレーションファイルは `supabase/migrations/` 直下にフラットに配置する（サブディレクトリは作らない）。Supabase CLI の `migration list` / `db push` は直下の `.sql` のみを走査し、サブディレクトリを再帰的にスキャンしないため（#149）。

ファイル名は `<14桁タイムスタンプ>_<説明>.sql` とし、タイムスタンプがCLIの管理するバージョン識別子（適用順）になる（`supabase migration new <説明>` の標準形式）。新規追加時は `date -u +%Y%m%d%H%M%S` 相当の現在時刻を使う。区分はディレクトリではなく説明文（RLSは `_policies`、シードは `seed_<コーススラッグ>_` 接頭辞）で表現する。個々のファイルの内容は各ファイルのヘッダコメントとファイル名を参照する（一覧を本書に転記しない）。

**既存ファイルに関する注意**:

- `20260521000000_seed_gas_advanced_course_structure.sql` と `20260613000000_seed_gas_practical_theme.sql` のタイムスタンプは、後続シードよりフレッシュ環境での適用順を前にするため意図的に選んだ過去日付で、実際の適用日時ではない。適用済みの後続バージョンより小さいため、素の `db push` は拒否され `--include-all` が必要になる
- `20260412010002_seed_gas_course_structure.sql` は `WHERE name = 'GAS学習'` の get-or-create のため、リネーム後の環境で再実行するとテーマ・フェーズが重複作成される。適用済みマイグレーションを再実行しない
- `20260614080707_seed_gas_practical_course_structure.sql` はリモートの `schema_migrations.statements` と意図的に内容が異なる（フレッシュ環境向けの修正済み内容）。`migration fetch` 等で上書きしない。既に旧内容で適用済みの環境への修正は `20260906090000_move_gas_practical_gemini_week.sql` が担う
- 適用済みファイルは書き換えず、修正は新規ファイルで行う（例: `pdf_url` の検証強化は `20260917011152`、空文字の正規化は `20260926000000` で追加）

### 7.1 マイグレーション追加後の運用

本番への適用は、リリース時に `bunx supabase migration list --remote=<本番DB URL>` で未適用分（`Remote` が空の行）だけであることを確認したうえで `bunx supabase db push --remote=<本番DB URL>` で行う（詳細は Wiki の [本番環境リリース手順](https://github.com/Singuralitylabs/sinlab-study/wiki/本番環境リリース手順) Step 3）。SQL Editor で手動適用すると履歴に記録されず、次回の `db push` で再実行されるため行わないこと。

Docker上のローカルSupabaseスタック（`supabase/config.toml`）は CI の権限テスト（`docs/testing.md`）用で、シードデータはない。そのため動作確認は `.env.local` がリンクしている開発用プロジェクトに対して行う。**Supabase CLI v3 は `db push` / `migration list` などを対象省略時にローカルスタックへ向けるため、リモートには必ず `--remote`（リンク先）か `--remote=<ref|DB URL>` を付ける。** ホスト側を変更するコマンドは確認が入り、既定の答えは No。

1. `bunx supabase migration new <説明>` でファイルを作成し、内容を実装する。
2. `bunx supabase db push --remote` で開発用プロジェクトに適用し、アプリを動かして動作確認する。
3. **`bun run db:types` はリンク先プロジェクトのリモートスキーマから型を生成するため、必ず上記の `db push` の後に実行する**（`db push` 前に実行しても新しいカラム等は反映されない）。生成物（`app/types/lib/database.types.ts`）もコミットする。
4. 対応する Issue / PR にマイグレーションファイルをひも付けてレビューを受ける。

カラム削除・リネーム・型変更、既存行の値を書き換えるデータ移行、Storageバケット・ポリシーの変更など既存データに影響する破壊的変更を含む場合は、本番反映前に Wiki の [本番環境リリース手順](https://github.com/Singuralitylabs/sinlab-study/wiki/本番環境リリース手順)（Step 3 にDBマイグレーション、補足A に後方互換でないマイグレーションの判断、補足B にロールバック方針を記載）に従うこと。

---

## 8. 設計上の補足事項

### 8.1 論理削除
- コンテンツ系テーブル・`users` は `is_deleted` フラグによる論理削除を採用し、物理削除は行わずデータの追跡性を維持する
- RLSポリシーおよびアプリ側のクエリで `is_deleted = false` をフィルタ条件に含める

### 8.2 公開制御
- `is_published` により公開/非公開を制御する。受講生には公開済みのみ表示され（準備中テーマの見出しとフェーズの名前・説明は例外。3.1節）、管理者（admin / maintainer）は非公開を含め全件閲覧できる
- `learning_contents` はさらに `is_open_to_trial` を持ち、2つのフラグは AND で効く（`is_open_to_trial = true` でも `is_published = false` なら誰にも公開されない）

### 8.3 カスケード削除
- 外部キーは `ON DELETE CASCADE`。実運用では論理削除を使用するため、通常はカスケード物理削除は発生しない

### 8.4 進捗管理のupsertパターン
- `user_progress` は `(user_id, content_id)` の UNIQUE 制約と `ON CONFLICT` の upsert で完了/未完了をトグルする（初回は INSERT、再操作は UPDATE 経路）
- 2回目以降が UPDATE 経路を通るため、書き込み制限を追加する際は INSERT だけでなく UPDATE ポリシーにも同じ条件を課す必要がある（6.2参照）
