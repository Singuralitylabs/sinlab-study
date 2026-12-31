import { type NextRequest, NextResponse } from "next/server";
import { CONTENT_IMAGES_BUCKET } from "@/app/constants/storage";
import { USER_STATUS } from "@/app/constants/user";
import { checkContentImageFile } from "@/app/lib/content-image-file";
import {
  buildAnnouncementImageObjectKey,
  buildAnnouncementImageUrl,
  buildContentImageMarkdownRef,
} from "@/app/lib/content-image-key";
import { createAdminSupabaseClient } from "@/app/services/api/supabase-server";
import { checkContentPermissions } from "@/app/services/auth/permissions";
import { getServerAuth } from "@/app/services/auth/server-auth";

/** Works before the announcement is saved, so it takes no announcement id. */
export async function POST(request: NextRequest) {
  try {
    const { user, userId, userStatus, userRole } = await getServerAuth();
    if (!user) {
      return NextResponse.json({ error: "認証が必要です" }, { status: 401 });
    }
    if (!userId || userStatus === USER_STATUS.REJECTED) {
      return NextResponse.json({ error: "アクセスが拒否されています" }, { status: 403 });
    }
    if (!checkContentPermissions(userRole)) {
      return NextResponse.json({ error: "管理権限がありません" }, { status: 403 });
    }

    const file = (await request.formData()).get("file");
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "画像ファイルを選択してください" }, { status: 400 });
    }
    const { extension, error: fileError } = checkContentImageFile(file);
    if (!extension) {
      return NextResponse.json({ error: fileError }, { status: 400 });
    }

    const objectKey = buildAnnouncementImageObjectKey({
      extension,
      randomId: crypto.randomUUID(),
    });
    const supabase = await createAdminSupabaseClient();
    const { error: uploadError } = await supabase.storage
      .from(CONTENT_IMAGES_BUCKET)
      .upload(objectKey, new Uint8Array(await file.arrayBuffer()), {
        contentType: file.type,
        upsert: false,
      });
    if (uploadError) {
      console.error("お知らせ画像アップロードエラー:", uploadError);
      return NextResponse.json({ error: "アップロードに失敗しました" }, { status: 500 });
    }

    return NextResponse.json({
      markdownPath: buildContentImageMarkdownRef(objectKey),
      imageUrl: buildAnnouncementImageUrl(objectKey),
    });
  } catch (error) {
    console.error("お知らせ画像アップロードAPIエラー:", error);
    return NextResponse.json({ error: "内部エラーが発生しました" }, { status: 500 });
  }
}
