import { PageTitleSkeleton } from "@/app/components/skeletons";
import { Skeleton } from "@/components/ui/skeleton";

export default function ReviewListLoading() {
  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <PageTitleSkeleton />
      <div className="space-y-4">
        {/* Guide link + 「メモを追加」 */}
        <div className="flex items-start justify-between gap-2">
          <Skeleton className="h-5 w-16" />
          <Skeleton className="h-8 w-28" />
        </div>
        {/* Kind filter chips */}
        <div className="flex flex-wrap gap-2">
          {["w-16", "w-28", "w-20", "w-24"].map((width) => (
            <Skeleton key={width} className={`h-7.5 rounded-full ${width}`} />
          ))}
        </div>
        <section>
          <Skeleton className="mb-3 h-7 w-40" />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <div
                key={i}
                className="flex flex-col gap-2.5 rounded-lg border border-border bg-card px-4 py-3 shadow-sm"
              >
                <div className="flex items-start justify-between gap-3">
                  <Skeleton className="h-6 w-3/5" />
                  <Skeleton className="mt-0.5 h-4 w-16" />
                </div>
                <Skeleton className="h-5 w-32" />
                <div className="space-y-1 border-t border-border pt-2">
                  <Skeleton className="h-5 w-full" />
                  <Skeleton className="h-5 w-4/5" />
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
