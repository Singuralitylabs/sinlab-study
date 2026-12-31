import { notFound } from "next/navigation";
import { PageTitle } from "@/app/components/PageTitle";
import { formatDate } from "@/app/lib/format-date";
import { parsePositiveInteger } from "@/app/lib/positive-integer";
import {
  fetchVisibleAnnouncement,
  getAnnouncementViewer,
  isAnnouncementRead,
} from "@/app/services/api/announcements-server";
import { AnnouncementArticle } from "../components/AnnouncementArticle";
import { MarkAnnouncementRead } from "./MarkAnnouncementRead";

export default async function AnnouncementDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const announcementId = parsePositiveInteger((await params).id);
  if (announcementId === null) {
    notFound();
  }

  const viewer = await getAnnouncementViewer();
  if (!viewer) {
    notFound();
  }

  const [{ data: announcement }, isRead] = await Promise.all([
    fetchVisibleAnnouncement(viewer, announcementId),
    isAnnouncementRead(viewer, announcementId),
  ]);
  // Drafts, deleted announcements and ones not targeting the user return 404 without revealing they
  // exist.
  if (!announcement) {
    notFound();
  }

  return (
    <div className="max-w-3xl mx-auto">
      <PageTitle
        title={announcement.title}
        breadcrumbs={[{ label: "お知らせ", href: "/announcements" }, { label: announcement.title }]}
        description={announcement.published_at ? formatDate(announcement.published_at) : undefined}
      />
      {!isRead && <MarkAnnouncementRead announcementId={announcement.id} />}
      <AnnouncementArticle imageUrl={announcement.image_url} body={announcement.body} />
    </div>
  );
}
