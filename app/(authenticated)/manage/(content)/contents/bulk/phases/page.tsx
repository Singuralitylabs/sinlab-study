import { PageTitle } from "@/app/components/PageTitle";
import { sortPhasesByHierarchy } from "@/app/lib/content-grouping";
import { fetchAllContents, fetchAllPhases, fetchAllThemes } from "@/app/services/api/admin-server";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent } from "@/components/ui/card";
import { type PhaseBulkGroup, PhasesBulkTable } from "./PhasesBulkTable";

const UNGROUPED_KEY = "none";

export default async function ManagePhasesBulkPage() {
  const [phasesResult, themesResult, contentsResult] = await Promise.all([
    fetchAllPhases(),
    fetchAllThemes(),
    fetchAllContents(),
  ]);

  const title = (
    <PageTitle
      title="フェーズ一括操作"
      description="フェーズの公開・非公開をまとめて切り替えます"
    />
  );

  // The counts drive the confirmation dialogs, so a failed contents fetch must not show zeros.
  if (phasesResult.error || themesResult.error || contentsResult.error) {
    return (
      <div className="max-w-6xl mx-auto">
        {title}
        <Alert variant="destructive">
          <AlertDescription>
            フェーズ一覧の取得に失敗しました。時間をおいて再度お試しください。
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  const themeById = new Map((themesResult.data ?? []).map((theme) => [theme.id, theme]));

  const contentCounts = new Map<number, { total: number; published: number }>();
  for (const content of contentsResult.data ?? []) {
    if (content.phase_id === null) continue;
    const count = contentCounts.get(content.phase_id) ?? { total: 0, published: 0 };
    count.total += 1;
    if (content.is_published) count.published += 1;
    contentCounts.set(content.phase_id, count);
  }

  const groups: PhaseBulkGroup[] = [];
  for (const phase of sortPhasesByHierarchy(phasesResult.data ?? [])) {
    const key = phase.theme ? String(phase.theme.id) : UNGROUPED_KEY;
    let group = groups.find((g) => g.key === key);
    if (!group) {
      const theme = phase.theme ? themeById.get(phase.theme.id) : undefined;
      group = {
        key,
        label: phase.theme?.name ?? "未分類",
        themePublished: theme?.is_published ?? false,
        themeComingSoon: theme ? !theme.is_published && theme.is_coming_soon : false,
        phases: [],
      };
      groups.push(group);
    }
    const count = contentCounts.get(phase.id) ?? { total: 0, published: 0 };
    group.phases.push({
      id: phase.id,
      name: phase.name,
      displayOrder: phase.display_order,
      isPublished: phase.is_published,
      isAppendix: phase.is_appendix,
      contentCount: count.total,
      publishedContentCount: count.published,
    });
  }

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      {title}
      {groups.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-center">
            <p className="text-muted-foreground">
              フェーズがまだ登録されていません。構成ツリーから作成してください。
            </p>
          </CardContent>
        </Card>
      ) : (
        <PhasesBulkTable groups={groups} />
      )}
    </div>
  );
}
