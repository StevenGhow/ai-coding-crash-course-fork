import { Award, Trophy, type LucideIcon } from "lucide-react";
import { BadgeType } from "~/db/schema";

// The one place that decides which icon represents each badge type, shared by
// the badge toast and the dashboard Achievements section.
const BADGE_ICONS: Record<BadgeType, LucideIcon> = {
  [BadgeType.CourseCompleted]: Trophy,
  [BadgeType.ModuleMastered]: Award,
};

export function BadgeIcon({
  type,
  className,
}: {
  type: BadgeType;
  className?: string;
}) {
  const Icon = BADGE_ICONS[type];
  return <Icon className={className} />;
}
