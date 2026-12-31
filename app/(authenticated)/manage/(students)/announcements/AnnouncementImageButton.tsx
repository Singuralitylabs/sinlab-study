"use client";

import { ImagePlus, Loader2 } from "lucide-react";
import { useRef, useState } from "react";
import { checkContentImageFile } from "@/app/lib/content-image-file";
import { Button } from "@/components/ui/button";

export type UploadedAnnouncementImage = { markdownPath: string; imageUrl: string };

interface AnnouncementImageButtonProps {
  label: string;
  onUploaded: (image: UploadedAnnouncementImage) => void;
  /** Lets the form block saving meanwhile; saving would leave the page and lose the image. */
  onUploadingChange: (uploading: boolean) => void;
}

export function AnnouncementImageButton({
  label,
  onUploaded,
  onUploadingChange,
}: AnnouncementImageButtonProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) {
      return;
    }
    // Checked here too because a body over Vercel's limit never reaches the API's own message.
    const { error: fileError } = checkContentImageFile(file);
    setError(fileError);
    if (fileError) {
      input.value = "";
      return;
    }
    setIsUploading(true);
    onUploadingChange(true);
    try {
      const formData = new FormData();
      formData.append("file", file);
      const response = await fetch("/api/manage/announcements/images", {
        method: "POST",
        body: formData,
      });
      const data = (await response.json().catch(() => null)) as
        | (Partial<UploadedAnnouncementImage> & { error?: string })
        | null;
      if (!response.ok || !data?.markdownPath || !data.imageUrl) {
        setError(data?.error || "画像のアップロードに失敗しました");
        return;
      }
      onUploaded({ markdownPath: data.markdownPath, imageUrl: data.imageUrl });
    } catch {
      setError("画像のアップロード中にエラーが発生しました");
    } finally {
      setIsUploading(false);
      onUploadingChange(false);
      // Without the reset, choosing the same file again fires no change event.
      input.value = "";
    }
  };

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="gap-1.5"
        onClick={() => inputRef.current?.click()}
        disabled={isUploading}
      >
        {isUploading ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <ImagePlus className="h-3.5 w-3.5" />
        )}
        {isUploading ? "アップロード中..." : label}
      </Button>
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        className="hidden"
        aria-label={label}
        onChange={handleSelect}
      />
      {error && (
        <p role="alert" className="w-full text-sm text-destructive">
          {error}
        </p>
      )}
    </>
  );
}
