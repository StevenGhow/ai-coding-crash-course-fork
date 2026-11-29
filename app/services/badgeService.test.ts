import { describe, it, expect, beforeEach, vi } from "vitest";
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
import { awardBadgesForLesson } from "./badgeService";
import { enrollUser, findEnrollment } from "./enrollmentService";
import { markLessonComplete, resetLessonProgress } from "./progressService";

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
});
