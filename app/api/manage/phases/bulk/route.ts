import { NextResponse } from "next/server";
import { bulkUpdatePhasesPublished } from "@/app/services/api/admin-server";
import { BulkPhaseUpdateSchema, validateRequest } from "@/app/services/api/schemas";
import { requireContentManagerApi } from "@/app/services/auth/admin-guard";

export async function PATCH(request: Request) {
  try {
    const { response: denied } = await requireContentManagerApi();
    if (denied) {
      return denied;
    }

    const validation = await validateRequest(request, BulkPhaseUpdateSchema);
    if (!validation.success) {
      return validation.response;
    }
    const { ids, action } = validation.data;

    const { error, updated } = await bulkUpdatePhasesPublished(ids, action === "publish");
    if (error) {
      return NextResponse.json({ error: "フェーズの一括更新に失敗しました" }, { status: 500 });
    }

    return NextResponse.json({ success: true, updated });
  } catch (error) {
    console.error("API エラー:", error);
    return NextResponse.json({ error: "内部エラーが発生しました" }, { status: 500 });
  }
}
