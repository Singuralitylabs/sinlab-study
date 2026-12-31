import { describe, expect, it } from "vitest";
import { CODE_LANGUAGES } from "@/app/components/code-editor-utils";
import {
  ALLOWED_SUBMISSION_TYPES,
  CONTENT_TYPES,
  MAX_BULK_CONTENT_IDS,
} from "@/app/constants/content";
import { STARTER_FILES_MAX_TOTAL_LENGTH } from "@/app/constants/gemini";
import {
  DISPLAY_NAME_MAX_LENGTH,
  MEMBERSHIP_TYPES,
  USER_MANAGEMENT_ACTIONS,
  USER_ROLES,
} from "@/app/constants/user";
import { SUBMISSION_FILE_SLOT_MAX_COUNT } from "@/app/lib/submission-file-slots";
import {
  AdminUserActionSchema,
  AiReviewRequestSchema,
  AnnouncementSchema,
  BulkContentUpdateSchema,
  ContentCreateSchema,
  ContentUpdateSchema,
  PhaseCreateSchema,
  PhaseUpdateSchema,
  PositiveIntSchema,
  ProfileUpdateSchema,
  ProgressUpdateSchema,
  SubmissionCreateSchema,
  ThemeCreateSchema,
  ThemeUpdateSchema,
  validateRequest,
} from "@/app/services/api/schemas";

describe("PositiveIntSchema", () => {
  it.each([
    ["未指定", undefined],
    ["文字列", "1"],
    ["0", 0],
    ["負数", -1],
    ["小数", 1.5],
    ["null", null],
  ])("%sは検証エラーになる", (_label, value) => {
    expect(PositiveIntSchema.safeParse(value).success).toBe(false);
  });

  it.each([1, 2, Number.MAX_SAFE_INTEGER])("正の整数 %i は許可される", (value) => {
    expect(PositiveIntSchema.safeParse(value).success).toBe(true);
  });
});

describe("ProgressUpdateSchema", () => {
  it("正常な入力を受理する", () => {
    const result = ProgressUpdateSchema.safeParse({ contentId: 1, isCompleted: true });
    expect(result.success).toBe(true);
  });

  it.each([
    ["未指定", undefined],
    ["文字列", "1"],
    ["0", 0],
    ["負数", -1],
    ["小数", 1.5],
  ])("contentIdが%sの場合は検証エラー", (_label, contentId) => {
    expect(ProgressUpdateSchema.safeParse({ contentId, isCompleted: true }).success).toBe(false);
  });

  it.each([
    ["未指定", undefined],
    ["文字列", "true"],
  ])("isCompletedが%sの場合は検証エラー", (_label, isCompleted) => {
    expect(ProgressUpdateSchema.safeParse({ contentId: 1, isCompleted }).success).toBe(false);
  });
});

describe("SubmissionCreateSchema", () => {
  it("code提出の最小構成を受理する", () => {
    const result = SubmissionCreateSchema.safeParse({
      contentId: 1,
      submissionType: "code",
      codeContent: "console.log(1)",
    });
    expect(result.success).toBe(true);
  });

  it("url提出の最小構成を受理する", () => {
    const result = SubmissionCreateSchema.safeParse({
      contentId: 1,
      submissionType: "url",
      url: "https://example.com",
    });
    expect(result.success).toBe(true);
  });

  it("submissionTypeが許可値以外の場合は検証エラー", () => {
    const result = SubmissionCreateSchema.safeParse({ contentId: 1, submissionType: "file" });
    expect(result.success).toBe(false);
  });

  it("submissionType未指定の場合は検証エラー", () => {
    const result = SubmissionCreateSchema.safeParse({ contentId: 1 });
    expect(result.success).toBe(false);
  });
});

describe("AiReviewRequestSchema", () => {
  it("正の整数のsubmissionIdを受理する", () => {
    expect(AiReviewRequestSchema.safeParse({ submissionId: 1 }).success).toBe(true);
  });

  it.each([undefined, "1", 0, -1, 1.5])("submissionIdが%sの場合は検証エラー", (submissionId) => {
    expect(AiReviewRequestSchema.safeParse({ submissionId }).success).toBe(false);
  });
});

describe("AdminUserActionSchema - 配信停止の管理（#272）", () => {
  it.each(["resume_email", "opt_out_email"])(
    "%s は userId だけで通り、userId が無ければ検証エラー",
    (action) => {
      expect(AdminUserActionSchema.safeParse({ userId: 1, action }).success).toBe(true);
      expect(AdminUserActionSchema.safeParse({ action }).success).toBe(false);
    }
  );
});

describe("AdminUserActionSchema", () => {
  it("approveはmembershipTypeが必須", () => {
    expect(AdminUserActionSchema.safeParse({ userId: 1, action: "approve" }).success).toBe(false);
    expect(
      AdminUserActionSchema.safeParse({
        userId: 1,
        action: "approve",
        membershipType: MEMBERSHIP_TYPES[0],
      }).success
    ).toBe(true);
  });

  it("approveのmembershipTypeが許可値以外なら検証エラー", () => {
    expect(
      AdminUserActionSchema.safeParse({
        userId: 1,
        action: "approve",
        membershipType: "premium",
      }).success
    ).toBe(false);
  });

  it("change_roleはroleが必須", () => {
    expect(AdminUserActionSchema.safeParse({ userId: 1, action: "change_role" }).success).toBe(
      false
    );
    expect(
      AdminUserActionSchema.safeParse({
        userId: 1,
        action: "change_role",
        role: USER_ROLES[0],
      }).success
    ).toBe(true);
  });

  it("change_roleのroleが許可値以外なら検証エラー", () => {
    expect(
      AdminUserActionSchema.safeParse({ userId: 1, action: "change_role", role: "owner" }).success
    ).toBe(false);
  });

  it("rejectは追加項目なしで受理される", () => {
    expect(AdminUserActionSchema.safeParse({ userId: 1, action: "reject" }).success).toBe(true);
  });

  it("change_membershipはmembershipTypeが必須", () => {
    expect(
      AdminUserActionSchema.safeParse({ userId: 1, action: "change_membership" }).success
    ).toBe(false);
  });

  it("actionが許可値以外なら検証エラー", () => {
    expect(AdminUserActionSchema.safeParse({ userId: 1, action: "delete" }).success).toBe(false);
  });

  it("受理するactionはUSER_MANAGEMENT_ACTIONSから導出され、それ以外は含まない", () => {
    const validBodies: Record<string, unknown> = {
      approve: { userId: 1, action: "approve", membershipType: MEMBERSHIP_TYPES[0] },
      reject: { userId: 1, action: "reject" },
      change_role: { userId: 1, action: "change_role", role: USER_ROLES[0] },
      change_membership: {
        userId: 1,
        action: "change_membership",
        membershipType: MEMBERSHIP_TYPES[0],
      },
      resume_email: { userId: 1, action: "resume_email" },
      opt_out_email: { userId: 1, action: "opt_out_email" },
    };

    for (const action of USER_MANAGEMENT_ACTIONS) {
      expect(AdminUserActionSchema.safeParse(validBodies[action]).success).toBe(true);
    }
    expect(Object.keys(validBodies).sort()).toEqual([...USER_MANAGEMENT_ACTIONS].sort());
  });

  it.each([undefined, "1", 0, -1, 1.5])("userIdが%sの場合は検証エラー", (userId) => {
    expect(AdminUserActionSchema.safeParse({ userId, action: "reject" }).success).toBe(false);
  });
});

describe("ThemeCreateSchema / ThemeUpdateSchema", () => {
  it("nameとinsert_after_idが必須", () => {
    expect(ThemeCreateSchema.safeParse({}).success).toBe(false);
    expect(ThemeCreateSchema.safeParse({ name: "" }).success).toBe(false);
    expect(ThemeCreateSchema.safeParse({ name: "テーマ1" }).success).toBe(false);
    expect(ThemeCreateSchema.safeParse({ name: "テーマ1", insert_after_id: null }).success).toBe(
      true
    );
  });

  it("nameは既存の !name チェックと同じ範囲（空文字のみ拒否）で、空白のみの文字列は許容する", () => {
    expect(ThemeCreateSchema.safeParse({ name: "  ", insert_after_id: null }).success).toBe(true);
  });

  it("Updateは全項目が任意で、空オブジェクトも受理する（insert_after_id省略時は表示順を変更しない）", () => {
    const result = ThemeUpdateSchema.safeParse({});
    expect(result.success).toBe(true);
    if (!result.success) throw new Error("unreachable");
    expect(result.data.insert_after_id).toBeUndefined();
  });

  it("Updateはinsert_after_idを任意項目として受け付ける（null・正の整数のいずれも可）", () => {
    expect(ThemeUpdateSchema.safeParse({ insert_after_id: null }).success).toBe(true);
    expect(ThemeUpdateSchema.safeParse({ insert_after_id: 1 }).success).toBe(true);
    expect(ThemeUpdateSchema.safeParse({ insert_after_id: 0 }).success).toBe(false);
  });

  it("Updateでもnameを指定する場合は空文字を許容しない", () => {
    expect(ThemeUpdateSchema.safeParse({ name: "" }).success).toBe(false);
  });

  it("image_urlはnullを許容する", () => {
    expect(
      ThemeCreateSchema.safeParse({ name: "テーマ1", insert_after_id: null, image_url: null })
        .success
    ).toBe(true);
  });

  it("insert_after_idはnullまたは正の整数、0以下・小数・文字列は検証エラー", () => {
    expect(ThemeCreateSchema.safeParse({ name: "テーマ1", insert_after_id: null }).success).toBe(
      true
    );
    expect(ThemeCreateSchema.safeParse({ name: "テーマ1", insert_after_id: 1 }).success).toBe(true);
    expect(ThemeCreateSchema.safeParse({ name: "テーマ1", insert_after_id: 0 }).success).toBe(
      false
    );
    expect(ThemeCreateSchema.safeParse({ name: "テーマ1", insert_after_id: 1.5 }).success).toBe(
      false
    );
    expect(ThemeCreateSchema.safeParse({ name: "テーマ1", insert_after_id: "1" }).success).toBe(
      false
    );
  });

  it("insert_after_id未指定の場合は他の数値項目と同じ日本語メッセージを返す", () => {
    const result = ThemeCreateSchema.safeParse({ name: "テーマ1" });
    expect(result.success).toBe(false);
    if (result.success) throw new Error("unreachable");
    expect(result.error.issues.map((i) => i.message)).toContain("数値で指定してください");
  });
});

describe("PhaseCreateSchema", () => {
  it("theme_id・name・insert_after_idが必須", () => {
    expect(PhaseCreateSchema.safeParse({ name: "フェーズ1", insert_after_id: null }).success).toBe(
      false
    );
    expect(PhaseCreateSchema.safeParse({ theme_id: 1, insert_after_id: null }).success).toBe(false);
    expect(PhaseCreateSchema.safeParse({ theme_id: 1, name: "フェーズ1" }).success).toBe(false);
    expect(
      PhaseCreateSchema.safeParse({ theme_id: 1, name: "フェーズ1", insert_after_id: null }).success
    ).toBe(true);
  });

  it("theme_idが正の整数以外なら検証エラー", () => {
    expect(
      PhaseCreateSchema.safeParse({ theme_id: 0, name: "フェーズ1", insert_after_id: null }).success
    ).toBe(false);
  });

  it("is_appendix は任意の真偽値で、真偽値以外は検証エラー（#556）", () => {
    const base = { theme_id: 1, name: "付録", insert_after_id: null };
    const parsed = PhaseCreateSchema.safeParse({ ...base, is_appendix: true });
    expect(parsed.success && parsed.data.is_appendix).toBe(true);
    expect(PhaseCreateSchema.safeParse({ ...base, is_appendix: "yes" }).success).toBe(false);
    expect(PhaseUpdateSchema.safeParse({ is_appendix: false }).success).toBe(true);
  });
});

describe("ContentCreateSchema / ContentUpdateSchema", () => {
  it("title・phase_id・content_type・insert_after_idが必須", () => {
    expect(ContentCreateSchema.safeParse({}).success).toBe(false);
    expect(
      ContentCreateSchema.safeParse({ title: "コンテンツ1", phase_id: 1, insert_after_id: null })
        .success
    ).toBe(false);
    expect(
      ContentCreateSchema.safeParse({
        title: "コンテンツ1",
        phase_id: 1,
        content_type: "video",
      }).success
    ).toBe(false);
    expect(
      ContentCreateSchema.safeParse({
        title: "コンテンツ1",
        phase_id: 1,
        content_type: "video",
        insert_after_id: null,
      }).success
    ).toBe(true);
  });

  describe("pdf_url（スライドのオブジェクトキー）", () => {
    const base = { title: "スライド", phase_id: 1, content_type: "slide", insert_after_id: null };

    it("オブジェクトキーはそのまま受理する", () => {
      const result = ContentCreateSchema.safeParse({ ...base, pdf_url: "gas/slide-01.pdf" });
      expect(result.success).toBe(true);
      expect(result.data?.pdf_url).toBe("gas/slide-01.pdf");
    });

    it("旧形式の公開URLはキーへ正規化して受理する", () => {
      const result = ContentUpdateSchema.safeParse({
        pdf_url: "https://project.supabase.co/storage/v1/object/public/slides/gas/slide-01.pdf",
      });
      expect(result.success).toBe(true);
      expect(result.data?.pdf_url).toBe("gas/slide-01.pdf");
    });

    it.each([
      ["null", null],
      ["未指定", undefined],
    ])("未設定（%s）はそのまま受理する", (_label, pdf_url) => {
      const result = ContentCreateSchema.safeParse({ ...base, pdf_url });
      expect(result.success).toBe(true);
      expect(result.data?.pdf_url).toBe(pdf_url);
    });

    it.each([
      ["空文字", ""],
      ["空白のみ", "   "],
      ["タブ・改行のみ", "\t\r\n"],
    ])("%s は null に正規化して受理する（空文字の行を作らない。issue #243）", (_label, pdf_url) => {
      const created = ContentCreateSchema.safeParse({ ...base, pdf_url });
      expect(created.success).toBe(true);
      expect(created.data?.pdf_url).toBeNull();
      const updated = ContentUpdateSchema.safeParse({ pdf_url });
      expect(updated.success).toBe(true);
      expect(updated.data?.pdf_url).toBeNull();
    });

    it("全角スペースはマイグレーションの btrim 対象外のため、空扱い（null 化）しない", () => {
      const result = ContentUpdateSchema.safeParse({ pdf_url: "\u3000" });
      expect(result.success ? result.data?.pdf_url : "rejected").not.toBeNull();
    });

    it.each([
      ["外部URL", "https://example.com/slide.pdf"],
      ["スラッシュ始まり", "/gas/slide-01.pdf"],
      ["親ディレクトリ参照", "gas/../slide-01.pdf"],
    ])("キーとして解釈できない値（%s）は検証エラーになる", (_label, pdf_url) => {
      expect(ContentCreateSchema.safeParse({ ...base, pdf_url }).success).toBe(false);
      expect(ContentUpdateSchema.safeParse({ pdf_url }).success).toBe(false);
    });
  });

  it.each(CONTENT_TYPES)("content_typeの許可値 %s を受理する", (content_type) => {
    expect(
      ContentCreateSchema.safeParse({
        title: "コンテンツ1",
        phase_id: 1,
        content_type,
        insert_after_id: null,
        ...(content_type === "quiz"
          ? {
              quiz_questions: [
                {
                  question_type: "single",
                  question: "Q",
                  choices: ["a", "b"],
                  correct_choices: [0],
                },
              ],
            }
          : {}),
      }).success
    ).toBe(true);
  });

  it("content_typeがquizで設問がない場合は検証エラー（作成・更新とも）", () => {
    expect(
      ContentCreateSchema.safeParse({
        title: "クイズ",
        phase_id: 1,
        content_type: "quiz",
        insert_after_id: null,
      }).success
    ).toBe(false);
    expect(ContentUpdateSchema.safeParse({ content_type: "quiz" }).success).toBe(false);
    // A partial update that does not touch content_type leaves the questions alone.
    expect(ContentUpdateSchema.safeParse({ title: "改題" }).success).toBe(true);
  });

  it("設問だけを送る（content_type なし・別の種別）場合は検証エラー（黙って捨てない）", () => {
    const quiz_questions = [
      { question_type: "single", question: "Q", choices: ["a", "b"], correct_choices: [0] },
    ];
    expect(ContentUpdateSchema.safeParse({ quiz_questions }).success).toBe(false);
    expect(ContentUpdateSchema.safeParse({ content_type: "video", quiz_questions }).success).toBe(
      false
    );
    expect(
      ContentUpdateSchema.safeParse({
        content_type: "quiz",
        quiz_questions,
        grading_rubric_version: null,
      }).success
    ).toBe(true);
  });

  it("採点基準を変える更新と演習以外への種別変更は、開いたときの版が必須", () => {
    const rubric = { requirements: [{ key: "r1", name: "A", description: "" }] };
    expect(ContentUpdateSchema.safeParse({ grading_rubric: rubric }).success).toBe(false);
    expect(ContentUpdateSchema.safeParse({ grading_rubric: null }).success).toBe(false);
    expect(ContentUpdateSchema.safeParse({ content_type: "video" }).success).toBe(false);
    expect(
      ContentUpdateSchema.safeParse({ grading_rubric: rubric, grading_rubric_version: 2 }).success
    ).toBe(true);
    expect(
      ContentUpdateSchema.safeParse({ content_type: "video", grading_rubric_version: null }).success
    ).toBe(true);
    expect(ContentUpdateSchema.safeParse({ content_type: "exercise" }).success).toBe(true);
    expect(ContentUpdateSchema.safeParse({ title: "改題" }).success).toBe(true);
  });

  it("content_typeが許可値以外の場合は検証エラー（DBのCHECK制約違反による500を未然に防ぐ）", () => {
    expect(
      ContentCreateSchema.safeParse({
        title: "コンテンツ1",
        phase_id: 1,
        content_type: "poll",
        insert_after_id: null,
      }).success
    ).toBe(false);
  });

  it.each(ALLOWED_SUBMISSION_TYPES)("allowed_submission_typesの許可値 %s を受理する", (value) => {
    expect(
      ContentCreateSchema.safeParse({
        title: "コンテンツ1",
        phase_id: 1,
        content_type: "exercise",
        allowed_submission_types: value,
        insert_after_id: null,
      }).success
    ).toBe(true);
  });

  it.each(CODE_LANGUAGES)("code_languageの許可値 %s を受理する", (value) => {
    expect(
      ContentCreateSchema.safeParse({
        title: "コンテンツ1",
        phase_id: 1,
        content_type: "exercise",
        code_language: value,
        insert_after_id: null,
      }).success
    ).toBe(true);
  });

  it("description等のMarkdown任意項目はnullを許容する（未入力時の送信形式）", () => {
    const result = ContentCreateSchema.safeParse({
      title: "コンテンツ1",
      phase_id: 1,
      content_type: "video",
      description: null,
      video_url: null,
      insert_after_id: null,
    });
    expect(result.success).toBe(true);
  });

  it("video_urlはYouTube URLまたはStream UIDだけを受け付ける（空白はnull、UIDは小文字化）", () => {
    const base = {
      title: "動画",
      phase_id: 1,
      content_type: "video" as const,
      insert_after_id: null,
    };
    const uid = "0123456789abcdef0123456789abcdef";
    const parse = (video_url: string) => ContentCreateSchema.safeParse({ ...base, video_url });

    expect(parse("https://www.youtube.com/watch?v=dQw4w9WgXcQ").success).toBe(true);
    expect(parse(` ${uid.toUpperCase()} `).data?.video_url).toBe(uid);
    expect(parse("  ").data?.video_url).toBeNull();
    expect(parse("https://example.com/video.mp4").success).toBe(false);
    expect(parse("abc").success).toBe(false);
  });

  it("allowed_submission_types・code_languageはDBがNOT NULLのためnullを許容しない", () => {
    expect(
      ContentCreateSchema.safeParse({
        title: "コンテンツ1",
        phase_id: 1,
        content_type: "exercise",
        allowed_submission_types: null,
        insert_after_id: null,
      }).success
    ).toBe(false);
    expect(
      ContentCreateSchema.safeParse({
        title: "コンテンツ1",
        phase_id: 1,
        content_type: "exercise",
        code_language: null,
        insert_after_id: null,
      }).success
    ).toBe(false);
  });

  it("starter_files は code_files と同じ形を受理し、null でクリアできる", () => {
    const base = {
      title: "演習1",
      phase_id: 1,
      content_type: "exercise" as const,
      insert_after_id: null,
    };
    expect(
      ContentCreateSchema.safeParse({
        ...base,
        starter_files: [
          { filename: "index.html", language: "html", content: "<div></div>" },
          { filename: "style.css", language: "css", content: ".a{}" },
        ],
      }).success
    ).toBe(true);
    expect(ContentUpdateSchema.safeParse({ starter_files: null }).success).toBe(true);
  });

  it("starter_files は空ファイル名・未知言語・合計文字数超過・重複ファイル名を拒否する", () => {
    const base = {
      title: "演習1",
      phase_id: 1,
      content_type: "exercise" as const,
      insert_after_id: null,
    };
    expect(
      ContentCreateSchema.safeParse({
        ...base,
        starter_files: [{ filename: "  ", language: "html", content: "x" }],
      }).success
    ).toBe(false);
    expect(
      ContentCreateSchema.safeParse({
        ...base,
        starter_files: [{ filename: "a.js", language: "cobol", content: "x" }],
      }).success
    ).toBe(false);
    expect(
      ContentCreateSchema.safeParse({
        ...base,
        starter_files: [
          {
            filename: "a.js",
            language: "javascript",
            content: "a".repeat(STARTER_FILES_MAX_TOTAL_LENGTH + 1),
          },
        ],
      }).success
    ).toBe(false);
    expect(
      ContentCreateSchema.safeParse({
        ...base,
        starter_files: [
          { filename: "index.html", language: "html", content: "<div></div>" },
          { filename: "index.html", language: "html", content: "<span></span>" },
        ],
      }).success
    ).toBe(false);
    expect(
      ContentCreateSchema.safeParse({
        ...base,
        starter_files: [],
      }).success
    ).toBe(false);
  });

  it("submission_file_slots はファイル名・言語の配列を受理し、null で未指定にできる", () => {
    const base = {
      title: "演習1",
      phase_id: 1,
      content_type: "exercise" as const,
      insert_after_id: null,
      code_language: "html" as const,
    };
    expect(
      ContentCreateSchema.safeParse({
        ...base,
        submission_file_slots: [
          { filename: "index.html", language: "html" },
          { filename: "main.js", language: "javascript" },
        ],
        starter_files: [
          { filename: "index.html", language: "html", content: "<p>" },
          { filename: "main.js", language: "javascript", content: "" },
        ],
      }).success
    ).toBe(true);
    expect(ContentUpdateSchema.safeParse({ submission_file_slots: null }).success).toBe(true);
  });

  it("submission_file_slots は空ファイル名・未知言語・重複・件数超過・演習以外・初期コードとの不一致を拒否する", () => {
    const base = {
      title: "演習1",
      phase_id: 1,
      content_type: "exercise" as const,
      insert_after_id: null,
    };
    expect(
      ContentCreateSchema.safeParse({
        ...base,
        submission_file_slots: [{ filename: "  ", language: "html" }],
      }).success
    ).toBe(false);
    expect(
      ContentCreateSchema.safeParse({
        ...base,
        submission_file_slots: [{ filename: "a.js", language: "cobol" }],
      }).success
    ).toBe(false);
    expect(
      ContentCreateSchema.safeParse({
        ...base,
        submission_file_slots: [
          { filename: "a.js", language: "javascript" },
          { filename: "a.js", language: "javascript" },
        ],
      }).success
    ).toBe(false);
    expect(
      ContentCreateSchema.safeParse({
        ...base,
        submission_file_slots: Array.from(
          { length: SUBMISSION_FILE_SLOT_MAX_COUNT + 1 },
          (_, i) => ({
            filename: `f${i}.js`,
            language: "javascript",
          })
        ),
      }).success
    ).toBe(false);
    expect(
      ContentCreateSchema.safeParse({
        ...base,
        content_type: "video",
        submission_file_slots: [{ filename: "code.js", language: "javascript" }],
      }).success
    ).toBe(false);
    expect(
      ContentCreateSchema.safeParse({
        ...base,
        code_language: "html",
        submission_file_slots: [{ filename: "index.html", language: "html" }],
        starter_files: [{ filename: "page.html", language: "html", content: "<p>" }],
      }).success
    ).toBe(false);
    expect(
      ContentCreateSchema.safeParse({
        ...base,
        code_language: "javascript",
        submission_file_slots: [{ filename: "index.html", language: "html" }],
      }).success
    ).toBe(false);
  });

  it("プレビューとコンソールは許される構成だけオンにでき、NULL は自動として通る", () => {
    const base = {
      title: "演習1",
      phase_id: 1,
      content_type: "exercise" as const,
      insert_after_id: null,
    };
    expect(
      ContentCreateSchema.safeParse({
        ...base,
        submission_file_slots: [{ filename: "index.html", language: "html" }],
        show_preview: true,
        show_console: false,
      }).success
    ).toBe(true);
    expect(
      ContentCreateSchema.safeParse({
        ...base,
        submission_file_slots: [{ filename: "main.js", language: "javascript" }],
        show_preview: null,
        show_console: null,
      }).success
    ).toBe(true);
    expect(
      ContentCreateSchema.safeParse({
        ...base,
        code_language: "javascript",
        show_preview: true,
      }).success
    ).toBe(false);
    expect(
      ContentCreateSchema.safeParse({
        ...base,
        submission_file_slots: [{ filename: "q.sql", language: "sql" }],
        show_console: true,
      }).success
    ).toBe(true);
    expect(
      ContentCreateSchema.safeParse({
        ...base,
        submission_file_slots: [{ filename: "q.sql", language: "sql" }],
        show_preview: true,
      }).success
    ).toBe(false);
    // Python runs on Pyodide (#545): console only, like SQL.
    expect(
      ContentCreateSchema.safeParse({
        ...base,
        submission_file_slots: [{ filename: "main.py", language: "python" }],
        show_console: true,
      }).success
    ).toBe(true);
    expect(
      ContentCreateSchema.safeParse({
        ...base,
        submission_file_slots: [{ filename: "main.py", language: "python" }],
        show_preview: true,
      }).success
    ).toBe(false);
    expect(
      ContentCreateSchema.safeParse({
        ...base,
        submission_file_slots: [{ filename: "run.sh", language: "bash" }],
        show_console: true,
      }).success
    ).toBe(false);
    expect(
      ContentCreateSchema.safeParse({
        ...base,
        content_type: "video",
        show_preview: false,
      }).success
    ).toBe(false);
    expect(
      ContentUpdateSchema.safeParse({
        show_preview: true,
        show_console: true,
        submission_file_slots: [
          { filename: "index.html", language: "html" },
          { filename: "main.js", language: "javascript" },
        ],
      }).success
    ).toBe(true);
    expect(ContentUpdateSchema.safeParse({ show_console: true }).success).toBe(true);
    // Layout omitted: zod must not invent a default single file and reject; updateContent reads
    // the row. content_type alone is not a layout.
    expect(
      ContentUpdateSchema.safeParse({
        content_type: "exercise",
        show_preview: true,
      }).success
    ).toBe(true);
    // Update: code_language alone is not a layout (create still treats it as one above).
    expect(
      ContentUpdateSchema.safeParse({
        code_language: "javascript",
        show_preview: true,
      }).success
    ).toBe(true);
  });

  it("insert_after_idはnullまたは正の整数、0以下・小数は検証エラー", () => {
    const base = { title: "コンテンツ1", phase_id: 1, content_type: "video" as const };
    expect(ContentCreateSchema.safeParse({ ...base, insert_after_id: 2 }).success).toBe(true);
    expect(ContentCreateSchema.safeParse({ ...base, insert_after_id: 0 }).success).toBe(false);
    expect(ContentCreateSchema.safeParse({ ...base, insert_after_id: 1.5 }).success).toBe(false);
  });

  it("Updateは全項目が任意で、空オブジェクトも受理する（insert_after_id省略時は表示順を変更しない）", () => {
    const result = ContentUpdateSchema.safeParse({});
    expect(result.success).toBe(true);
    if (!result.success) throw new Error("unreachable");
    expect(result.data.insert_after_id).toBeUndefined();
  });

  it("Updateはinsert_after_idを任意項目として受け付ける（null・正の整数のいずれも可）", () => {
    expect(ContentUpdateSchema.safeParse({ insert_after_id: null }).success).toBe(true);
    expect(ContentUpdateSchema.safeParse({ insert_after_id: 2 }).success).toBe(true);
    expect(ContentUpdateSchema.safeParse({ insert_after_id: 0 }).success).toBe(false);
  });
});

describe("BulkContentUpdateSchema", () => {
  it("idsが空配列の場合は検証エラー", () => {
    expect(BulkContentUpdateSchema.safeParse({ ids: [], action: "publish" }).success).toBe(false);
  });

  it("idsに0以下・小数を含む場合は検証エラー", () => {
    expect(BulkContentUpdateSchema.safeParse({ ids: [1, -1], action: "publish" }).success).toBe(
      false
    );
  });

  it(`idsがちょうど${MAX_BULK_CONTENT_IDS}件なら許可される`, () => {
    const ids = Array.from({ length: MAX_BULK_CONTENT_IDS }, (_, i) => i + 1);
    expect(BulkContentUpdateSchema.safeParse({ ids, action: "publish" }).success).toBe(true);
  });

  it(`idsが${MAX_BULK_CONTENT_IDS}件を超える場合は検証エラー`, () => {
    const ids = Array.from({ length: MAX_BULK_CONTENT_IDS + 1 }, (_, i) => i + 1);
    expect(BulkContentUpdateSchema.safeParse({ ids, action: "publish" }).success).toBe(false);
  });

  it("actionが許可値以外の場合は検証エラー", () => {
    expect(BulkContentUpdateSchema.safeParse({ ids: [1], action: "archive" }).success).toBe(false);
  });
});

describe("validateRequest", () => {
  const jsonRequest = (body: unknown) =>
    new Request("http://localhost/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  it("スキーマに合致する場合はsuccess:trueでdataを返す", async () => {
    const result = await validateRequest(
      jsonRequest({ contentId: 1, isCompleted: true }),
      ProgressUpdateSchema
    );
    expect(result).toEqual({ success: true, data: { contentId: 1, isCompleted: true } });
  });

  it("スキーマに合致しない場合は400の統一形式（{ error: string }）を返す", async () => {
    const result = await validateRequest(jsonRequest({ contentId: "1" }), ProgressUpdateSchema);
    expect(result.success).toBe(false);
    if (result.success) throw new Error("unreachable");
    expect(result.response.status).toBe(400);
    const body = await result.response.json();
    expect(typeof body.error).toBe("string");
    expect(body.error.length).toBeGreaterThan(0);
  });

  it("不正なJSON（パース不能）の場合も400を返す", async () => {
    const malformed = new Request("http://localhost/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{invalid-json",
    });

    const result = await validateRequest(malformed, ProgressUpdateSchema);

    expect(result.success).toBe(false);
    if (result.success) throw new Error("unreachable");
    expect(result.response.status).toBe(400);
  });

  it("ボディがnullの場合も400を返す", async () => {
    const nullBody = new Request("http://localhost/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "null",
    });

    const result = await validateRequest(nullBody, ProgressUpdateSchema);

    expect(result.success).toBe(false);
    if (result.success) throw new Error("unreachable");
    expect(result.response.status).toBe(400);
  });
});

describe("AnnouncementSchema（#254）", () => {
  const valid = {
    title: "  もくもく会のご案内  ",
    body: "本文",
    image_url: null,
    target_statuses: ["active", "trial"],
    target_membership_types: null,
    send_email: true,
    is_published: false,
  };

  it("正しい入力を受け付け、タイトルの前後の空白を除く", () => {
    const result = AnnouncementSchema.safeParse(valid);
    expect(result.success).toBe(true);
    expect(result.success && result.data.title).toBe("もくもく会のご案内");
  });

  it.each([
    ["タイトルが空白のみ", { title: "   " }],
    ["本文が空白のみ", { body: " \n " }],
    ["対象ステータスが空", { target_statuses: [] }],
    ["却下ステータスを対象にする", { target_statuses: ["rejected"] }],
    ["対象ステータスの重複", { target_statuses: ["active", "active"] }],
    ["会員種別が空配列", { target_statuses: ["active"], target_membership_types: [] }],
    ["未知の会員種別", { target_statuses: ["active"], target_membership_types: ["vip"] }],
    ["send_email が無い", { send_email: undefined }],
  ])("%s は拒否する", (_label, patch) => {
    expect(AnnouncementSchema.safeParse({ ...valid, ...patch }).success).toBe(false);
  });

  it("会員種別を指定するときは、お試しユーザーを対象にできない", () => {
    const result = AnnouncementSchema.safeParse({
      ...valid,
      target_statuses: ["active", "trial"],
      target_membership_types: ["general"],
    });
    expect(result.success).toBe(false);
    expect(
      AnnouncementSchema.safeParse({
        ...valid,
        target_statuses: ["active"],
        target_membership_types: ["general"],
      }).success
    ).toBe(true);
  });
});

describe("ProfileUpdateSchema", () => {
  it("前後の空白を除いた表示名を返し、role や userId は捨てる", () => {
    const result = ProfileUpdateSchema.safeParse({
      displayName: "  山田 太郎  ",
      role: "admin",
      userId: 99,
      status: "rejected",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual({ displayName: "山田 太郎" });
    }
  });

  it("ゼロ幅スペースや双方向制御は保存値から除く", () => {
    const result = ProfileUpdateSchema.safeParse({ displayName: "\u202E山田\u200B" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual({ displayName: "山田" });
    }
  });

  it(`${DISPLAY_NAME_MAX_LENGTH}文字ちょうどは許可する`, () => {
    const name = "あ".repeat(DISPLAY_NAME_MAX_LENGTH);
    const result = ProfileUpdateSchema.safeParse({ displayName: name });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.displayName).toBe(name);
    }
  });

  it.each([
    ["空", ""],
    ["空白のみ", " \n\t "],
    ["上限超え", "あ".repeat(DISPLAY_NAME_MAX_LENGTH + 1)],
    ["改行", "山田\n太郎"],
    ["タブ", "山田\t太郎"],
    ["NUL", "山田\u0000太郎"],
    ["行区切り", "山田\u2028太郎"],
    ["書式文字だけ", "\u200B"],
  ])("%s は拒否する", (_label, displayName) => {
    expect(ProfileUpdateSchema.safeParse({ displayName }).success).toBe(false);
  });

  it.each([
    ["未指定", {}],
    ["文字列でない", { displayName: 1 }],
    ["null", { displayName: null }],
  ])("%s は拒否する", (_label, body) => {
    expect(ProfileUpdateSchema.safeParse(body).success).toBe(false);
  });
});
