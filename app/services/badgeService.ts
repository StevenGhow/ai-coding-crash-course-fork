import { eq, and } from "drizzle-orm";
import { db } from "~/db";
import {
  userBadges,
  courses,
  modules,
  lessons,
  lessonProgress,
  quizzes,
  quizAttempts,
  BadgeType,
  LessonProgressStatus,
} from "~/db/schema";
import { findEnrollment, markEnrollmentComplete } from "./enrollmentService";

// ─── Badge Service ───
// Awards badges for course completion and module mastery. Badges are
// never revoked or re-evaluated once stored; the unique index on
// (userId, type, targetId) guarantees each is awarded at most once.

export type AwardedBadge = {
  type: BadgeType;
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

  const awarded: AwardedBadge[] = [];

  if (isModuleMastered(userId, context.moduleId)) {
    if (insertBadge(userId, BadgeType.ModuleMastered, context.moduleId)) {
      awarded.push({
        type: BadgeType.ModuleMastered,
        title: `Mastered: ${context.moduleTitle}`,
        courseTitle: context.courseTitle,
        moduleTitle: context.moduleTitle,
      });
    }
  }

  if (isCourseComplete(userId, context.courseId)) {
    if (insertBadge(userId, BadgeType.CourseCompleted, context.courseId)) {
      markEnrollmentComplete(userId, context.courseId);
      awarded.push({
        type: BadgeType.CourseCompleted,
        title: `Completed: ${context.courseTitle}`,
        courseTitle: context.courseTitle,
      });
    }
  }

  return awarded;
}

// A course qualifies when it has at least one lesson and every lesson is
// completed by the user. Quizzes are not required.
function isCourseComplete(userId: number, courseId: number) {
  const rows = db
    .select({ status: lessonProgress.status })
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

  return (
    rows.length > 0 &&
    rows.every((row) => row.status === LessonProgressStatus.Completed)
  );
}

// A module qualifies when it has at least one quiz and every quiz has at least
// one passing attempt by the user. Later failed attempts do not matter.
function isModuleMastered(userId: number, moduleId: number) {
  const rows = db
    .select({ quizId: quizzes.id, passedAttemptId: quizAttempts.id })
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

  const passedByQuiz = new Map<number, boolean>();
  for (const row of rows) {
    passedByQuiz.set(
      row.quizId,
      (passedByQuiz.get(row.quizId) ?? false) || row.passedAttemptId !== null
    );
  }
  return (
    passedByQuiz.size > 0 && [...passedByQuiz.values()].every(Boolean)
  );
}

// Returns true when a new badge row was stored, false if the user already
// held it.
function insertBadge(userId: number, type: BadgeType, targetId: number) {
  const inserted = db
    .insert(userBadges)
    .values({ userId, type, targetId })
    .onConflictDoNothing()
    .returning()
    .get();
  return !!inserted;
}
