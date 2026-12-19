import type { AIReviewLimits } from "@/app/constants/gemini";
import { USER_STATUS } from "@/app/constants/user";
import type { UserStatusType } from "@/app/types";

export type WelcomeDialogStep = {
  id: string;
  title: string;
  body: string;
  trialOnly: boolean;
  /** When true, mention the /upgrade link only if Stripe is enabled. */
  showsUpgradeLink: boolean;
  /**
   * When true, the step lists the themes to start from. Kept last: learners who closed the dialog
   * on a plain home page did not open anything, so the dialog ends on a concrete place to go.
   */
  choosesTheme: boolean;
};

/** Checklist item key; shared as a type to avoid duplicating literals in page.tsx. */
export type GettingStartedStepKey = "complete-content" | "submit-exercise" | "receive-ai-review";

export type GettingStartedStep = {
  key: GettingStartedStepKey;
  label: string;
  description: string;
};

export function buildWelcomeDialogSteps(limits: AIReviewLimits): readonly WelcomeDialogStep[] {
  return [
    {
      id: "welcome",
      title: "ようこそ",
      body: "「AIと学ぶ実践Web技術講座」の学習サイトへようこそ。学習コンテンツはテーマ → フェーズ → コンテンツの3階層で構成されています。",
      trialOnly: false,
      showsUpgradeLink: false,
      choosesTheme: false,
    },
    {
      id: "how-to-learn",
      title: "学習の進め方",
      body: `動画・テキスト・スライドを見たら「完了」ボタンで進捗を記録します。演習はコードを提出でき（課題によってはURLでも提出できます）、提出後にAIレビューを受けられます（お試しは${limits.trial.perContentLifetime}回、有料会員は1課題につき1日${limits.active.perContentPerDay}回、全課題の合計で1日${limits.active.perDay}回までです）。`,
      trialOnly: false,
      showsUpgradeLink: false,
      choosesTheme: false,
    },
    {
      id: "plan",
      title: "プランについて",
      body: "無料プランではお試し公開コンテンツのみ閲覧・提出でき、鍵アイコンのコンテンツは本登録後に閲覧できます。本登録は管理者による承認、またはプランのアップグレードで行います。",
      trialOnly: true,
      showsUpgradeLink: true,
      choosesTheme: false,
    },
    {
      id: "help",
      title: "困ったときは",
      body: "不明点がある場合は、管理者にお問い合わせください。",
      trialOnly: false,
      showsUpgradeLink: false,
      choosesTheme: false,
    },
    {
      id: "choose-theme",
      title: "どのテーマから始めますか",
      body: "気になるテーマを選ぶと、そのテーマの最初のコンテンツが開きます。ほかのテーマは、あとから「学習コンテンツ」で選べます。",
      trialOnly: false,
      showsUpgradeLink: false,
      choosesTheme: true,
    },
  ];
}

/**
 * @param options.hasThemeChoices false drops the theme step (no visible content to start from), so
 *   the dialog never ends on an empty list.
 */
export function getWelcomeStepsForStatus(
  status: UserStatusType | null,
  limits: AIReviewLimits,
  options: { hasThemeChoices: boolean } = { hasThemeChoices: false }
): WelcomeDialogStep[] {
  return buildWelcomeDialogSteps(limits).filter(
    (step) =>
      (status === USER_STATUS.TRIAL || !step.trialOnly) &&
      (options.hasThemeChoices || !step.choosesTheme)
  );
}

export const GETTING_STARTED_STEPS: readonly GettingStartedStep[] = [
  {
    key: "complete-content",
    label: "学習コンテンツを1つ完了する",
    description: "動画・テキスト・スライドを見て「完了」ボタンで進捗を記録しましょう。",
  },
  {
    key: "submit-exercise",
    label: "演習課題を提出する",
    description: "演習コンテンツからコードを提出しましょう。",
  },
  {
    key: "receive-ai-review",
    label: "AIレビューを受ける",
    description: "提出後にAIレビューを受けてフィードバックを確認しましょう。",
  },
];
