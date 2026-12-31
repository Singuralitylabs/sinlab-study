import { Hourglass } from "lucide-react";

/** Marks a coming-soon theme on the top right of its image (#680). The parent must be `relative`. */
export function ComingSoonImageBadge({ size = "sm" }: { size?: "sm" | "lg" }) {
  // Small on phones and cards: a larger badge covers the course title drawn in the thumbnails.
  const sizeClass = size === "lg" ? "sm:top-3 sm:right-3 sm:px-4 sm:py-1.5 sm:text-base" : "";
  return (
    <span
      className={`absolute top-2 right-2 inline-flex items-center gap-1 rounded-full border-2 border-white bg-amber-400 px-2 py-0.5 text-xs font-bold text-amber-950 shadow-md ${sizeClass}`}
    >
      <Hourglass className="size-[1em]" aria-hidden="true" />
      準備中
    </span>
  );
}
