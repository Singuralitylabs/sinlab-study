import {
  CONTENT_PROSE_WIDTH_CLASS,
  CONTENT_VIDEO_FIT_CLASS,
  contentPageWidthClass,
} from "@/app/constants/content-layout";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

// loading.tsx is not told the content type. Exercises, videos and slides are most of the pages, so
// the skeleton takes their wide width; only articles and quizzes narrow once they arrive.
const SKELETON_PAGE_WIDTH_CLASS = contentPageWidthClass("video");

export default function ContentLoading() {
  return (
    <div className={cn(SKELETON_PAGE_WIDTH_CLASS, "mx-auto")}>
      {/* PageTitle + breadcrumbs skeleton */}
      <div className="mb-6">
        <Skeleton className="h-4 w-80 mb-3" />
        <Skeleton className="h-8 w-64 mb-2" />
      </div>

      <Card className="mb-6">
        <CardContent className="pt-6">
          <div className={cn(CONTENT_VIDEO_FIT_CLASS, "mb-6")}>
            <Skeleton className="aspect-video w-full" />
          </div>
          <div className={cn(CONTENT_PROSE_WIDTH_CLASS, "space-y-3")}>
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
          </div>
        </CardContent>
      </Card>

      <Skeleton className="h-10 w-full mb-6" />

      <div className="flex items-center justify-between gap-4">
        <Skeleton className="h-10 flex-1" />
        <Skeleton className="h-10 flex-1" />
      </div>
    </div>
  );
}
