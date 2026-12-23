// The one setting for what the public sees of a government's own words: agenda titles, sections,
// actions, motions, file numbers, document labels and meeting names. The site, receipts, topic
// pages, fact finder and public files all follow it. The stored originals are the same either way.
//
//   full   exactly as the government published them; nothing masked, no screen to wait for.
//   names  a detected private person's name reads "[name withheld]"; a phone, email or home address
//          beside it, and a licence plate, are masked too. Everything else shows; no title is ever
//          withheld whole.
//
// To switch: node projects/gap-map/scripts/set-screen-mode.mjs full|names (it also rewrites the
// data dictionary and trust page). "full" takes effect on deploy. "names" needs a pass of
// agenda-name-screen.mjs --apply after the deploy before the nightly export runs.
export type ScreenMode = "full" | "names";
export const SCREEN_MODE = "full" as ScreenMode;
