"use client";

import { Eye, EyeOff, Loader2, Save, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { AnnouncementArticle } from "@/app/(authenticated)/announcements/components/AnnouncementArticle";
import { AnnouncementListCard } from "@/app/(authenticated)/announcements/components/AnnouncementListCard";
import { AnnouncementThumbnail } from "@/app/(authenticated)/announcements/components/AnnouncementThumbnail";
import {
  ANNOUNCEMENT_BODY_MAX_LENGTH,
  ANNOUNCEMENT_MEMBERSHIP_LABELS,
  ANNOUNCEMENT_TARGET_STATUS_LABELS,
  ANNOUNCEMENT_TARGET_STATUSES,
  ANNOUNCEMENT_TITLE_MAX_LENGTH,
} from "@/app/constants/announcements";
import { MEMBERSHIP_TYPES, USER_STATUS } from "@/app/constants/user";
import { insertMarkdownAtSelection } from "@/app/lib/content-image-key";
import { formatDate } from "@/app/lib/format-date";
import type { Announcement, MembershipType, UserStatusType } from "@/app/types";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { AnnouncementImageButton } from "./AnnouncementImageButton";

interface AnnouncementFormProps {
  initialData?: Announcement;
  mode: "create" | "edit";
}

function toggle<T>(values: T[], value: T, checked: boolean): T[] {
  return checked
    ? [...values.filter((v) => v !== value), value]
    : values.filter((v) => v !== value);
}

export function AnnouncementForm({ initialData, mode }: AnnouncementFormProps) {
  const router = useRouter();

  const [title, setTitle] = useState(initialData?.title ?? "");
  const [body, setBody] = useState(initialData?.body ?? "");
  const [imageUrl, setImageUrl] = useState(initialData?.image_url ?? null);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [showPreview, setShowPreview] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const bodyFocusedRef = useRef(false);
  const [targetStatuses, setTargetStatuses] = useState<UserStatusType[]>(
    (initialData?.target_statuses as UserStatusType[] | undefined) ?? [
      ...ANNOUNCEMENT_TARGET_STATUSES,
    ]
  );
  const [allMembershipTypes, setAllMembershipTypes] = useState(
    (initialData?.target_membership_types ?? null) === null
  );
  const [membershipTypes, setMembershipTypes] = useState<MembershipType[]>(
    (initialData?.target_membership_types as MembershipType[] | null | undefined) ?? []
  );
  const [sendEmail, setSendEmail] = useState(initialData?.send_email ?? false);
  const [isPublished, setIsPublished] = useState((initialData?.published_at ?? null) !== null);
  const [isLoading, setIsLoading] = useState(false);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // Trial users have no membership type, so narrowing by type can't target trial users (same
  // condition as the API input validation; surfaced early in the form).
  const membershipConflictsWithTrial =
    !allMembershipTypes && targetStatuses.includes(USER_STATUS.TRIAL);

  const handleUploadingChange = (uploading: boolean) =>
    setUploadingCount((count) => count + (uploading ? 1 : -1));

  const insertBodyImage = (markdownPath: string) => {
    const textarea = bodyRef.current;
    if (!textarea) {
      return;
    }
    // Read the textarea rather than `body`: this runs after the upload, and `body` would be the
    // text from when the file was chosen, dropping anything typed since.
    const current = textarea.value;
    const image = `![画像](${markdownPath})`;
    // Before the first focus the caret position is meaningless, so add the image at the end.
    const { next, caret } = bodyFocusedRef.current
      ? insertMarkdownAtSelection(current, textarea.selectionStart, textarea.selectionEnd, image)
      : insertMarkdownAtSelection(
          current,
          current.length,
          current.length,
          current.trim() ? `\n\n${image}` : image
        );
    setBody(next);
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(caret, caret);
    });
  };

  const handleSubmit = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    setIsLoading(true);
    setMessage(null);

    const payload = {
      title,
      body,
      image_url: imageUrl,
      target_statuses: targetStatuses,
      target_membership_types: allMembershipTypes ? null : membershipTypes,
      send_email: sendEmail,
      is_published: isPublished,
    };

    try {
      const url =
        mode === "create"
          ? "/api/manage/announcements"
          : `/api/manage/announcements/${initialData?.id}`;
      const response = await fetch(url, {
        method: mode === "create" ? "POST" : "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (response.ok) {
        router.push("/manage/announcements");
        router.refresh();
        return;
      }
      const data = await response.json().catch(() => null);
      setMessage({ type: "error", text: data?.error || "保存に失敗しました" });
    } catch {
      setMessage({ type: "error", text: "保存中にエラーが発生しました" });
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <form onSubmit={handleSubmit}>
      <Card>
        <CardContent className="space-y-6 pt-6">
          <div className="space-y-2">
            <Label htmlFor="title">タイトル</Label>
            <Input
              id="title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={ANNOUNCEMENT_TITLE_MAX_LENGTH}
              placeholder="例: 10月のもくもく会のご案内"
              required
            />
          </div>

          <div className="space-y-2">
            <p className="text-sm font-medium">見出し画像（任意）</p>
            {imageUrl && <AnnouncementThumbnail imageUrl={imageUrl} className="w-64" />}
            <div className="flex flex-wrap items-center gap-2">
              <AnnouncementImageButton
                label={imageUrl ? "見出し画像を差し替える" : "見出し画像を選ぶ"}
                onUploaded={(image) => setImageUrl(image.imageUrl)}
                onUploadingChange={handleUploadingChange}
              />
              {imageUrl && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="gap-1.5"
                  onClick={() => setImageUrl(null)}
                >
                  <X className="h-3.5 w-3.5" />
                  見出し画像を外す
                </Button>
              )}
            </div>
            <p className="text-sm text-muted-foreground">
              ホームの「未読のお知らせ」と一覧に小さく、詳細の先頭に大きく表示します。横長（16:9、横幅
              1280px 以上）の画像がおすすめです。
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="body">本文（Markdown）</Label>
            <Textarea
              id="body"
              ref={bodyRef}
              onFocus={() => {
                bodyFocusedRef.current = true;
              }}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              maxLength={ANNOUNCEMENT_BODY_MAX_LENGTH}
              className="min-h-[240px] font-mono text-sm"
              required
            />
            <div className="flex flex-wrap items-center gap-2">
              <AnnouncementImageButton
                label="本文に画像を挿入"
                onUploaded={(image) => insertBodyImage(image.markdownPath)}
                onUploadingChange={handleUploadingChange}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5"
                aria-expanded={showPreview}
                onClick={() => setShowPreview((shown) => !shown)}
              >
                {showPreview ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                {showPreview ? "プレビューを閉じる" : "プレビュー"}
              </Button>
            </div>
            <p className="text-sm text-muted-foreground">
              見出し（#）・箇条書き（-）・太字（**）・リンク（[文字](https://...)）が使えます。
              画像はカーソルの位置に入ります。![画像]
              の「画像」を、画像の説明に書き換えてください（メールと読み上げで使います）。
            </p>
            <p className="text-sm text-muted-foreground">
              画像は PNG / JPEG / WebP /
              GIF（4MB以下）。公開前や対象を絞ったお知らせの画像も、画像の URL
              を知っている人は誰でも見られます。個人情報や、限られた人にだけ見せたい内容は入れないでください。
            </p>
          </div>

          {showPreview && (
            <section
              aria-label="プレビュー"
              className="space-y-4 rounded-md border bg-muted/40 p-4"
            >
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">
                  一覧での見え方（ホームでは、見出し画像とタイトルが小さく並びます）
                </p>
                <AnnouncementListCard
                  title={title.trim() || "（タイトル未入力）"}
                  imageUrl={imageUrl}
                  publishedAt={initialData?.published_at ?? null}
                  isRead={false}
                />
              </div>
              <div className="space-y-2">
                <p className="text-sm text-muted-foreground">詳細での見え方</p>
                <AnnouncementArticle imageUrl={imageUrl} body={body} />
              </div>
            </section>
          )}

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">対象ステータス</legend>
            {ANNOUNCEMENT_TARGET_STATUSES.map((status) => (
              <div key={status} className="flex items-center gap-2">
                <input
                  id={`status-${status}`}
                  type="checkbox"
                  checked={targetStatuses.includes(status)}
                  onChange={(e) =>
                    setTargetStatuses((values) => toggle(values, status, e.target.checked))
                  }
                  className="h-4 w-4 rounded border-input"
                />
                <Label htmlFor={`status-${status}`}>
                  {ANNOUNCEMENT_TARGET_STATUS_LABELS[status]}
                </Label>
              </div>
            ))}
          </fieldset>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">対象の会員種別</legend>
            <div className="flex items-center gap-2">
              <input
                id="membership-all"
                type="checkbox"
                checked={allMembershipTypes}
                onChange={(e) => setAllMembershipTypes(e.target.checked)}
                className="h-4 w-4 rounded border-input"
              />
              <Label htmlFor="membership-all">すべての会員種別</Label>
            </div>
            {!allMembershipTypes &&
              MEMBERSHIP_TYPES.map((type) => (
                <div key={type} className="flex items-center gap-2 pl-6">
                  <input
                    id={`membership-${type}`}
                    type="checkbox"
                    checked={membershipTypes.includes(type)}
                    onChange={(e) =>
                      setMembershipTypes((values) => toggle(values, type, e.target.checked))
                    }
                    className="h-4 w-4 rounded border-input"
                  />
                  <Label htmlFor={`membership-${type}`}>
                    {ANNOUNCEMENT_MEMBERSHIP_LABELS[type]}
                  </Label>
                </div>
              ))}
            {membershipConflictsWithTrial && (
              <p className="text-sm text-destructive">
                お試しユーザーには会員種別が無いため、会員種別を絞るときはお試しユーザーを対象から外してください。
              </p>
            )}
          </fieldset>

          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <input
                id="sendEmail"
                type="checkbox"
                checked={sendEmail}
                onChange={(e) => setSendEmail(e.target.checked)}
                className="h-4 w-4 rounded border-input"
              />
              <Label htmlFor="sendEmail">メールでも送る</Label>
            </div>
            <p className="text-sm text-muted-foreground">
              メールはこの画面からすぐには送らず、公開後の毎朝のバッチ（JST 8 時台）で送ります。
              宛先はこのお知らせがアプリ内で見えるユーザー全員です（運営ロールのユーザーも含みます）。
              対象者が多い日は数日に分けて送ります。配信停止しているユーザーには送りません。
              画像はメールには載らず、本文中の画像は「［画像:
              説明］」の文字になります。大事な内容は文章にも書いてください。
              送信を始めた後に対象を変更した場合は、まだ送っていない対象者にだけ次のバッチから送ります（送信済みの人には再送しません）。
              {initialData?.email_sent_at &&
                `（送信済み: ${formatDate(initialData.email_sent_at)}）`}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <input
              id="isPublished"
              type="checkbox"
              checked={isPublished}
              onChange={(e) => setIsPublished(e.target.checked)}
              className="h-4 w-4 rounded border-input"
            />
            <Label htmlFor="isPublished">公開する</Label>
          </div>

          {message && (
            <Alert variant={message.type === "error" ? "destructive" : "default"}>
              <AlertDescription>{message.text}</AlertDescription>
            </Alert>
          )}

          <div className="flex gap-3">
            <Button
              type="submit"
              disabled={
                isLoading ||
                uploadingCount > 0 ||
                !title.trim() ||
                !body.trim() ||
                targetStatuses.length === 0 ||
                (!allMembershipTypes && membershipTypes.length === 0) ||
                membershipConflictsWithTrial
              }
            >
              {isLoading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Save className="h-4 w-4" />
              )}
              {mode === "create" ? "作成" : "更新"}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => router.push("/manage/announcements")}
            >
              キャンセル
            </Button>
          </div>
        </CardContent>
      </Card>
    </form>
  );
}
