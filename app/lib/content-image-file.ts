import {
  CONTENT_IMAGE_ALLOWED_TYPES,
  CONTENT_IMAGE_MAX_BYTES,
  type ContentImageMimeType,
} from "@/app/constants/storage";

/** Checks an upload for the content-images bucket and returns the extension for its object key. */
export function checkContentImageFile(
  file: File
): { extension: string; error: null } | { extension: null; error: string } {
  const extension = CONTENT_IMAGE_ALLOWED_TYPES[file.type as ContentImageMimeType];
  if (!extension) {
    return { extension: null, error: "PNG、JPEG、WebP、GIF形式の画像のみアップロード可能です" };
  }
  if (file.size > CONTENT_IMAGE_MAX_BYTES) {
    return { extension: null, error: "ファイルサイズは4MB以下にしてください" };
  }
  return { extension, error: null };
}
