import { MarkdownRenderer } from "@/app/components/MarkdownRenderer";
import { buildAnnotationExcerpt, formatAnnotationRange } from "@/app/lib/review-annotations";
import type { CodeFile, ReviewAnnotation, ReviewRequirementResult } from "@/app/types";
import { cn } from "@/lib/utils";

interface ReviewAnnotationsProps {
  annotations: readonly ReviewAnnotation[];
  /** The reviewed submission. Omitted or mismatched files fall back to the line numbers only. */
  codeFiles?: readonly CodeFile[] | null;
  requirements: readonly ReviewRequirementResult[];
}

export function ReviewAnnotations({
  annotations,
  codeFiles,
  requirements,
}: ReviewAnnotationsProps) {
  if (annotations.length === 0) {
    return null;
  }
  const requirementNames = new Map(
    requirements.map((requirement) => [requirement.key, requirement.name ?? requirement.key])
  );

  return (
    <section>
      <h4 className="mb-2 font-semibold">指摘箇所</h4>
      <ol className="space-y-3">
        {annotations.map((annotation, index) => {
          const excerpt = codeFiles ? buildAnnotationExcerpt(annotation, codeFiles) : null;
          const requirementName = annotation.requirement_key
            ? requirementNames.get(annotation.requirement_key)
            : undefined;
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: the list is never reordered and two findings may share a range
            <li key={index} className="min-w-0 rounded-md border">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 border-b bg-muted/40 px-3 py-1.5 text-xs">
                <span className="min-w-0 break-all font-mono font-medium">{annotation.file}</span>
                <span className="text-muted-foreground">{formatAnnotationRange(annotation)}</span>
                {requirementName && (
                  <span className="min-w-0 break-words text-muted-foreground">
                    （{requirementName}）
                  </span>
                )}
              </div>
              {excerpt && (
                <pre className="max-w-full overflow-x-auto border-b bg-muted py-1 font-mono text-xs leading-5">
                  {excerpt.map((line) => (
                    <div
                      key={line.number}
                      className={cn(
                        "flex min-w-max pr-3",
                        line.marked && "bg-amber-200/60 dark:bg-amber-500/25"
                      )}
                    >
                      <span
                        className={cn(
                          "w-12 shrink-0 select-none border-l-4 pr-3 text-right text-muted-foreground",
                          line.marked ? "border-amber-500" : "border-transparent"
                        )}
                      >
                        {line.number}
                      </span>
                      <span className="whitespace-pre">{line.text || " "}</span>
                    </div>
                  ))}
                </pre>
              )}
              <div className="px-3 py-2">
                <MarkdownRenderer content={annotation.comment} className="prose-sm" />
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
