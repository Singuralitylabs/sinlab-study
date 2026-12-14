import { PageTitleSkeleton, TableCardSkeleton } from "@/app/components/skeletons";
import { Skeleton } from "@/components/ui/skeleton";

export default function ManagePhasesBulkLoading() {
  return (
    <div className="max-w-6xl mx-auto space-y-6">
      <PageTitleSkeleton />
      <Skeleton className="h-9 w-60" />
      <TableCardSkeleton columns={5} rows={8} />
    </div>
  );
}
