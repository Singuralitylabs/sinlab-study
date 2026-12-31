import { Hourglass } from "lucide-react";
import { AppendixBadge } from "@/app/components/AppendixBadge";
import { PageTitle } from "@/app/components/PageTitle";
import type { ComingSoonPhase, ComingSoonTheme } from "@/app/services/api/learning-server";
import { Badge } from "@/components/ui/badge";
import { ComingSoonImageBadge } from "../../components/ComingSoonImageBadge";
import { ThemeHero } from "./ThemeHero";

/**
 * Theme page of a coming-soon theme (#678). Same layout as the published theme page (#680), but
 * phases are plain rows, not links or accordions: the phase page is a 404 until the theme is
 * published. Never shows a release date.
 */
export function ComingSoonThemeView({
  theme,
  phases,
}: {
  theme: ComingSoonTheme;
  phases: ComingSoonPhase[];
}) {
  const mainPhases = phases.filter((phase) => !phase.is_appendix);
  const appendixPhases = phases.filter((phase) => phase.is_appendix);
  const hasImage = Boolean(theme.hero_image_url || theme.image_url);

  return (
    <div className="max-w-4xl mx-auto">
      <PageTitle
        title={theme.name}
        description={theme.description || undefined}
        breadcrumbs={[{ label: "学習コンテンツ", href: "/learn" }, { label: theme.name }]}
        badge={
          // Without an image there is no hero to carry the badge.
          hasImage ? undefined : (
            <Badge variant="secondary" className="shrink-0 gap-1 text-xs">
              <Hourglass className="h-3 w-3" aria-hidden="true" />
              準備中
            </Badge>
          )
        }
      />

      <ThemeHero
        heroImageUrl={theme.hero_image_url ?? null}
        thumbnailUrl={theme.image_url}
        badge={<ComingSoonImageBadge size="lg" />}
      />

      <p className="mb-4 rounded-lg border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
        このテーマは準備中です。公開後に学習できるようになります。フェーズの構成や内容は変更になる場合があります。
      </p>

      <div className="grid gap-4">
        {mainPhases.map((phase) => (
          <ComingSoonPhaseRow key={phase.id} phase={phase} />
        ))}
      </div>

      {appendixPhases.length > 0 && (
        <section aria-labelledby="appendix-heading" className="mt-8">
          <h2 id="appendix-heading" className="mb-4 text-xl font-bold">
            付録
          </h2>
          <div className="grid gap-4">
            {appendixPhases.map((phase) => (
              <ComingSoonPhaseRow key={phase.id} phase={phase} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function ComingSoonPhaseRow({ phase }: { phase: ComingSoonPhase }) {
  return (
    <div className="flex items-center gap-4 rounded-xl border bg-card p-4 text-card-foreground shadow-sm">
      <div className="p-3 bg-muted rounded-full shrink-0">
        <Hourglass className="h-6 w-6 text-muted-foreground" aria-hidden="true" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <h2 className="text-lg font-semibold">{phase.name}</h2>
          <AppendixBadge isAppendix={phase.is_appendix} />
        </div>
        {phase.description && (
          <p className="text-sm text-muted-foreground mt-1">{phase.description}</p>
        )}
        <p className="mt-2 text-xs text-muted-foreground">準備中</p>
      </div>
    </div>
  );
}
