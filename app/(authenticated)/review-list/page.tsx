import { redirect } from "next/navigation";
import { PageTitle } from "@/app/components/PageTitle";
import { isAiChatEnabled } from "@/app/constants/ai-chat";
import {
  buildLearnerNotesForUser,
  buildReviewListForUser,
  buildSavedChatNotesForUser,
} from "@/app/services/api/review-list-server";
import { isLearnerRole } from "@/app/services/auth/permissions";
import { getServerAuth } from "@/app/services/auth/server-auth";
import { ReviewListClient, type ReviewListTab } from "./ReviewListClient";
import { ReviewListGuide } from "./ReviewListGuide";

const TABS: readonly ReviewListTab[] = ["ai", "memo", "chat"];

export default async function ReviewListPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  const { userId, userRole } = await getServerAuth();

  if (userId === null || !isLearnerRole(userRole)) {
    redirect("/");
  }

  const { tab } = await searchParams;
  const initialTab = TABS.find((candidate) => candidate === tab) ?? "ai";

  const [{ unovercome, overcome, orphanMemos, themes, error }, saved, learnerNotes] =
    await Promise.all([
      buildReviewListForUser(userId),
      buildSavedChatNotesForUser(userId),
      buildLearnerNotesForUser(userId),
    ]);
  // Saved answers stay visible after the chat is switched off (#569 17.1).
  const savedChatNotes =
    isAiChatEnabled() || saved.notes.length > 0 || saved.error
      ? { notes: saved.notes, loadFailed: saved.error !== null }
      : null;

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <PageTitle
        title="復習リスト"
        description="つまずいたところや覚えておきたいことを、あとで見直すための場所です。"
      />
      <ReviewListGuide />
      {error ? (
        <p className="text-sm text-destructive py-8 text-center">
          復習リストの取得に失敗しました。時間をおいて再読み込みしてください。
        </p>
      ) : (
        <ReviewListClient
          unovercome={unovercome}
          overcome={overcome}
          orphanMemos={orphanMemos}
          learnerNotes={{
            notes: learnerNotes.notes,
            targets: learnerNotes.targets,
            loadFailed: learnerNotes.error !== null,
          }}
          savedChatNotes={savedChatNotes}
          themes={themes}
          initialTab={initialTab}
        />
      )}
    </div>
  );
}
