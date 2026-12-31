"use client";

import { Eye, EyeOff, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { Fragment, useEffect, useMemo, useState } from "react";
import { type BulkPhaseAction, MAX_BULK_PHASE_IDS } from "@/app/constants/content";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export interface PhaseBulkRow {
  id: number;
  name: string;
  displayOrder: number | null;
  isPublished: boolean;
  isAppendix: boolean;
  contentCount: number;
  publishedContentCount: number;
}

export interface PhaseBulkGroup {
  key: string;
  label: string;
  themePublished: boolean;
  /** Unpublished but shown as coming soon: learners see its phase names either way (#678). */
  themeComingSoon: boolean;
  phases: PhaseBulkRow[];
}

const SELECT_CLASS_NAME =
  "h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-xs";

export function PhasesBulkTable({ groups }: { groups: PhaseBulkGroup[] }) {
  const router = useRouter();
  const [themeFilter, setThemeFilter] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<BulkPhaseAction | null>(null);

  const visibleGroups = useMemo(
    () => (themeFilter ? groups.filter((group) => group.key === themeFilter) : groups),
    [groups, themeFilter]
  );
  const visiblePhases = useMemo(
    () => visibleGroups.flatMap((group) => group.phases),
    [visibleGroups]
  );
  const visibleIds = useMemo(() => visiblePhases.map((phase) => phase.id), [visiblePhases]);

  // Drop selections hidden by the filter or gone after a refresh, so a bulk action never touches
  // phases the admin can no longer see.
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const visible = new Set(visibleIds);
      const next = new Set([...prev].filter((id) => visible.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [visibleIds]);

  const selectedPhases = visiblePhases.filter((phase) => selectedIds.has(phase.id));
  const selectedCount = selectedPhases.length;
  const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));

  // Unpublishing a live phase removes it from learners and changes their completion rate.
  const publishedSelected = selectedPhases.filter((phase) => phase.isPublished);
  const affectedContentCount = publishedSelected.reduce(
    (sum, phase) => sum + phase.publishedContentCount,
    0
  );
  const unpublishKeepsHeading = visibleGroups.some(
    (group) =>
      group.themeComingSoon &&
      group.phases.some((phase) => phase.isPublished && selectedIds.has(phase.id))
  );
  // Publishing a phase with no published contents shows learners an empty phase.
  const emptyToPublish = selectedPhases.filter(
    (phase) => !phase.isPublished && phase.publishedContentCount === 0
  );

  function setMany(ids: number[], checked: boolean) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  function requestAction(action: BulkPhaseAction) {
    setErrorMessage(null);
    const needsConfirm =
      action === "unpublish" ? publishedSelected.length > 0 : emptyToPublish.length > 0;
    if (needsConfirm) {
      setConfirmAction(action);
    } else {
      void runBulkAction(action);
    }
  }

  async function runBulkAction(action: BulkPhaseAction) {
    setIsLoading(true);
    setErrorMessage(null);
    const ids = selectedPhases.map((phase) => phase.id);
    const processedIds: number[] = [];
    // Earlier chunks are already written, so deselect and refresh them even if a later one fails.
    const settlePartialSuccess = () => {
      if (processedIds.length === 0) return;
      setMany(processedIds, false);
      router.refresh();
    };
    try {
      let totalUpdated = 0;
      for (let i = 0; i < ids.length; i += MAX_BULK_PHASE_IDS) {
        const chunk = ids.slice(i, i + MAX_BULK_PHASE_IDS);
        const response = await fetch("/api/manage/phases/bulk", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: chunk, action }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          setErrorMessage(data.error || "一括操作に失敗しました");
          settlePartialSuccess();
          return;
        }
        totalUpdated += typeof data.updated === "number" ? data.updated : 0;
        processedIds.push(...chunk);
      }

      setSelectedIds(new Set());
      setConfirmAction(null);
      router.refresh();
      if (totalUpdated < ids.length) {
        setErrorMessage(
          `${ids.length}件中${ids.length - totalUpdated}件は更新できませんでした（他の操作により既に削除されている可能性があります）`
        );
      }
    } catch {
      setErrorMessage("一括操作中にエラーが発生しました");
      settlePartialSuccess();
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="max-w-xs space-y-1">
        <Label htmlFor="phase-bulk-theme">テーマ</Label>
        <select
          id="phase-bulk-theme"
          value={themeFilter}
          onChange={(e) => setThemeFilter(e.target.value)}
          className={SELECT_CLASS_NAME}
        >
          <option value="">すべて</option>
          {groups.map((group) => (
            <option key={group.key} value={group.key}>
              {group.label}
            </option>
          ))}
        </select>
      </div>

      {errorMessage && confirmAction === null && (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage}</AlertDescription>
        </Alert>
      )}

      {selectedCount > 0 && (
        <Card className="p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{selectedCount}件選択中</span>
            <Button
              size="sm"
              variant="outline"
              disabled={isLoading}
              onClick={() => requestAction("publish")}
            >
              公開
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={isLoading}
              onClick={() => requestAction("unpublish")}
            >
              非公開
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={isLoading}
              onClick={() => setSelectedIds(new Set())}
            >
              選択解除
            </Button>
            {isLoading && <Loader2 className="h-4 w-4 animate-spin" />}
          </div>
        </Card>
      )}

      <Card>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">
                <Checkbox
                  checked={allSelected}
                  onCheckedChange={(checked) => setMany(visibleIds, checked === true)}
                  disabled={isLoading}
                  aria-label="全選択"
                />
              </TableHead>
              <TableHead className="w-16">順序</TableHead>
              <TableHead>フェーズ</TableHead>
              <TableHead className="w-28">状態</TableHead>
              <TableHead className="w-40">公開中のコンテンツ</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visibleGroups.map((group) => {
              const groupIds = group.phases.map((phase) => phase.id);
              const groupAllSelected =
                groupIds.length > 0 && groupIds.every((id) => selectedIds.has(id));
              return (
                <Fragment key={group.key}>
                  <TableRow className="bg-muted/50 hover:bg-muted/50">
                    <TableCell>
                      <Checkbox
                        checked={groupAllSelected}
                        onCheckedChange={(checked) => setMany(groupIds, checked === true)}
                        disabled={isLoading}
                        aria-label={`${group.label}を全選択`}
                      />
                    </TableCell>
                    <TableCell colSpan={4} className="text-sm font-medium">
                      {group.label}
                      <span className="ml-2 font-normal text-muted-foreground">
                        （{group.phases.length}件）
                      </span>
                      {!group.themePublished && (
                        <Badge variant="outline" className="ml-2 font-normal">
                          {group.themeComingSoon
                            ? "テーマ準備中（非公開のフェーズも、名前と説明が受講生に見えます）"
                            : "テーマ非公開（フェーズを公開しても受講生には見えません）"}
                        </Badge>
                      )}
                    </TableCell>
                  </TableRow>
                  {group.phases.map((phase) => (
                    <TableRow key={phase.id}>
                      <TableCell>
                        <Checkbox
                          checked={selectedIds.has(phase.id)}
                          onCheckedChange={(checked) => setMany([phase.id], checked === true)}
                          disabled={isLoading}
                          aria-label={`${phase.name}を選択`}
                        />
                      </TableCell>
                      <TableCell className="text-sm">{phase.displayOrder ?? "-"}</TableCell>
                      <TableCell className="font-medium">
                        <span className="line-clamp-1">
                          {phase.name}
                          {phase.isAppendix && (
                            <Badge variant="outline" className="ml-2 font-normal">
                              付録
                            </Badge>
                          )}
                        </span>
                      </TableCell>
                      <TableCell>
                        {phase.isPublished ? (
                          <Badge variant="secondary" className="gap-1 bg-success/10 text-success">
                            <Eye className="h-3 w-3" />
                            公開
                          </Badge>
                        ) : (
                          <Badge variant="secondary" className="gap-1">
                            <EyeOff className="h-3 w-3" />
                            非公開
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell className="text-sm">
                        {phase.publishedContentCount} / {phase.contentCount}件
                      </TableCell>
                    </TableRow>
                  ))}
                </Fragment>
              );
            })}
          </TableBody>
        </Table>
      </Card>

      <Dialog
        open={confirmAction !== null}
        onOpenChange={(open) => {
          if (!open && !isLoading) setConfirmAction(null);
        }}
      >
        <DialogContent>
          {confirmAction === "unpublish" ? (
            <DialogHeader>
              <DialogTitle>{selectedCount}件のフェーズを非公開にしますか？</DialogTitle>
              <DialogDescription>
                公開中のフェーズ{publishedSelected.length}件（公開中のコンテンツ
                {affectedContentCount}
                件）が受講生の画面から消え、完了率や修了の判定が変わります。受講生の進捗・提出は消えず、フェーズを公開に戻せば元の表示に戻ります。
                {unpublishKeepsHeading &&
                  "準備中として表示しているテーマのフェーズは、非公開にしても名前と説明が受講生に見えます。"}
              </DialogDescription>
            </DialogHeader>
          ) : (
            <DialogHeader>
              <DialogTitle>{selectedCount}件のフェーズを公開しますか？</DialogTitle>
              <DialogDescription>
                次のフェーズには公開中のコンテンツがないため、受講生には空のフェーズとして表示されます。
              </DialogDescription>
            </DialogHeader>
          )}
          <ul className="max-h-48 list-disc space-y-1 overflow-y-auto pl-5 text-sm">
            {(confirmAction === "unpublish" ? publishedSelected : emptyToPublish).map((phase) => (
              <li key={phase.id}>
                {phase.name}
                {confirmAction === "unpublish" && (
                  <span className="text-muted-foreground">
                    （公開中のコンテンツ{phase.publishedContentCount}件）
                  </span>
                )}
              </li>
            ))}
          </ul>
          {errorMessage && (
            <Alert variant="destructive">
              <AlertDescription>{errorMessage}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={isLoading} onClick={() => setConfirmAction(null)}>
              キャンセル
            </Button>
            <Button
              variant={confirmAction === "unpublish" ? "destructive" : "default"}
              disabled={isLoading}
              onClick={() => confirmAction && runBulkAction(confirmAction)}
            >
              {isLoading && <Loader2 className="h-4 w-4 animate-spin" />}
              {confirmAction === "unpublish" ? "非公開にする" : "公開する"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
