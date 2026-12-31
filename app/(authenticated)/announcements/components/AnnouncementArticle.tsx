import Image from "next/image";
import { MarkdownRenderer } from "@/app/components/MarkdownRenderer";
import { resolveMarkdownStorageUrls, resolveStorageUrl } from "@/app/lib/storage-url";
import { Card, CardContent } from "@/components/ui/card";

/** Header image and body of one announcement; the manage form preview renders the same component. */
export function AnnouncementArticle({ imageUrl, body }: { imageUrl: string | null; body: string }) {
  return (
    <Card>
      <CardContent className="space-y-6 pt-6">
        {imageUrl && (
          // width/height only reserve 16:9 space while loading; the image keeps its own ratio, and
          // max-h with object-contain keeps a portrait image from filling the screen.
          <Image
            src={resolveStorageUrl(imageUrl)}
            alt=""
            width={1280}
            height={720}
            className="h-auto max-h-[480px] w-full rounded-md object-contain"
            sizes="(max-width: 768px) 100vw, 768px"
          />
        )}
        <MarkdownRenderer content={resolveMarkdownStorageUrls(body)} />
      </CardContent>
    </Card>
  );
}
