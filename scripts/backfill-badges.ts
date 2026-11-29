import { backfillBadges } from "../app/services/badgeService";

// Awards every badge the existing data in data.db qualifies for, dated to when
// it was actually achieved. Safe to run repeatedly.
const badges = backfillBadges();
console.log(`Backfilled ${badges.length} badges.`);
