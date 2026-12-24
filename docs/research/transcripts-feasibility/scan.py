# DO NOT RUN. Kept as the record of how this research was done. It asks other people's sites under an
# old name of ours, and without today's rules (robots.txt first, no site that refused us).
raise SystemExit("Do not run: kept as a record. Use projects/gap-map/scripts/check-fetch.mjs")

"""Find where each sampled government's meeting video lives (read-only, robots honoured).

Fetches the homepage, the known meetings page, and up to 5 same-site pages whose link text or
address mentions video/watch/stream/recording/tv. Records every video-host link it sees.
Usage: python3 -I scan.py sample.csv out.json [raw_dir]
"""
import concurrent.futures, threading, csv, json, re, sys, time, urllib.parse, urllib.request, urllib.robotparser, ssl, pathlib, hashlib

UA = "OpenDataWorks/1.0 (+https://opendataworks.org)"
HOSTS = [
    ("youtube", r"(?:youtube\.com|youtube-nocookie\.com|youtu\.be)/[^\s\"'<>]*"),
    ("granicus", r"[a-z0-9-]+\.granicus\.com/[^\s\"'<>]*"),
    ("swagit", r"[a-z0-9-]+\.swagit\.com[^\s\"'<>]*"),
    ("vimeo", r"vimeo\.com/[^\s\"'<>]*"),
    ("facebook", r"facebook\.com/[^\s\"'<>]*(?:video|live|watch)[^\s\"'<>]*"),
    ("cablecast", r"[a-z0-9-]+\.cablecast\.tv[^\s\"'<>]*"),
    ("boxcast", r"boxcast\.(?:tv|com)/[^\s\"'<>]*"),
    ("telvue", r"[a-z0-9-]*\.?telvue\.com[^\s\"'<>]*"),
    ("castus", r"cloud\.castus\.tv[^\s\"'<>]*"),
    ("civicclerk_media", r"[a-z0-9-]+\.portal\.civicclerk\.com[^\s\"'<>]*"),
    ("escribe_video", r"[a-z0-9-]+\.escribemeetings\.com/Players[^\s\"'<>]*"),
    ("legistar_video", r"[a-z0-9-]+\.legistar\.com/Video[^\s\"'<>]*"),
    ("iqm2", r"[a-z0-9-]+\.iqm2\.com[^\s\"'<>]*"),
    ("zoom_recording", r"[a-z0-9-]*\.?zoom\.us/rec/[^\s\"'<>]*"),
    ("champds", r"play\.champds\.com[^\s\"'<>]*"),
    ("townhallstreams", r"townhallstreams\.com[^\s\"'<>]*"),
    ("self_hosted_media", r"[^\s\"'<>]+\.(?:mp4|m3u8|mp3)\b"),
]
HOST_RES = [(k, re.compile(p, re.I)) for k, p in HOSTS]
FOLLOW = re.compile(r"video|watch|livestream|live stream|stream|recording|youtube|\btv\b|broadcast|media", re.I)
CTX = ssl.create_default_context(cafile="/root/.ccr/ca-bundle.crt")
robots_cache, last_hit = {}, {}
LOCK = threading.Lock()

def allowed(url):
    p = urllib.parse.urlsplit(url)
    base = f"{p.scheme}://{p.netloc}"
    if base not in robots_cache:
        rp = urllib.robotparser.RobotFileParser()
        try:
            req = urllib.request.Request(base + "/robots.txt", headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=15, context=CTX) as r:
                rp.parse(r.read().decode("utf-8", "replace").splitlines())
        except urllib.error.HTTPError as e:
            rp.allow_all = e.code in (404, 410)
            rp.disallow_all = e.code in (401, 403)
        except Exception:
            rp.allow_all = True
        robots_cache[base] = rp
    return robots_cache[base].can_fetch(UA, url)

def get(url, raw_dir):
    if not allowed(url):
        return None, "robots"
    host = urllib.parse.urlsplit(url).netloc
    with LOCK:  # at most one request per host every 1.5 s, across threads
        slot = max(time.time(), last_hit.get(host, 0) + 1.5)
        last_hit[host] = slot
    if slot > time.time():
        time.sleep(slot - time.time())
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html"})
        with urllib.request.urlopen(req, timeout=20, context=CTX) as r:
            body = r.read(3_000_000).decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return None, f"http_{e.code}"
    except Exception as e:
        return None, type(e).__name__
    if raw_dir:
        (pathlib.Path(raw_dir) / (hashlib.sha1(url.encode()).hexdigest()[:16] + ".html")).write_text(body)
    return body, "ok"

LINK = re.compile(r"<a\b[^>]*href=[\"']([^\"'#]+)[\"'][^>]*>(.*?)</a>", re.I | re.S)

def main(sample, out, raw_dir=None):
    rows = list(csv.DictReader(open(sample)))
    with concurrent.futures.ThreadPoolExecutor(8) as ex:
        results = list(ex.map(lambda r: scan_one(r, raw_dir), rows))
    json.dump(results, open(out, "w"), indent=1)

def scan_one(row, raw_dir):
    if True:
        site = row["website_url"]
        site_host = urllib.parse.urlsplit(site).netloc.replace("www.", "")
        queue = [site] + ([row["meetings_page"]] if row["meetings_page"] else [])
        seen, found, statuses, followed = set(), {}, {}, 0
        while queue:
            url = queue.pop(0)
            if url in seen:
                continue
            seen.add(url)
            body, st = get(url, raw_dir)
            statuses[url] = st
            if not body:
                continue
            for k, rx in HOST_RES:
                for m in rx.findall(body):
                    found.setdefault(k, set()).add(m[:160])
            for href, text in LINK.findall(body):
                u = urllib.parse.urljoin(url, href.strip())
                if not u.startswith("http") or u in seen:
                    continue
                same = site_host in urllib.parse.urlsplit(u).netloc
                label = re.sub(r"<[^>]+>", " ", text)
                if same and followed < 5 and (FOLLOW.search(label) or FOLLOW.search(u.split("?")[0])) and not re.search(r"\.(pdf|docx?|jpg|png)$", u, re.I):
                    queue.append(u)
                    followed += 1
        print(row["band"], row["name"], sorted(found), file=sys.stderr, flush=True)
        return {
            "government_id": row["government_id"], "name": row["name"], "band": row["band"],
            "pages": statuses, "hosts": {k: sorted(v)[:8] for k, v in found.items()},
        }

if __name__ == "__main__":
    main(*sys.argv[1:])
