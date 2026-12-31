import { Megaphone } from "lucide-react";
import { formatDate } from "@/app/lib/format-date";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { AnnouncementThumbnail } from "./AnnouncementThumbnail";

/** One row of /announcements; the manage form preview renders the same component. */
export function AnnouncementListCard({
  title,
  imageUrl,
  publishedAt,
  isRead,
}: {
  title: string;
  imageUrl: string | null;
  publishedAt: string | null;
  isRead: boolean;
}) {
  return (
    <Card className="transition-all hover:shadow-md hover:border-primary/20">
      <CardContent className="flex items-center gap-3 py-4">
        {imageUrl ? (
          <AnnouncementThumbnail imageUrl={imageUrl} className="w-20 sm:w-32" />
        ) : (
          <Megaphone className="h-5 w-5 shrink-0 text-primary" />
        )}
        <div className="min-w-0 flex-1">
          {/* The image narrows the title, so let it wrap instead of cutting it after a few characters. */}
          <p
            className={`${imageUrl ? "line-clamp-2" : "truncate"} group-hover:text-primary ${isRead ? "" : "font-semibold"}`}
          >
            {title}
          </p>
          {publishedAt && (
            <p className="text-sm text-muted-foreground">{formatDate(publishedAt)}</p>
          )}
        </div>
        {!isRead && <Badge>未読</Badge>}
      </CardContent>
    </Card>
  );
}
