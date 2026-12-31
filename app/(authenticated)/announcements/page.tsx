import Link from "next/link";
import { redirect } from "next/navigation";
import { PageTitle } from "@/app/components/PageTitle";
import { SubmissionsPager } from "@/app/components/SubmissionsPager";
import { ANNOUNCEMENTS_PAGE_SIZE } from "@/app/constants/announcements";
import {
  calcTotalPages,
  parsePageParam,
  shouldRedirectOutOfRangePage,
} from "@/app/lib/submissions-pagination";
import {
  fetchAnnouncementsWithReadState,
  getAnnouncementViewer,
} from "@/app/services/api/announcements-server";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Card, CardContent } from "@/components/ui/card";
import { AnnouncementListCard } from "./components/AnnouncementListCard";

export default async function AnnouncementsPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const page = parsePageParam((await searchParams).page);
  const viewer = await getAnnouncementViewer();
  const {
    data: announcements,
    count,
    error,
  } = viewer
    ? await fetchAnnouncementsWithReadState(viewer, { page, pageSize: ANNOUNCEMENTS_PAGE_SIZE })
    : { data: [], count: 0, error: null };

  if (
    shouldRedirectOutOfRangePage({
      page,
      dataLength: announcements?.length ?? 0,
      errorCode: error?.code,
    })
  ) {
    redirect("/announcements");
  }

  return (
    <div className="max-w-3xl mx-auto">
      <PageTitle title="お知らせ" description="運営からのお知らせ" />

      {error ? (
        <Alert variant="destructive">
          <AlertDescription>
            お知らせの取得に失敗しました。時間をおいて再度お試しください。
          </AlertDescription>
        </Alert>
      ) : !announcements || announcements.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-center text-muted-foreground">
            <p>お知らせはまだありません。</p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-3">
          {announcements.map((announcement) => (
            <Link
              key={announcement.id}
              href={`/announcements/${announcement.id}`}
              className="block min-w-0 group"
            >
              <AnnouncementListCard
                title={announcement.title}
                imageUrl={announcement.image_url}
                publishedAt={announcement.published_at}
                isRead={announcement.isRead}
              />
            </Link>
          ))}
        </div>
      )}

      <SubmissionsPager
        basePath="/announcements"
        page={page}
        totalPages={calcTotalPages(count, ANNOUNCEMENTS_PAGE_SIZE)}
      />
    </div>
  );
}
