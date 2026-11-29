import { useEffect } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { BadgeType } from "~/db/schema";
import type { AwardedBadge } from "~/services/badgeService";
import { BadgeIcon } from "./badge-icon";

// Id of the top-right Toaster mounted in the app layout. Badge toasts go there
// so they stand apart from ordinary bottom-right notifications, and because the
// Toaster lives in the layout they survive navigation to the next lesson.
export const BADGE_TOASTER_ID = "badges";

export function showBadgeToasts(badges: AwardedBadge[]) {
  for (const badge of badges) {
    toast("Badge earned!", {
      // An id unique per badge gives each badge its own toast, while a
      // repeated call for the same badge updates it instead of stacking.
      id: `badge-${badge.type}-${badge.targetId}`,
      toasterId: BADGE_TOASTER_ID,
      description: badge.title,
      icon: (
        <BadgeIcon
          type={badge.type}
          className={`size-4 ${
            badge.type === BadgeType.ModuleMastered
              ? "text-sky-500"
              : "text-amber-500"
          }`}
        />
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

/** Shows a toast for each badge whenever a new `badges` array arrives. */
export function useBadgeToasts(badges: AwardedBadge[] | undefined) {
  useEffect(() => {
    if (badges) showBadgeToasts(badges);
  }, [badges]);
}
