import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import * as schema from "~/db/schema";

let testDb: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;

vi.mock("~/db", () => ({
  get db() {
    return testDb;
  },
}));

// Import after mock so the services pick up the test db
import {
  awardBadgesForLesson,
  backfillBadges,
  getBadgesForUser,
} from "./badgeService";
import {
  enrollUser,
  findEnrollment,
  markEnrollmentComplete,
} from "./enrollmentService";
import { markLessonComplete, resetLessonProgress } from "./progressService";
import { createQuiz, recordAttempt } from "./quizService";

function createModuleWithLessons(
  courseId: number,
  title: string,
  position: number,
  lessonCount: number
) {
  const mod = testDb
    .insert(schema.modules)
    .values({ courseId, title, position })
    .returning()
    .get();

  const lessons = [];
  for (let i = 0; i < lessonCount; i++) {
    lessons.push(
      testDb
        .insert(schema.lessons)
        .values({ moduleId: mod.id, title: `Lesson ${i + 1}`, position: i + 1 })
        .returning()
        .get()
    );
  }

  return { module: mod, lessons };
}

describe("badgeService", () => {
  beforeEach(() => {
    testDb = createTestDb();
    base = seedBaseData(testDb);
  });

  describe("awardBadgesForLesson — course completed", () => {
    it("awards the course badge and marks the enrollment complete when the last lesson is completed", () => {
      enrollUser(base.user.id, base.course.id, false, false);
      const m1 = createModuleWithLessons(base.course.id, "Module 1", 1, 2);
      const m2 = createModuleWithLessons(base.course.id, "Module 2", 2, 1);
      markLessonComplete(base.user.id, m1.lessons[0].id);
      markLessonComplete(base.user.id, m1.lessons[1].id);
      markLessonComplete(base.user.id, m2.lessons[0].id);

      const awarded = awardBadgesForLesson(base.user.id, m2.lessons[0].id);

      expect(awarded).toEqual([
        {
          type: schema.BadgeType.CourseCompleted,
          targetId: base.course.id,
          title: "Completed: Test Course",
          courseTitle: "Test Course",
        },
      ]);
      expect(
        findEnrollment(base.user.id, base.course.id)?.completedAt
      ).toBeTruthy();
    });

    it("awards nothing while a lesson in the course is still incomplete", () => {
      enrollUser(base.user.id, base.course.id, false, false);
      const { lessons } = createModuleWithLessons(base.course.id, "M", 1, 2);
      markLessonComplete(base.user.id, lessons[0].id);

      expect(awardBadgesForLesson(base.user.id, lessons[0].id)).toEqual([]);
      expect(
        findEnrollment(base.user.id, base.course.id)?.completedAt
      ).toBeNull();
    });

    it("awards nothing on a second call and does not duplicate the badge", () => {
      enrollUser(base.user.id, base.course.id, false, false);
      const { lessons } = createModuleWithLessons(base.course.id, "M", 1, 1);
      markLessonComplete(base.user.id, lessons[0].id);

      expect(awardBadgesForLesson(base.user.id, lessons[0].id)).toHaveLength(1);
      expect(awardBadgesForLesson(base.user.id, lessons[0].id)).toEqual([]);
    });

    it("awards nothing when the user is not enrolled", () => {
      const { lessons } = createModuleWithLessons(base.course.id, "M", 1, 1);
      markLessonComplete(base.user.id, lessons[0].id);

      expect(awardBadgesForLesson(base.user.id, lessons[0].id)).toEqual([]);
    });

    it("awards nothing for a lesson that does not exist", () => {
      enrollUser(base.user.id, base.course.id, false, false);

      expect(awardBadgesForLesson(base.user.id, 9999)).toEqual([]);
    });

    it("keeps the badge after lesson progress is reset", () => {
      enrollUser(base.user.id, base.course.id, false, false);
      const { lessons } = createModuleWithLessons(base.course.id, "M", 1, 1);
      markLessonComplete(base.user.id, lessons[0].id);
      awardBadgesForLesson(base.user.id, lessons[0].id);

      resetLessonProgress(base.user.id, lessons[0].id);
      expect(awardBadgesForLesson(base.user.id, lessons[0].id)).toEqual([]);

      // Completing again does not re-award: the original badge is still held.
      markLessonComplete(base.user.id, lessons[0].id);
      expect(awardBadgesForLesson(base.user.id, lessons[0].id)).toEqual([]);
    });
  });

  describe("awardBadgesForLesson — module mastered", () => {
    it("awards the module badge when the last unpassed quiz in the module is passed", () => {
      enrollUser(base.user.id, base.course.id, false, false);
      const { module, lessons } = createModuleWithLessons(base.course.id, "Basics", 1, 3);
      const q1 = createQuiz(lessons[0].id, "Quiz 1", 0.7);
      const q2 = createQuiz(lessons[1].id, "Quiz 2", 0.7);
      recordAttempt(base.user.id, q1.id, 1, true);

      expect(awardBadgesForLesson(base.user.id, lessons[0].id)).toEqual([]);

      recordAttempt(base.user.id, q2.id, 0.8, true);

      expect(awardBadgesForLesson(base.user.id, lessons[1].id)).toEqual([
        {
          type: schema.BadgeType.ModuleMastered,
          targetId: module.id,
          title: "Mastered: Basics",
          courseTitle: "Test Course",
          moduleTitle: "Basics",
        },
      ]);
    });

    it("awards no module badge for a module with zero quizzes", () => {
      enrollUser(base.user.id, base.course.id, false, false);
      const { lessons } = createModuleWithLessons(base.course.id, "No Quiz", 1, 1);
      markLessonComplete(base.user.id, lessons[0].id);

      expect(
        awardBadgesForLesson(base.user.id, lessons[0].id).map((b) => b.type)
      ).toEqual([schema.BadgeType.CourseCompleted]);
    });

    it("awards nothing while a quiz in the module has only failed attempts", () => {
      enrollUser(base.user.id, base.course.id, false, false);
      const { lessons } = createModuleWithLessons(base.course.id, "Basics", 1, 1);
      const quiz = createQuiz(lessons[0].id, "Quiz", 0.7);
      recordAttempt(base.user.id, quiz.id, 0.2, false);

      expect(awardBadgesForLesson(base.user.id, lessons[0].id)).toEqual([]);
    });

    it("still awards the module badge when a failed retake follows a pass", () => {
      enrollUser(base.user.id, base.course.id, false, false);
      const { module, lessons } = createModuleWithLessons(base.course.id, "Basics", 1, 1);
      const quiz = createQuiz(lessons[0].id, "Quiz", 0.7);
      recordAttempt(base.user.id, quiz.id, 0.9, true);
      recordAttempt(base.user.id, quiz.id, 0.1, false);

      expect(awardBadgesForLesson(base.user.id, lessons[0].id)).toEqual([
        {
          type: schema.BadgeType.ModuleMastered,
          targetId: module.id,
          title: "Mastered: Basics",
          courseTitle: "Test Course",
          moduleTitle: "Basics",
        },
      ]);
    });

    it("does not re-award the module badge after a failed retake", () => {
      enrollUser(base.user.id, base.course.id, false, false);
      const { lessons } = createModuleWithLessons(base.course.id, "Basics", 1, 1);
      const quiz = createQuiz(lessons[0].id, "Quiz", 0.7);
      recordAttempt(base.user.id, quiz.id, 0.9, true);
      expect(awardBadgesForLesson(base.user.id, lessons[0].id)).toHaveLength(1);

      recordAttempt(base.user.id, quiz.id, 0.1, false);
      expect(awardBadgesForLesson(base.user.id, lessons[0].id)).toEqual([]);
    });

    it("only evaluates the module containing the lesson", () => {
      enrollUser(base.user.id, base.course.id, false, false);
      const m1 = createModuleWithLessons(base.course.id, "M1", 1, 1);
      const m2 = createModuleWithLessons(base.course.id, "M2", 2, 1);
      const q1 = createQuiz(m1.lessons[0].id, "Quiz 1", 0.7);
      createQuiz(m2.lessons[0].id, "Quiz 2", 0.7);
      recordAttempt(base.user.id, q1.id, 1, true);

      expect(
        awardBadgesForLesson(base.user.id, m1.lessons[0].id).map((b) => b.title)
      ).toEqual(["Mastered: M1"]);
      expect(awardBadgesForLesson(base.user.id, m2.lessons[0].id)).toEqual([]);
    });

    it("returns both a module badge and a course badge from one call", () => {
      enrollUser(base.user.id, base.course.id, false, false);
      const { module, lessons } = createModuleWithLessons(base.course.id, "Final", 1, 1);
      const quiz = createQuiz(lessons[0].id, "Quiz", 0.7);
      markLessonComplete(base.user.id, lessons[0].id);
      recordAttempt(base.user.id, quiz.id, 1, true);

      expect(awardBadgesForLesson(base.user.id, lessons[0].id)).toEqual([
        {
          type: schema.BadgeType.ModuleMastered,
          targetId: module.id,
          title: "Mastered: Final",
          courseTitle: "Test Course",
          moduleTitle: "Final",
        },
        {
          type: schema.BadgeType.CourseCompleted,
          targetId: base.course.id,
          title: "Completed: Test Course",
          courseTitle: "Test Course",
        },
      ]);
      expect(awardBadgesForLesson(base.user.id, lessons[0].id)).toEqual([]);
    });

    it("awards no module badge when the user is not enrolled", () => {
      const { lessons } = createModuleWithLessons(base.course.id, "Basics", 1, 1);
      const quiz = createQuiz(lessons[0].id, "Quiz", 0.7);
      recordAttempt(base.user.id, quiz.id, 1, true);

      expect(awardBadgesForLesson(base.user.id, lessons[0].id)).toEqual([]);
    });
  });

  describe("getBadgesForUser", () => {
    function insertBadge(
      userId: number,
      type: schema.BadgeType,
      targetId: number,
      awardedAt: string
    ) {
      testDb
        .insert(schema.userBadges)
        .values({ userId, type, targetId, awardedAt })
        .run();
    }

    it("returns an empty list for a user with no badges", () => {
      expect(getBadgesForUser(base.user.id)).toEqual([]);
    });

    it("returns a course badge with display data under its course", () => {
      insertBadge(
        base.user.id,
        schema.BadgeType.CourseCompleted,
        base.course.id,
        "2026-03-01T10:00:00.000Z"
      );

      expect(getBadgesForUser(base.user.id)).toEqual([
        {
          courseId: base.course.id,
          courseTitle: "Test Course",
          badges: [
            {
              type: schema.BadgeType.CourseCompleted,
              title: "Completed: Test Course",
              awardedAt: "2026-03-01T10:00:00.000Z",
            },
          ],
        },
      ]);
    });

    it("groups module and course badges by course, with module titles resolved", () => {
      const other = testDb
        .insert(schema.courses)
        .values({
          title: "Another Course",
          slug: "another-course",
          description: "Another",
          salesCopy: "Another",
          instructorId: base.instructor.id,
          categoryId: base.category.id,
          status: schema.CourseStatus.Published,
        })
        .returning()
        .get();
      const basics = createModuleWithLessons(base.course.id, "Basics", 1, 1);
      const advanced = createModuleWithLessons(base.course.id, "Advanced", 2, 1);
      const intro = createModuleWithLessons(other.id, "Intro", 1, 1);

      insertBadge(base.user.id, schema.BadgeType.ModuleMastered, basics.module.id, "2026-01-01T00:00:00.000Z");
      insertBadge(base.user.id, schema.BadgeType.ModuleMastered, intro.module.id, "2026-01-05T00:00:00.000Z");
      insertBadge(base.user.id, schema.BadgeType.ModuleMastered, advanced.module.id, "2026-01-10T00:00:00.000Z");
      insertBadge(base.user.id, schema.BadgeType.CourseCompleted, base.course.id, "2026-01-12T00:00:00.000Z");
      // Another user's badge must not appear.
      insertBadge(base.instructor.id, schema.BadgeType.CourseCompleted, other.id, "2026-01-02T00:00:00.000Z");

      expect(getBadgesForUser(base.user.id)).toEqual([
        {
          courseId: base.course.id,
          courseTitle: "Test Course",
          badges: [
            {
              type: schema.BadgeType.ModuleMastered,
              title: "Mastered: Basics",
              awardedAt: "2026-01-01T00:00:00.000Z",
            },
            {
              type: schema.BadgeType.ModuleMastered,
              title: "Mastered: Advanced",
              awardedAt: "2026-01-10T00:00:00.000Z",
            },
            {
              type: schema.BadgeType.CourseCompleted,
              title: "Completed: Test Course",
              awardedAt: "2026-01-12T00:00:00.000Z",
            },
          ],
        },
        {
          courseId: other.id,
          courseTitle: "Another Course",
          badges: [
            {
              type: schema.BadgeType.ModuleMastered,
              title: "Mastered: Intro",
              awardedAt: "2026-01-05T00:00:00.000Z",
            },
          ],
        },
      ]);
    });
  });

  describe("backfillBadges", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    function at(iso: string) {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(iso));
    }

    it("awards the course badge dated to the latest lesson completion", () => {
      enrollUser(base.user.id, base.course.id, false, false);
      const { lessons } = createModuleWithLessons(base.course.id, "M", 1, 2);
      at("2026-01-05T10:00:00.000Z");
      markLessonComplete(base.user.id, lessons[1].id);
      at("2026-01-03T10:00:00.000Z");
      markLessonComplete(base.user.id, lessons[0].id);
      vi.useRealTimers();

      expect(backfillBadges()).toEqual([
        {
          userId: base.user.id,
          type: schema.BadgeType.CourseCompleted,
          targetId: base.course.id,
          awardedAt: "2026-01-05T10:00:00.000Z",
        },
      ]);
    });

    it("sets the missing enrollment completion timestamp to the course completion time", () => {
      enrollUser(base.user.id, base.course.id, false, false);
      const { lessons } = createModuleWithLessons(base.course.id, "M", 1, 1);
      at("2026-01-05T10:00:00.000Z");
      markLessonComplete(base.user.id, lessons[0].id);
      vi.useRealTimers();

      backfillBadges();

      expect(findEnrollment(base.user.id, base.course.id)?.completedAt).toBe(
        "2026-01-05T10:00:00.000Z"
      );
    });

    it("keeps an existing enrollment completion timestamp", () => {
      enrollUser(base.user.id, base.course.id, false, false);
      const { lessons } = createModuleWithLessons(base.course.id, "M", 1, 1);
      at("2026-01-05T10:00:00.000Z");
      markLessonComplete(base.user.id, lessons[0].id);
      at("2026-01-06T10:00:00.000Z");
      markEnrollmentComplete(base.user.id, base.course.id);
      vi.useRealTimers();

      backfillBadges();

      expect(findEnrollment(base.user.id, base.course.id)?.completedAt).toBe(
        "2026-01-06T10:00:00.000Z"
      );
    });

    it("awards the module badge dated to the latest of each quiz's earliest pass", () => {
      enrollUser(base.user.id, base.course.id, false, false);
      const { module, lessons } = createModuleWithLessons(
        base.course.id,
        "M",
        1,
        3
      );
      const quizA = createQuiz(lessons[0].id, "Quiz A", 0.7);
      const quizB = createQuiz(lessons[1].id, "Quiz B", 0.7);
      at("2026-02-01T10:00:00.000Z");
      recordAttempt(base.user.id, quizA.id, 1, true);
      at("2026-02-02T10:00:00.000Z");
      recordAttempt(base.user.id, quizB.id, 0.2, false);
      at("2026-02-03T10:00:00.000Z");
      recordAttempt(base.user.id, quizB.id, 0.9, true);
      at("2026-02-10T10:00:00.000Z");
      recordAttempt(base.user.id, quizA.id, 1, true);
      recordAttempt(base.user.id, quizB.id, 1, true);
      vi.useRealTimers();

      expect(backfillBadges()).toEqual([
        {
          userId: base.user.id,
          type: schema.BadgeType.ModuleMastered,
          targetId: module.id,
          awardedAt: "2026-02-03T10:00:00.000Z",
        },
      ]);
    });

    it("awards no module badge for a module with zero quizzes or an unpassed quiz", () => {
      enrollUser(base.user.id, base.course.id, false, false);
      createModuleWithLessons(base.course.id, "No quizzes", 1, 1);
      const { lessons } = createModuleWithLessons(base.course.id, "M", 2, 2);
      const quizA = createQuiz(lessons[0].id, "Quiz A", 0.7);
      createQuiz(lessons[1].id, "Quiz B", 0.7);
      recordAttempt(base.user.id, quizA.id, 1, true);

      expect(backfillBadges()).toEqual([]);
    });

    it("is idempotent: a second run awards nothing and does not error", () => {
      enrollUser(base.user.id, base.course.id, false, false);
      const { lessons } = createModuleWithLessons(base.course.id, "M", 1, 1);
      const quiz = createQuiz(lessons[0].id, "Quiz", 0.7);
      markLessonComplete(base.user.id, lessons[0].id);
      recordAttempt(base.user.id, quiz.id, 1, true);

      expect(backfillBadges()).toHaveLength(2);
      expect(backfillBadges()).toEqual([]);
      // Badges held from the backfill are not awarded again live either.
      expect(awardBadgesForLesson(base.user.id, lessons[0].id)).toEqual([]);
    });

    it("skips badges the user already holds", () => {
      enrollUser(base.user.id, base.course.id, false, false);
      const { lessons } = createModuleWithLessons(base.course.id, "M", 1, 1);
      markLessonComplete(base.user.id, lessons[0].id);
      awardBadgesForLesson(base.user.id, lessons[0].id);

      expect(backfillBadges()).toEqual([]);
    });

    // Legacy rows may be Completed without a completion timestamp.
    function insertCompletedWithoutTimestamp(lessonId: number) {
      testDb
        .insert(schema.lessonProgress)
        .values({
          userId: base.user.id,
          lessonId,
          status: schema.LessonProgressStatus.Completed,
          completedAt: null,
        })
        .run();
    }

    it("dates the course badge to the enrollment completion when lesson timestamps are missing", () => {
      enrollUser(base.user.id, base.course.id, false, false);
      const { lessons } = createModuleWithLessons(base.course.id, "M", 1, 2);
      insertCompletedWithoutTimestamp(lessons[0].id);
      insertCompletedWithoutTimestamp(lessons[1].id);
      at("2026-01-06T10:00:00.000Z");
      markEnrollmentComplete(base.user.id, base.course.id);
      vi.useRealTimers();

      expect(backfillBadges()).toEqual([
        {
          userId: base.user.id,
          type: schema.BadgeType.CourseCompleted,
          targetId: base.course.id,
          awardedAt: "2026-01-06T10:00:00.000Z",
        },
      ]);
    });

    it("dates the course badge, and the enrollment completion, to now when no timestamp exists", () => {
      enrollUser(base.user.id, base.course.id, false, false);
      const { lessons } = createModuleWithLessons(base.course.id, "M", 1, 1);
      insertCompletedWithoutTimestamp(lessons[0].id);
      at("2026-03-01T12:00:00.000Z");

      expect(backfillBadges()).toEqual([
        {
          userId: base.user.id,
          type: schema.BadgeType.CourseCompleted,
          targetId: base.course.id,
          awardedAt: "2026-03-01T12:00:00.000Z",
        },
      ]);
      expect(findEnrollment(base.user.id, base.course.id)?.completedAt).toBe(
        "2026-03-01T12:00:00.000Z"
      );
    });

    it("awards no course badge for a course with zero lessons", () => {
      enrollUser(base.user.id, base.course.id, false, false);

      expect(backfillBadges()).toEqual([]);
      expect(
        findEnrollment(base.user.id, base.course.id)?.completedAt
      ).toBeNull();
    });

    it("awards nothing to a user who is not enrolled", () => {
      const { lessons } = createModuleWithLessons(base.course.id, "M", 1, 1);
      const quiz = createQuiz(lessons[0].id, "Quiz", 0.7);
      markLessonComplete(base.user.id, lessons[0].id);
      recordAttempt(base.user.id, quiz.id, 1, true);

      expect(backfillBadges()).toEqual([]);
    });
  });
});
