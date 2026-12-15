import { describe, expect, it } from "vitest";
import {
  canUseReviewList,
  checkAdminPermissions,
  checkContentPermissions,
  checkInstructorPermissions,
} from "@/app/services/auth/permissions";

describe("checkAdminPermissions", () => {
  it("admin ロールは true を返す", () => {
    expect(checkAdminPermissions("admin")).toBe(true);
  });

  it("maintainer ロールは false を返す", () => {
    expect(checkAdminPermissions("maintainer")).toBe(false);
  });

  it("member ロールは false を返す", () => {
    expect(checkAdminPermissions("member")).toBe(false);
  });

  it("未知のロールは false を返す", () => {
    expect(checkAdminPermissions("unknown")).toBe(false);
  });
});

describe("checkContentPermissions", () => {
  it("admin ロールは true を返す", () => {
    expect(checkContentPermissions("admin")).toBe(true);
  });

  it("maintainer ロールは true を返す", () => {
    expect(checkContentPermissions("maintainer")).toBe(true);
  });

  it("member ロールは false を返す", () => {
    expect(checkContentPermissions("member")).toBe(false);
  });

  it("未知のロールは false を返す", () => {
    expect(checkContentPermissions("unknown")).toBe(false);
  });
});

describe("checkInstructorPermissions", () => {
  it("admin ロールは true を返す", () => {
    expect(checkInstructorPermissions("admin")).toBe(true);
  });

  it("maintainer ロールは true を返す", () => {
    expect(checkInstructorPermissions("maintainer")).toBe(true);
  });

  it("member ロールは false を返す", () => {
    expect(checkInstructorPermissions("member")).toBe(false);
  });

  it("未知のロールは false を返す", () => {
    expect(checkInstructorPermissions("unknown")).toBe(false);
  });
});

describe("canUseReviewList", () => {
  it("admin / maintainer / member は true を返す（管理者も自分の復習リストで動きを確かめられる）", () => {
    expect(canUseReviewList("admin")).toBe(true);
    expect(canUseReviewList("maintainer")).toBe(true);
    expect(canUseReviewList("member")).toBe(true);
  });

  it("null・未知のロールは false を返す（リンク先の無いナビを出さない）", () => {
    expect(canUseReviewList(null)).toBe(false);
    expect(canUseReviewList("unknown")).toBe(false);
  });
});
