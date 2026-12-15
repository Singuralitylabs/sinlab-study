import { act } from "react";

/** The list shows a tile per content; everything else is in the dialog it opens (#636). */
export const recordTiles = () => [
  ...document.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]'),
];

export const recordDialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

export async function closeRecordCard() {
  const close = [...(recordDialog()?.querySelectorAll("button") ?? [])].find(
    (button) => button.textContent === "Close"
  );
  if (close) await act(async () => close.click());
}

/** Opens the card whose tile shows `text`, or else the first card whose dialog does. */
export async function openRecordCard(text: string) {
  const direct = recordTiles().find((tile) => tile.textContent?.includes(text));
  for (const tile of direct ? [direct] : recordTiles()) {
    await closeRecordCard();
    await act(async () => tile.click());
    if (recordDialog()?.textContent?.includes(text)) return;
  }
  throw new Error(`no card shows ${text}`);
}

const menuTrigger = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button[aria-label="ほかの操作"]')].find(
    (button) => button.closest("li")?.textContent?.includes(text)
  );

/** Opens the 「…」 menu of the record showing `text`, opening its card first when needed. */
export async function openRecordMenu(text: string) {
  if (!menuTrigger(text)) await openRecordCard(text);
  const trigger = menuTrigger(text) as HTMLButtonElement;
  await act(async () => {
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    trigger.click();
  });
}

export const buttonByExactText = (text: string) =>
  [...document.querySelectorAll("button")].find((button) => button.textContent === text);
