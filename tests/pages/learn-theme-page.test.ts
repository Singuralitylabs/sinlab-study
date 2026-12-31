import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/services/auth/server-auth");
vi.mock("@/app/services/api/learning-server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/app/services/api/learning-server")>()),
  fetchThemeById: vi.fn(),
  fetchComingSoonThemes: vi.fn(),
  fetchComingSoonPhases: vi.fn(),
  fetchPhasesByThemeId: vi.fn(),
  fetchContentSummariesByPhaseIds: vi.fn(),
  fetchUserProgressByContentIds: vi.fn(),
}));
vi.mock("@/app/services/api/ai-review-server", () => ({
  fetchCompletedAIReviewContentIds: vi.fn().mockResolvedValue({ data: new Set<number>() }),
}));

vi.mock("@/app/services/api/upgrade-price-server", () => ({
  fetchUpgradePriceLabel: vi.fn().mockResolvedValue("月額1,500円（税込）"),
}));

import ThemePage from "@/app/(authenticated)/learn/[themeId]/page";
import {
  fetchComingSoonPhases,
  fetchComingSoonThemes,
  fetchContentSummariesByPhaseIds,
  fetchPhasesByThemeId,
  fetchThemeById,
  fetchUserProgressByContentIds,
} from "@/app/services/api/learning-server";
import { fetchUpgradePriceLabel } from "@/app/services/api/upgrade-price-server";
import { getServerAuth } from "@/app/services/auth/server-auth";

const summary = (id: number, phase_id: number, title: string, open = true) => ({
  id,
  phase_id,
  title,
  content_type: "text",
  display_order: id,
  is_open_to_trial: open,
  is_published: true,
});

const setup = (userStatus: "trial" | "active", completed: number[]) => {
  vi.mocked(getServerAuth).mockResolvedValue({
    userId: 7,
    userStatus,
    userRole: "member",
  } as never);
  vi.mocked(fetchThemeById).mockResolvedValue({
    data: { id: 1, name: "テーマ", description: null, is_published: true },
    error: null,
  } as never);
  vi.mocked(fetchPhasesByThemeId).mockResolvedValue({
    data: [
      { id: 2, name: "フェーズA", description: null, is_published: true },
      { id: 3, name: "フェーズB", description: null, is_published: true },
    ],
    error: null,
  } as never);
  vi.mocked(fetchContentSummariesByPhaseIds).mockResolvedValue({
    data: [
      summary(10, 2, "A-1"),
      summary(11, 2, "A-2"),
      summary(20, 3, "B-1"),
      summary(21, 3, "B-2", false),
    ],
    error: null,
  } as never);
  vi.mocked(fetchUserProgressByContentIds).mockResolvedValue({
    data: new Map(completed.map((id) => [id, true])),
  } as never);
};

const render = async () =>
  renderToStaticMarkup(await ThemePage({ params: Promise.resolve({ themeId: "1" }) }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fetchUpgradePriceLabel).mockResolvedValue("月額1,500円（税込）");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("テーマページのヒーロー画像", () => {
  it("専用画像もサムネイルも無いテーマではヒーローを描画しない", async () => {
    setup("active", []);

    expect(await render()).not.toContain("<img");
  });

  it("サムネイルだけのテーマではサムネイルをヒーローに使う", async () => {
    setup("active", []);
    vi.mocked(fetchThemeById).mockResolvedValue({
      data: {
        id: 1,
        name: "テーマ",
        description: null,
        is_published: true,
        image_url: "/storage/v1/object/public/thumbnails/theme-1/thumbnail.png?v=1",
        hero_image_url: null,
      },
      error: null,
    } as never);

    expect(await render()).toContain(encodeURIComponent("theme-1/thumbnail.png"));
  });
});

describe("テーマページのフェーズ アコーディオン（#431）", () => {
  it("フェーズ数によらずコンテンツ取得は 1 回で、コンテンツへ直接リンクする", async () => {
    setup("active", []);
    const html = await render();

    expect(fetchContentSummariesByPhaseIds).toHaveBeenCalledTimes(1);
    expect(fetchContentSummariesByPhaseIds).toHaveBeenCalledWith([2, 3], "member");
    expect(html).toContain('href="/learn/1/2/10"');
    expect(html).toContain('href="/learn/1/3/21"');
    expect(html).toContain('href="/learn/1/3"');
  });

  it("プルダウン上部にフェーズページへのボタンがあり、下部リンクも残る（#457）", async () => {
    setup("active", []);
    const html = await render();

    // Two links per phase (top button + bottom text): 2 phases → 4.
    expect(html.match(/href="\/learn\/1\/2"/g)?.length).toBe(2);
    expect(html.match(/href="\/learn\/1\/3"/g)?.length).toBe(2);
    expect(html.match(/フェーズのページを開く/g)?.length).toBe(4);

    // Top control is a button-styled link (before content rows), not inside <summary>.
    const phaseABlock = html.match(
      /<details[^>]*>(?:(?!<\/details>).)*フェーズA(?:(?!<\/details>).)*<\/details>/s
    )?.[0];
    expect(phaseABlock).toBeDefined();
    expect(phaseABlock).toMatch(
      /<\/summary>[\s\S]*?フェーズのページを開く[\s\S]*?href="\/learn\/1\/2\/10"/
    );
    expect(phaseABlock).not.toMatch(
      /<summary[^>]*>[\s\S]*?フェーズのページを開く[\s\S]*?<\/summary>/
    );
  });

  it("未完了の最初のフェーズだけ開く", async () => {
    setup("active", [10, 11]);
    const html = await render();

    expect(html.match(/<details[^>]* open=""/g)).toHaveLength(1);
    expect(html.indexOf("フェーズB")).toBeGreaterThan(html.indexOf("<details"));
    expect(html).toMatch(/<details[^>]*open=""[^>]*>(?:(?!<\/details>).)*フェーズB/s);
  });

  it("見出しに完了数 / 対象数を出す（お試しは鍵付きを分母に含めない）", async () => {
    setup("trial", [10]);
    const html = await render();

    expect(html).toContain("1 / 2 完了");
    expect(html).toContain("0 / 1 完了");
    expect(html).toContain("有料会員向け");
  });

  it("お試しで鍵付きがあるときだけアップグレード CTA を出す", async () => {
    vi.stubEnv("STRIPE_ENABLED", "true");
    setup("trial", []);
    expect(await render()).toContain('href="/upgrade"');

    setup("active", []);
    expect(await render()).not.toContain('href="/upgrade"');
  });

  it("公開済みがすべて鍵のフェーズは鍵アイコンと有料案内を出し進捗バーは出さない（#505）", async () => {
    setup("trial", []);
    vi.mocked(fetchContentSummariesByPhaseIds).mockResolvedValue({
      data: [
        summary(10, 2, "A-1"),
        summary(11, 2, "A-2"),
        summary(20, 3, "B-1", false),
        summary(21, 3, "B-2", false),
      ],
      error: null,
    } as never);

    const html = await render();
    const phaseB = html.match(
      /<details[^>]*>(?:(?!<\/details>).)*フェーズB(?:(?!<\/details>).)*<\/details>/s
    )?.[0];
    expect(phaseB).toBeDefined();
    expect(phaseB).toContain('aria-label="有料会員向け"');
    expect(phaseB).toContain("有料会員になると利用できます");
    expect(phaseB).not.toContain("完了");

    const phaseA = html.match(
      /<details[^>]*>(?:(?!<\/details>).)*フェーズA(?:(?!<\/details>).)*<\/details>/s
    )?.[0];
    expect(phaseA).toContain('aria-label="未着手"');
    expect(phaseA).not.toContain("有料会員になると利用できます");
  });

  it("会員にはフェーズの鍵アイコンを出さない（#505）", async () => {
    setup("active", []);
    vi.mocked(fetchContentSummariesByPhaseIds).mockResolvedValue({
      data: [summary(20, 3, "B-1", false), summary(21, 3, "B-2", false)],
      error: null,
    } as never);

    const html = await render();
    expect(html).not.toContain('aria-label="有料会員向け"');
    expect(html).not.toContain("有料会員になると利用できます");
  });
});

describe("テーマ完了バナーのマスコット", () => {
  it("テーマ名に関係なく、全フェーズ完了でシンラビを表示する", async () => {
    setup("active", [10, 11, 20, 21]);

    const html = await render();

    expect(html).toContain("おめでとうございます");
    expect(html).toContain("お祝いするシンラビ");
  });
});

describe("準備中テーマのフェーズ一覧 (#678)", () => {
  const comingSoonTheme = {
    id: 1,
    name: "準備中テーマ",
    description: "準備中の説明",
    image_url: null,
    display_order: 1,
  };
  const phase = (id: number, theme_id: number, name: string, is_appendix = false) => ({
    id,
    theme_id,
    name,
    description: `${name}の説明`,
    is_appendix,
  });

  beforeEach(() => {
    setup("active", []);
    vi.mocked(fetchThemeById).mockResolvedValue({ data: null, error: null });
    vi.mocked(fetchComingSoonThemes).mockResolvedValue([comingSoonTheme]);
    vi.mocked(fetchComingSoonPhases).mockResolvedValue([
      phase(2, 1, "はじめの一歩"),
      phase(3, 1, "おまけ", true),
      phase(9, 8, "別テーマのフェーズ"),
    ]);
  });

  it("そのテーマのフェーズの名前と説明を、リンクなしで出す", async () => {
    const html = await render();

    expect(html).toContain("準備中の説明");
    expect(html).toContain("変更になる場合があります");
    expect(html).toContain("はじめの一歩の説明");
    expect(html).toContain("おまけ");
    expect(html).toContain("付録");
    expect(html).not.toContain("別テーマのフェーズ");
    expect(html).not.toContain('href="/learn/1');
    expect(html).not.toContain("<details");
    expect(fetchContentSummariesByPhaseIds).not.toHaveBeenCalled();
  });

  it("画像の右上に「準備中」を付け、専用の横長画像を優先する (#680)", async () => {
    vi.mocked(fetchComingSoonThemes).mockResolvedValue([
      {
        ...comingSoonTheme,
        image_url: "/storage/v1/object/public/thumbnails/theme-1/thumbnail.png",
        hero_image_url: "/storage/v1/object/public/thumbnails/theme-1/hero.png",
      },
    ]);
    const html = await render();

    expect(html).toContain(encodeURIComponent("theme-1/hero.png"));
    expect(html).not.toContain(encodeURIComponent("theme-1/thumbnail.png"));
    // Badge on the image, note, and one per phase row; none beside the heading.
    expect(html.slice(html.indexOf("<h1"), html.indexOf("</h1>") + 40)).not.toContain("準備中</");
    expect(html).toMatch(/<img[^>]*>\s*<span[^>]*absolute[^>]*>.*?準備中<\/span>/);
  });

  it("画像がないテーマは、見出しの横に「準備中」を出す (#680)", async () => {
    const html = await render();

    expect(html).not.toContain("<img");
    expect(html).toMatch(/<\/h1><span[^>]*>.*?準備中<\/span>/);
  });

  it("フェーズが0件なら404", async () => {
    vi.mocked(fetchComingSoonPhases).mockResolvedValue([phase(9, 8, "別テーマのフェーズ")]);

    await expect(render()).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
  });

  it("準備中でない未公開テーマは404", async () => {
    vi.mocked(fetchComingSoonThemes).mockResolvedValue([]);

    await expect(render()).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
  });

  it("公開中のテーマでは準備中テーマの RPC を呼ばない", async () => {
    setup("active", []);
    await render();

    expect(fetchComingSoonThemes).not.toHaveBeenCalled();
    expect(fetchComingSoonPhases).not.toHaveBeenCalled();
  });
});
