import Image from "next/image";
import { resolveStorageUrl } from "@/app/lib/storage-url";
import { cn } from "@/lib/utils";

/** Small header image next to the title, which already names the announcement (hence empty alt). */
export function AnnouncementThumbnail({
  imageUrl,
  className,
}: {
  imageUrl: string;
  className?: string;
}) {
  return (
    <div
      className={cn("relative aspect-video shrink-0 overflow-hidden rounded bg-muted", className)}
    >
      <Image src={resolveStorageUrl(imageUrl)} alt="" fill className="object-cover" sizes="128px" />
    </div>
  );
}
