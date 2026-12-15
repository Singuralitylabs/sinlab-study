import { USER_ROLE, USER_ROLES } from "@/app/constants/user";

export function checkAdminPermissions(role: string | null): boolean {
  return role === USER_ROLE.ADMIN;
}

export function checkContentPermissions(role: string | null): boolean {
  return role === USER_ROLE.ADMIN || role === USER_ROLE.MAINTAINER;
}

export function checkInstructorPermissions(role: string | null): boolean {
  return role === USER_ROLE.ADMIN || role === USER_ROLE.MAINTAINER;
}

/** Learners take the courses; staff (admin / maintainer) run them and get no learning emails. */
export function isLearnerRole(role: string | null): boolean {
  return role === USER_ROLE.MEMBER;
}

/**
 * Staff keep their own review list too, to check it behaves as learners see it. Weekly digests and
 * push still use isLearnerRole(), so staff test records never reach learner-facing counts.
 */
export function canUseReviewList(role: string | null): boolean {
  return USER_ROLES.some((allowed) => allowed === role);
}
