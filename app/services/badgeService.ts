import { eq, and, sql } from "drizzle-orm";
import { db } from "~/db";
import {
  userBadges,
  courses,
  modules,
  lessons,
  lessonProgress,
  quizzes,
  quizAttempts,
  enrollments,
  BadgeType,
  LessonProgressStatus,
} from "~/db/schema";
import {
  findEnrollment,
  markEnrollmentComplete,
  setEnrollmentCompletedAtIfUnset,
} from "./enrollmentService";

// ─── Badge Service ───
// Awards badges for course completion and module mastery. Badges are
// never revoked or re-evaluated once stored; the unique index on
// (userId, type, targetId) guarantees each is awarded at most once.

export type AwardedBadge = {
  type: BadgeType;
  /** The course id for course_completed badges, the module id otherwise. */
  targetId: number;
  title: string;
  courseTitle: string;
  /** Set for module_mastered badges. */
  moduleTitle?: string;
};

/**
 * Evaluates the course containing `lessonId` for `userId`, stores any newly
 * qualified badges, and returns only the badges this call awarded. Awards
 * nothing if the user is not enrolled in the course.
 */
export function awardBadgesForLesson(
  userId: number,
  lessonId: number
): AwardedBadge[] {
  const context = db
    .select({
      moduleId: modules.id,
      moduleTitle: modules.title,
      courseId: courses.id,
      courseTitle: courses.title,
    })
    .from(lessons)
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .innerJoin(courses, eq(modules.courseId, courses.id))
    .where(eq(lessons.id, lessonId))
    .get();
  if (!context) return [];

  if (!findEnrollment(userId, context.courseId)) return [];

  const { moduleId, moduleTitle, courseId, courseTitle } = context;
  const awarded: AwardedBadge[] = [];

  if (
    moduleMasteredAt(userId, moduleId) &&
    insertBadge(userId, BadgeType.ModuleMastered, moduleId)
  ) {
    awarded.push({
      type: BadgeType.ModuleMastered,
      targetId: moduleId,
      title: badgeTitle(BadgeType.ModuleMastered, courseTitle, moduleTitle),
      courseTitle,
      moduleTitle,
    });
  }

  if (
    courseCompletion(userId, courseId) &&
    insertBadge(userId, BadgeType.CourseCompleted, courseId)
  ) {
    markEnrollmentComplete(userId, courseId);
    awarded.push({
      type: BadgeType.CourseCompleted,
      targetId: courseId,
      title: badgeTitle(BadgeType.CourseCompleted, courseTitle),
      courseTitle,
    });
  }

  return awarded;
}

export type BackfilledBadge = {
  userId: number;
  type: BadgeType;
  targetId: number;
  awardedAt: string;
};

/**
 * Scans every enrollment and stores each badge the existing data qualifies
 * for, dated to when it was actually achieved. A completed course whose lesson
 * completion times are missing is dated to the enrollment's completion time,
 * or to now if that is missing too. Returns only the badges this call stored,
 * so a repeat run returns nothing.
 */
export function backfillBadges(): BackfilledBadge[] {
  const awarded: BackfilledBadge[] = [];
  const allEnrollments = db
    .select({
      userId: enrollments.userId,
      courseId: enrollments.courseId,
      completedAt: enrollments.completedAt,
    })
    .from(enrollments)
    .all();

  for (const enrollment of allEnrollments) {
    const { userId, courseId } = enrollment;
    const courseModules = db
      .select({ id: modules.id })
      .from(modules)
      .where(eq(modules.courseId, courseId))
      .all();
    for (const { id: moduleId } of courseModules) {
      const masteredAt = moduleMasteredAt(userId, moduleId);
      if (
        masteredAt &&
        insertBadge(userId, BadgeType.ModuleMastered, moduleId, masteredAt)
      ) {
        awarded.push({
          userId,
          type: BadgeType.ModuleMastered,
          targetId: moduleId,
          awardedAt: masteredAt,
        });
      }
    }

    const completion = courseCompletion(userId, courseId);
    if (!completion) continue;
    const completedAt =
      completion.lastLessonCompletedAt ??
      enrollment.completedAt ??
      new Date().toISOString();

    setEnrollmentCompletedAtIfUnset(userId, courseId, completedAt);

    if (insertBadge(userId, BadgeType.CourseCompleted, courseId, completedAt)) {
      awarded.push({
        userId,
        type: BadgeType.CourseCompleted,
        targetId: courseId,
        awardedAt: completedAt,
      });
    }
  }

  return awarded;
}

// A course qualifies when it has at least one lesson and every lesson is
// completed by the user; quizzes are not required. Returns null when it does
// not qualify, otherwise the latest recorded lesson completion time (null if
// no completed lesson has a timestamp).
function courseCompletion(userId: number, courseId: number) {
  const rows = db
    .select({
      status: lessonProgress.status,
      completedAt: lessonProgress.completedAt,
    })
    .from(lessons)
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .leftJoin(
      lessonProgress,
      and(
        eq(lessonProgress.lessonId, lessons.id),
        eq(lessonProgress.userId, userId)
      )
    )
    .where(eq(modules.courseId, courseId))
    .all();

  if (
    rows.length === 0 ||
    !rows.every((row) => row.status === LessonProgressStatus.Completed)
  ) {
    return null;
  }
  return { lastLessonCompletedAt: latest(rows.map((row) => row.completedAt)) };
}

// A module qualifies when it has at least one quiz and every quiz has at least
// one passing attempt by the user; later failed attempts do not matter.
// Returns null when it does not qualify, otherwise the latest of each quiz's
// earliest passing attempt (attemptedAt is never null).
function moduleMasteredAt(userId: number, moduleId: number) {
  const rows = db
    .select({ quizId: quizzes.id, attemptedAt: quizAttempts.attemptedAt })
    .from(quizzes)
    .innerJoin(lessons, eq(quizzes.lessonId, lessons.id))
    .leftJoin(
      quizAttempts,
      and(
        eq(quizAttempts.quizId, quizzes.id),
        eq(quizAttempts.userId, userId),
        eq(quizAttempts.passed, true)
      )
    )
    .where(eq(lessons.moduleId, moduleId))
    .all();

  const firstPassByQuiz = new Map<number, string | null>();
  for (const { quizId, attemptedAt } of rows) {
    const current = firstPassByQuiz.get(quizId) ?? null;
    if (attemptedAt && (!current || attemptedAt < current)) {
      firstPassByQuiz.set(quizId, attemptedAt);
    } else if (!firstPassByQuiz.has(quizId)) {
      firstPassByQuiz.set(quizId, null);
    }
  }

  const firstPasses = [...firstPassByQuiz.values()];
  if (firstPasses.length === 0 || firstPasses.some((ts) => ts === null)) {
    return null;
  }
  return latest(firstPasses);
}

// The display title shared by toasts and the dashboard.
function badgeTitle(
  type: BadgeType,
  courseTitle: string,
  moduleTitle?: string | null
) {
  return type === BadgeType.ModuleMastered
    ? `Mastered: ${moduleTitle}`
    : `Completed: ${courseTitle}`;
}

// ISO-8601 strings sort chronologically. Null entries are ignored.
function latest(timestamps: (string | null)[]) {
  let result: string | null = null;
  for (const ts of timestamps) {
    if (ts && (!result || ts > result)) result = ts;
  }
  return result;
}

// Returns true when a new badge row was stored, false if the user already
// held it. `awardedAt` defaults to now.
function insertBadge(
  userId: number,
  type: BadgeType,
  targetId: number,
  awardedAt?: string
) {
  const inserted = db
    .insert(userBadges)
    .values({ userId, type, targetId, ...(awardedAt && { awardedAt }) })
    .onConflictDoNothing()
    .returning()
    .get();
  return !!inserted;
}

// ─── Achievements ───

export type UserBadge = {
  type: BadgeType;
  title: string;
  awardedAt: string;
};

export type CourseBadgeGroup = {
  courseId: number;
  courseTitle: string;
  badges: UserBadge[];
};

/**
 * Returns every badge `userId` holds, with display data, grouped by course.
 * Badges within a group, and the groups themselves, are ordered by earliest
 * award. A badge whose course or module has since been deleted has no display
 * data to show and is omitted (the badge row itself is kept).
 */
export function getBadgesForUser(userId: number): CourseBadgeGroup[] {
  const courseBadges = db
    .select({
      id: userBadges.id,
      type: userBadges.type,
      awardedAt: userBadges.awardedAt,
      courseId: courses.id,
      courseTitle: courses.title,
      moduleTitle: sql<string | null>`null`,
    })
    .from(userBadges)
    .innerJoin(courses, eq(userBadges.targetId, courses.id))
    .where(
      and(
        eq(userBadges.userId, userId),
        eq(userBadges.type, BadgeType.CourseCompleted)
      )
    )
    .all();

  const moduleBadges = db
    .select({
      id: userBadges.id,
      type: userBadges.type,
      awardedAt: userBadges.awardedAt,
      courseId: courses.id,
      courseTitle: courses.title,
      moduleTitle: modules.title,
    })
    .from(userBadges)
    .innerJoin(modules, eq(userBadges.targetId, modules.id))
    .innerJoin(courses, eq(modules.courseId, courses.id))
    .where(
      and(
        eq(userBadges.userId, userId),
        eq(userBadges.type, BadgeType.ModuleMastered)
      )
    )
    .all();

  const rows = [...courseBadges, ...moduleBadges].sort(
    (a, b) => a.awardedAt.localeCompare(b.awardedAt) || a.id - b.id
  );

  const groups = new Map<number, CourseBadgeGroup>();
  for (const row of rows) {
    let group = groups.get(row.courseId);
    if (!group) {
      group = { courseId: row.courseId, courseTitle: row.courseTitle, badges: [] };
      groups.set(row.courseId, group);
    }
    group.badges.push({
      type: row.type,
      title: badgeTitle(row.type, row.courseTitle, row.moduleTitle),
      awardedAt: row.awardedAt,
    });
  }
  return [...groups.values()];
}
