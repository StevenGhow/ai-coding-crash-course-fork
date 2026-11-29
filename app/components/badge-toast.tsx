import { Link } from "react-router";
import { toast } from "sonner";
import { Award, Trophy } from "lucide-react";
import { BadgeType } from "~/db/schema";
import type { AwardedBadge } from "~/services/badgeService";

// Id of the top-right Toaster mounted in the app layout. Badge toasts go there
// so they stand apart from ordinary bottom-right notifications, and because the
// Toaster lives in the layout they survive navigation to the next lesson.
export const BADGE_TOASTER_ID = "badges";

export function showBadgeToasts(badges: AwardedBadge[]) {
  for (const badge of badges) {
    toast("Badge earned!", {
      // A stable id makes a repeated call update the toast instead of
      // stacking a duplicate.
      id: `badge-${badge.type}-${badge.title}`,
      toasterId: BADGE_TOASTER_ID,
      description: badge.title,
      icon:
        badge.type === BadgeType.ModuleMastered ? (
          <Award className="size-4 text-sky-500" />
        ) : (
          <Trophy className="size-4 text-amber-500" />
        ),
      duration: 6000,
      closeButton: true,
      action: (
        <Link
          to="/dashboard#achievements"
          className="ml-auto shrink-0 rounded-md bg-primary px-2 py-1 text-xs font-medium text-primary-foreground hover:bg-primary/90"
        >
          View
        </Link>
      ),
    });
  }
}
