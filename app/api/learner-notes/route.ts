import { NextResponse } from "next/server";
import { LEARNER_NOTES_MAX_PER_USER } from "@/app/constants/review-list";
import { fetchReviewListContentOrder } from "@/app/services/api/review-list-server";
import {
  LearnerNoteCreateSchema,
  LearnerNoteDeleteSchema,
  LearnerNoteUpdateSchema,
  validateRequest,
} from "@/app/services/api/schemas";
import { createServerSupabaseClient } from "@/app/services/api/supabase-server";
import { requireLearnerApi } from "@/app/services/auth/admin-guard";

const NOTE_COLUMNS = "id, theme_id, content_id, title, body, created_at, updated_at";

/**
 * Adds one of the learner's own notes. The target must be in the same visible tree the review list
 * shows, so a note never lands somewhere the list would hide it. RLS repeats the check.
 */
export async function POST(request: Request) {
  try {
    const validation = await validateRequest(request, LearnerNoteCreateSchema);
    if (!validation.success) {
      return validation.response;
    }
    const { themeId, contentId, title, body } = validation.data;

    const guard = await requireLearnerApi();
    if (guard.response) {
      return guard.response;
    }
    const { userId } = guard.auth;

    if (themeId !== null) {
      const { metas, error } = await fetchReviewListContentOrder();
      if (error) {
        return NextResponse.json({ error: "保存に失敗しました" }, { status: 500 });
      }
      const visible =
        contentId === null
          ? [...metas.values()].some((meta) => meta.themeId === themeId)
          : metas.get(contentId)?.themeId === themeId;
      if (!visible) {
        return NextResponse.json(
          { error: "対象のコンテンツにアクセスできません" },
          { status: 403 }
        );
      }
    }

    const supabase = await createServerSupabaseClient();
    // Not atomic with the insert: two saves at the same moment can pass at 299 and end at 301.
    // The cap only keeps the list readable, so that is acceptable.
    const { count, error: countError } = await supabase
      .from("learner_notes")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId);
    if (countError) {
      console.error("自分のメモの件数取得エラー:", countError.message);
      return NextResponse.json({ error: "保存に失敗しました" }, { status: 500 });
    }
    if ((count ?? 0) >= LEARNER_NOTES_MAX_PER_USER) {
      return NextResponse.json(
        {
          error: `自分のメモは ${LEARNER_NOTES_MAX_PER_USER} 件まで残せます。復習リストの「自分のメモ」から古いものを消してください`,
        },
        { status: 409 }
      );
    }

    const { data, error } = await supabase
      .from("learner_notes")
      .insert({ user_id: userId, theme_id: themeId, content_id: contentId, title, body })
      .select(NOTE_COLUMNS)
      .single();
    if (error) {
      console.error("自分のメモの保存エラー:", error.message);
      return NextResponse.json({ error: "保存に失敗しました" }, { status: 500 });
    }
    return NextResponse.json({ note: data });
  } catch (error) {
    console.error("自分のメモ保存APIエラー:", error);
    return NextResponse.json({ error: "内部エラーが発生しました" }, { status: 500 });
  }
}

/** Edits the title and body of one of the caller's notes. */
export async function PATCH(request: Request) {
  try {
    const validation = await validateRequest(request, LearnerNoteUpdateSchema);
    if (!validation.success) {
      return validation.response;
    }
    const { id, title, body } = validation.data;

    const guard = await requireLearnerApi();
    if (guard.response) {
      return guard.response;
    }
    const { userId } = guard.auth;

    const supabase = await createServerSupabaseClient();
    const { data, error } = await supabase
      .from("learner_notes")
      .update({ title, body })
      .eq("id", id)
      .eq("user_id", userId)
      .select(NOTE_COLUMNS);
    if (error) {
      console.error("自分のメモの更新エラー:", error.message);
      return NextResponse.json({ error: "保存に失敗しました" }, { status: 500 });
    }
    if ((data?.length ?? 0) === 0) {
      return NextResponse.json({ error: "対象が見つかりません" }, { status: 404 });
    }
    return NextResponse.json({ note: data?.[0] });
  } catch (error) {
    console.error("自分のメモ更新APIエラー:", error);
    return NextResponse.json({ error: "内部エラーが発生しました" }, { status: 500 });
  }
}

/** Deletes one of the caller's notes. */
export async function DELETE(request: Request) {
  try {
    const validation = await validateRequest(request, LearnerNoteDeleteSchema);
    if (!validation.success) {
      return validation.response;
    }
    const { id } = validation.data;

    const guard = await requireLearnerApi();
    if (guard.response) {
      return guard.response;
    }
    const { userId } = guard.auth;

    const supabase = await createServerSupabaseClient();
    const { data, error } = await supabase
      .from("learner_notes")
      .delete()
      .eq("id", id)
      .eq("user_id", userId)
      .select("id");
    if (error) {
      console.error("自分のメモの削除エラー:", error.message);
      return NextResponse.json({ error: "削除に失敗しました" }, { status: 500 });
    }
    if ((data?.length ?? 0) === 0) {
      return NextResponse.json({ error: "対象が見つかりません" }, { status: 404 });
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("自分のメモ削除APIエラー:", error);
    return NextResponse.json({ error: "内部エラーが発生しました" }, { status: 500 });
  }
}
