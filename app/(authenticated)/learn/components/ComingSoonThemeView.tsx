import { Hourglass } from "lucide-react";
import Image from "next/image";
import { AppendixBadge } from "@/app/components/AppendixBadge";
import { PageTitle } from "@/app/components/PageTitle";
import { resolveStorageUrl } from "@/app/lib/storage-url";
import type { ComingSoonPhase, ComingSoonTheme } from "@/app/services/api/learning-server";
import { Badge } from "@/components/ui/badge";

/**
 * Theme page of a coming-soon theme (#678). Phases are plain rows, not links or accordions: the
 * phase page is a 404 until the theme is published. Never shows a release date.
 */
export function ComingSoonThemeView({
  theme,
  phases,
}: {
  theme: ComingSoonTheme;
  phases: ComingSoonPhase[];
}) {
  return (
    <div className="max-w-4xl mx-auto">
      <PageTitle
        title={theme.name}
        description={theme.description || undefined}
        breadcrumbs={[{ label: "学習コンテンツ", href: "/learn" }, { label: theme.name }]}
        badge={
          <Badge variant="secondary" className="shrink-0 gap-1 text-xs">
            <Hourglass className="h-3 w-3" aria-hidden="true" />
            準備中
          </Badge>
        }
      />

      {/* Not ThemeHero: its wide crop can cut text out of the thumbnail, and the RPC does not
          return the dedicated hero image. */}
      {theme.image_url && (
        <div className="relative mb-6 aspect-video max-w-md overflow-hidden rounded-xl border">
          <Image
            src={resolveStorageUrl(theme.image_url)}
            alt=""
            fill
            priority
            className="object-contain"
            sizes="(max-width: 480px) 100vw, 448px"
          />
        </div>
      )}

      <p className="mb-4 rounded-lg border border-dashed bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
        このテーマは準備中です。公開後に学習できるようになります。フェーズの構成や内容は変更になる場合があります。
      </p>

      <ul className="grid gap-4">
        {phases.map((phase) => (
          <li
            key={phase.id}
            className="flex items-center gap-4 rounded-xl border border-dashed bg-muted/40 p-4"
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-semibold">{phase.name}</h2>
                <AppendixBadge isAppendix={phase.is_appendix} />
              </div>
              {phase.description && (
                <p className="mt-1 text-sm text-muted-foreground">{phase.description}</p>
              )}
            </div>
            <Badge variant="outline" className="shrink-0 text-xs text-muted-foreground">
              準備中
            </Badge>
          </li>
        ))}
      </ul>
    </div>
  );
}
