/**
 * The rule behind the directory file's `meetings_platform` column. Bump it with any change to which
 * platform a government gets (meeting-platforms.ts): no row changes when the rule does, so the
 * nightly export's change check reads this. Kept apart so that check loads nothing else.
 */
export const MEETING_PLATFORM_RULE_VERSION = "1";
