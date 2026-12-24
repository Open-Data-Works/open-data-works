// Hosts that carry files or portals of many governments and turned the link sweep away on 2026-12-23.
// Until there is a rule for shared hosts in core/src/site-refusals.ts, which replaces this file:
// none of them is written down as a site that refused us (lib/refusing-sites.mjs), since that would
// close it for every town.

/** Not asked by a link check at all; links there stay unknown (chief's ruling, 2026-12-24). */
export const NOT_ASKED = new Set([
  "archive-video.granicus.com",
  "go.boarddocs.com",
  "meetings.municode.com",
  "player.vimeo.com",
  "portal.laserfiche.com",
  "www.google.com",
]);

/** File stores: a 401 or 403 there closes that one file, and the others may still be asked for. */
export const FILE_STORES = new Set([
  "cms2.revize.com",
  "drive.google.com",
  "irp.cdn-website.com",
  "storage2.snappages.site",
]);

export const isSharedHost = (url) => {
  const { hostname } = new URL(url);
  return NOT_ASKED.has(hostname) || FILE_STORES.has(hostname);
};
