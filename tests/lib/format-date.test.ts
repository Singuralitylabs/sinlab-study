import { describe, expect, it } from "vitest";
import {
  formatDate,
  formatDateLong,
  formatDatePadded,
  formatDateTime,
  formatDateTimeMinute,
  formatShortDate,
  formatUpdatedWithEditor,
} from "@/app/lib/format-date";

// 2026-10-10T23:00:00Z is 08:00 on 10/11 in JST; a UTC server must still show the JST value.
const ISO = "2026-10-10T23:00:00Z";

describe("format-date (JST fixed)", () => {
  it("formats in Asia/Tokyo regardless of the runtime time zone", () => {
    expect(formatDate(ISO)).toBe("2026/10/11");
    expect(formatDatePadded("2026-10-04T15:30:00Z")).toBe("2026/10/05");
    expect(formatDateLong("2026-10-04T15:30:00Z")).toBe("2026年10月5日");
    expect(formatDateTime(ISO)).toBe("2026/10/11 8:00:00");
    expect(formatDateTimeMinute(ISO)).toBe("2026/10/11 08:00");
  });

  it("formatShortDate drops the year only within the current JST year", () => {
    const now = new Date("2026-12-05T00:00:00Z");
    expect(formatShortDate(ISO, now)).toBe("10/11");
    // 2025-12-31T15:00Z is already 2026/1/1 in JST.
    expect(formatShortDate("2025-12-31T15:00:00Z", now)).toBe("1/1");
    expect(formatShortDate("2025-12-31T14:00:00Z", now)).toBe("2025/12/31");
  });

  it("formatUpdatedWithEditor resolves the editor label", () => {
    expect(formatUpdatedWithEditor(ISO, 1, { 1: "管理者" })).toBe("2026/10/11 8:00:00（管理者）");
    expect(formatUpdatedWithEditor(ISO, 2, {})).toBe("2026/10/11 8:00:00（不明）");
    expect(formatUpdatedWithEditor(ISO, null, {}, "初期値")).toBe("2026/10/11 8:00:00（初期値）");
  });
});
