"""Classify each sampled government's meeting video from scan.json + ODW's meetings index.

Usage: python3 -I classify.py sample.csv scan.json > sample_results.csv
Classes (strongest evidence wins):
  vendor_archive   a meeting-video archive on Granicus, Swagit, Cablecast, eScribe, or Zoom recordings
  odw_index        ODW's meetings index holds per-meeting video links for it (12 months to 2026-12-01)
  youtube_videos   specific YouTube video links on its site (homepage or meetings pages)
  youtube_channel  only a YouTube channel link (whether it carries meetings is not checked: YouTube's
                   terms forbid automated access, so channels were not opened)
  none_seen        site read, no video found
  unreadable       site refused us (robots.txt, 403) or did not answer
"""
import csv, json, re, sys
rows = {r["government_id"]: r for r in csv.DictReader(open(sys.argv[1]))}
scan = {x["government_id"]: x for x in json.load(open(sys.argv[2]))}
NOISE = re.compile(r"support\.granicus|gxa\.granicus\.com/chatbot|^youtube\.com/?$|^youtu\.be/?$|^vimeo\.com/?$|youtube\.com/about|\$1|^file\.mp4|file-ext|portal\.civicclerk\.com/event/.*/files/agenda", re.I)
# ODW index links checked by hand that are not video (Sewickley: a CivicPlus referral page).
NOT_VIDEO = {"209223"}
ARCHIVE = {"granicus", "swagit", "cablecast", "escribe_video", "zoom_recording", "boxcast", "telvue", "castus"}
w = csv.writer(sys.stdout)
w.writerow(["band", "government_id", "name", "state", "population", "class", "hosts", "evidence", "odw_video_meetings_12mo", "pages_read", "pages_refused_or_failed"])
for gid, r in rows.items():
    x = scan[gid]
    hosts = {k: [u for u in v if not NOISE.search(u)] for k, v in x["hosts"].items()}
    hosts = {k: v for k, v in hosts.items() if v}
    ok = sum(1 for s in x["pages"].values() if s == "ok")
    bad = len(x["pages"]) - ok
    vid = 0 if gid in NOT_VIDEO else int(r["odw_meetings_with_video_12mo"])
    arch = sorted(ARCHIVE & set(hosts))
    yt = hosts.get("youtube", [])
    yt_videos = [u for u in yt if re.search(r"youtu\.be/[\w-]{6}|watch\?v=|/live/|/embed/[\w-]{6}", u)]
    if arch:
        cls, ev = "vendor_archive", hosts[arch[0]][0]
    elif vid > 0:
        cls, ev = "odw_index", f"{vid} meetings with video links"
    elif yt_videos:
        cls, ev = "youtube_videos", yt_videos[0]
    elif yt:
        cls, ev = "youtube_channel", yt[0]
    elif ok == 0:
        cls, ev = "unreadable", ";".join(sorted(set(x["pages"].values())))
    else:
        cls, ev = "none_seen", ""
    w.writerow([r["band"], gid, r["name"], r["state"], r["population"], cls, "|".join(sorted(hosts)), ev[:120], vid, ok, bad])
