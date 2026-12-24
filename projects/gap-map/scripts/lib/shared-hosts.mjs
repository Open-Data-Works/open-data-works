// Hosts that carry files or portals of many governments and turned the link sweep away on 2026-12-23.
// A link check does not ask them, nor follow a redirect to them: links there stay unknown until there is
// a rule for shared hosts in core/src/site-refusals.ts, which replaces this file. For everything else
// they are hosts like any other: a refusal there is written down.
export const NOT_ASKED = new Set([
  "archive-video.granicus.com",
  "cms2.revize.com",
  "drive.google.com",
  "go.boarddocs.com",
  "irp.cdn-website.com",
  "meetings.municode.com",
  "player.vimeo.com",
  "portal.laserfiche.com",
  "storage2.snappages.site",
  "www.google.com",
]);
