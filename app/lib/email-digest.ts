import { USER_STATUS } from "@/app/constants/user";
import { splitThemesByActivity, type ThemeCounts } from "@/app/lib/theme-progress";
import { firstPerTheme } from "@/app/lib/theme-starts";
import type { ContentType, UserRoleType, UserStatusType } from "@/app/types";

/**
 * Pure functions deciding periodic mail (GET /api/cron/email-digest) targets; no DB or sending
 * dependency. All dates are JST calendar dates (YYYY-MM-DD). Japan has no DST, so UTC + 9h gives
 * the JST calendar date.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

export function toJstDateString(date: Date): string {
  return new Date(date.getTime() + JST_OFFSET_MS).toISOString().slice(0, 10);
}

function dateStringToUtcMs(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

export function addDays(date: string, days: number): string {
  return new Date(dateStringToUtcMs(date) + days * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((dateStringToUtcMs(to) - dateStringToUtcMs(from)) / DAY_MS);
}

/**
 * Most recent send day (on or before the date) for the configured send weekday (0 = Sunday ...
 * 6 = Saturday). It is the weekly digest's reference_key; the "last week" it reports is the 7 days
 * ending the day before it.
 */
export function cycleStartOf(date: string, sendWeekday: number): string {
  const dayOfWeek = new Date(dateStringToUtcMs(date)).getUTCDay();
  return addDays(date, -((dayOfWeek - sendWeekday + 7) % 7));
}

export function jstStartOfDayIso(date: string): string {
  return new Date(dateStringToUtcMs(date) - JST_OFFSET_MS).toISOString();
}

/**
 * Compare timestamps as instants. PostgREST returns `+00:00` with variable fractional digits while
 * `toISOString()` returns `.000Z`, so string comparison flips at the same second (`+` < `.`).
 */
export function isBefore(a: string, b: string): boolean {
  return Date.parse(a) < Date.parse(b);
}

export function isSameOrAfter(a: string, b: string): boolean {
  return Date.parse(a) >= Date.parse(b);
}

/**
 * Days since sign-up: users.created_at rounded to the JST calendar date, with the sign-up date as
 * day 0 (e.g. a user who signs up 10/1 23:30 JST has day 7 on 10/8).
 */
export function daysSinceSignup(createdAt: string, today: string): number {
  return daysBetween(toJstDateString(new Date(createdAt)), today);
}

/**
 * Whether the sign-up date makes the user eligible for the weekly digest: only users who could use
 * all of last week (Mon-Sun), i.e. signed up on or before last week's Monday (JST). Avoids sending
 * "no activity last week" to someone who signed up mid-week.
 */
export function coversPreviousWeek(createdAt: string, weekStart: string): boolean {
  return daysSinceSignup(createdAt, weekStart) >= 7;
}

export type DigestUser = {
  userId: number;
  /** Resolved send-to address (`notification_email ?? email`), not necessarily `users.email`. */
  email: string;
  displayName: string;
  status: UserStatusType;
  membershipType: string | null;
  /** Only announcements go to admin / maintainer; the learning emails are for members (10.7). */
  role: UserRoleType;
  createdAt: string;
};

export type MilestoneEmail = { user: DigestUser; day: number };

/**
 * Decides targets for the two "N days since sign-up" mails. trial_nurture: status = trial and today
 * is one of `trialNurtureDays`. inactivity_reminder: today is one of `inactivityReminderDays` (the
 * caller checks for activity via user_progress / submissions); users who get trial_nurture the same
 * day are excluded. A disabled kind is passed as null and never targeted. Days missed because the
 * daily run failed or hit the cap aren't picked up later (only exactly day N is checked).
 */
export function planMilestoneEmails(
  users: DigestUser[],
  today: string,
  days: { trialNurture: readonly number[] | null; inactivityReminder: readonly number[] | null }
): {
  trialNurture: MilestoneEmail[];
  inactivityCandidates: MilestoneEmail[];
} {
  const trialNurture: MilestoneEmail[] = [];
  const inactivityCandidates: MilestoneEmail[] = [];

  for (const user of users) {
    const day = daysSinceSignup(user.createdAt, today);
    if (user.status === USER_STATUS.TRIAL && days.trialNurture?.includes(day)) {
      trialNurture.push({ user, day });
      continue;
    }
    if (days.inactivityReminder?.includes(day)) {
      inactivityCandidates.push({ user, day });
    }
  }

  return { trialNurture, inactivityCandidates };
}

export type DigestContent = {
  id: number;
  title: string;
  themeId: number;
  path: string;
  themeName: string;
  isOpenToTrial: boolean;
  contentType: ContentType;
};

export function visibleContentsFor(
  contents: DigestContent[],
  status: UserStatusType
): DigestContent[] {
  return status === USER_STATUS.TRIAL ? contents.filter((c) => c.isOpenToTrial) : contents;
}

export type ActiveThemeLine = {
  themeName: string;
  completedContents: number;
  totalContents: number;
};

/**
 * The next content and the themes the learner is in the middle of. The next content is the first
 * incomplete one (learning order) of the active theme with the most recent completion; a learner
 * with no active theme gets the first incomplete overall. Theme state comes from
 * splitThemesByActivity() over the visible contents, so a trial learner is judged on the
 * trial-open denominator.
 * `completedAtByContentId` is epoch ms; a missing time ranks oldest.
 */
export function resolveNextContent(
  visibleContents: DigestContent[],
  completedContentIds: ReadonlySet<number>,
  completedAtByContentId: ReadonlyMap<number, number> = new Map()
): { next: DigestContent | null; remaining: number; activeThemes: ActiveThemeLine[] } {
  const incomplete = visibleContents.filter((c) => !completedContentIds.has(c.id));

  const themes = new Map<
    number,
    ThemeCounts & {
      themeName: string;
      lastCompletedAt: number;
      firstIncomplete: DigestContent | null;
    }
  >();
  for (const content of visibleContents) {
    const theme = themes.get(content.themeId) ?? {
      themeName: content.themeName,
      totalContents: 0,
      completedContents: 0,
      lastCompletedAt: Number.NEGATIVE_INFINITY,
      firstIncomplete: null,
    };
    theme.totalContents += 1;
    if (completedContentIds.has(content.id)) {
      theme.completedContents += 1;
      theme.lastCompletedAt = Math.max(
        theme.lastCompletedAt,
        completedAtByContentId.get(content.id) ?? 0
      );
    } else if (!theme.firstIncomplete) {
      theme.firstIncomplete = content;
    }
    themes.set(content.themeId, theme);
  }

  // Array.sort is stable, so themes with equal recency keep splitThemesByActivity()'s order
  // (completion rate, highest first).
  const active = splitThemesByActivity([...themes.values()]).active.sort(
    (a, b) => b.lastCompletedAt - a.lastCompletedAt
  );

  return {
    // An active theme is started and unfinished, so it always has an incomplete content.
    next: active[0]?.firstIncomplete ?? incomplete[0] ?? null,
    remaining: incomplete.length,
    activeThemes: active.map(({ themeName, completedContents, totalContents }) => ({
      themeName,
      completedContents,
      totalContents,
    })),
  };
}

/**
 * Send the weekly digest to users with at least one completion or submission in the last week, or
 * who still have visible incomplete content.
 */
export function isWeeklyDigestTarget(params: {
  completedLastWeek: number;
  submittedLastWeek: number;
  remainingContents: number;
}): boolean {
  return (
    params.completedLastWeek > 0 || params.submittedLastWeek > 0 || params.remainingContents > 0
  );
}

/** The first exercise of each theme in learning order; pass contents the learner may see. */
export function firstExercisePerTheme(contents: DigestContent[]): DigestContent[] {
  return firstPerTheme(contents.filter((c) => c.contentType === "exercise"));
}

export function lockedThemeNames(contents: DigestContent[]): string[] {
  return [...new Set(contents.filter((c) => !c.isOpenToTrial).map((c) => c.themeName))];
}
