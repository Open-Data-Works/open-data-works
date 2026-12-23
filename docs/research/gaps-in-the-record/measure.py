"""Measures the two signals kept in README.md from the public nightly files (no D1, no fetches).

  python3 measure.py DATA_DIR OUT_DIR   # DATA_DIR holds odw-*.parquet, unzipped from
                                        # https://opendataworks.org/data/latest/ (manifest.json lists them)

Needs duckdb and a built @gap-map/core (pnpm turbo build --filter=@gap-map/core).
Writes common.json (how common each finding is, by size and portal: committed) and
candidates.json (meetings with no minutes, before the agenda and live checks: not committed).
"""
import json, os, re, subprocess, sys
import duckdb

data, out = sys.argv[1], sys.argv[2]
here = os.path.dirname(os.path.abspath(__file__))
core = os.path.join(here, "../../../projects/gap-map/core/dist/governing-body-names.js")
c = duckdb.connect()
for view, name in {"g": "governments", "m": "meetings", "ai": "agenda-items"}.items():
    c.execute(f"create view {view} as select * from '{data}/odw-{name}.parquet'")
AS_OF = c.execute("select max(source_fetched_at)[:10] from m").fetchone()[0]
MIN_PLACES = 20  # a comparison needs at least this many similar places

BAND = """case when population<5000 then 'under 5,000' when population<25000 then '5,000 to 24,999'
 when population<100000 then '25,000 to 99,999' when population>=100000 then '100,000 or more' end"""

# ── Meetings with no minutes ─────────────────────────────────────────────────────────────────
# Portals where a missing link can be read. Legistar is out: its cancellation notes are not in the file.
PORTALS = "('agendacenter','civicclerk')"
ODD = (r"(?i)no quorum|postpon|resched|cancel|no meeting|notice|closed|executive|work ?-?session|workshop|study|"
       r"retreat|training|tour\b|social|reception|joint|supplement|addend|canvass|open house|town hall|visit|trip|"
       r"committee|interview|special|emergency|budget|goal|leadership|organi[sz]ation|audit|hearing|round ?table|"
       r"invite|talk|virtual|test\b|swearing|inaugur|strategic|planning|commission meeting packet|sister cit")
OK = set("""regular meeting meetings agenda agendas packet pdf docx material materials session stated and the of for a
city town village county borough township council board commission commissioner commissioners selectmen selectboard
selectpersons select trustees supervisors aldermen alderman mayor court common governing body legislative
councilmembers commissioners' st nd rd th am pm in person zoom hybrid with w links amended""".split())
DATES = set("""jan feb mar apr may jun jul aug sep sept oct nov dec january february march april june july august
september october november december monday tuesday wednesday thursday friday saturday sunday""".split())


def plain(title, place, board):
    """A regular meeting: the title says only the board, the place, 'regular meeting' and a date."""
    words = re.findall(r"[a-z']+", (title or "").lower())
    known = OK | DATES | set(re.findall(r"[a-z']+", f"{place} {board}".lower()))
    return bool(title) and all(w in known or len(w) == 1 for w in words)


bodies = [r[0] for r in c.execute("select distinct body from m where body is not null").fetchall()]
js = f"""import {{isGoverningBodyName as f}} from {json.dumps(core)};let s="";for await(const d of process.stdin)s+=d;
console.log(JSON.stringify(JSON.parse(s).filter(b=>f(b))))"""
gov = json.loads(subprocess.run(["node", "--input-type=module", "-e", js], input=json.dumps(bodies),
                                capture_output=True, text=True, check=True).stdout)
c.execute("create table gb(body varchar)")
c.executemany("insert into gb values (?)", [(b,) for b in gov])
c.execute("""create table day_minutes as select distinct government_id, meeting_date from m where minutes_url is not null""")
rows = c.execute(f"""select m.government_id, g.name, g.state, g.population, {BAND} band, m.platform, m.meeting_date,
  arg_min(m.title,m.meeting_id) title, arg_min(m.body,m.meeting_id) board, min(m.meeting_id) meeting_id,
  max((m.minutes_url is not null)::int) own, max((d.meeting_date is not null)::int) has, max(m.source_fetched_at)[:10] looked
 from m join gb using(body) join g using(government_id) left join day_minutes d using(government_id, meeting_date)
 where m.platform in {PORTALS} and m.cancelled=0 and m.agenda_url is not null
  and date_diff('day', try_cast(m.meeting_date as date), date '{AS_OF}') between 90 and 365
  and not regexp_matches(coalesce(m.title,'')||' '||m.body, '{ODD}')
 group by all""").fetchall()
cols = "government_id name state population band platform meeting_date title board meeting_id own has looked".split()
every = [dict(zip(cols, r)) for r in rows]
# The checked rule: the main board's own rows (all its names in one portal together) show minutes for at least 80% of 8 or more meeting days,
# and for a later meeting. A place under that is told "point us to the right page" instead.
usual = {}
for d in every:
    u = usual.setdefault((d["government_id"], d["platform"]), dict(n=0, have=0, last=""))
    u["n"] += 1
    if d["own"]:
        u["have"] += 1
        u["last"] = max(u["last"], d["meeting_date"])
days = [d for d in every if plain(d["title"], d["name"], d["board"])]
places = {}
for d in days:
    places.setdefault((d["government_id"], d["platform"]), []).append(d)
minutes, candidates = {}, []
for ds in places.values():
    n, have = len(ds), sum(d["has"] for d in ds)
    if n < 8:
        continue
    key = "none" if have == 0 else "under_80_pct" if have < 0.8 * n else "most" if have < n else "all"
    row = minutes.setdefault((ds[0]["platform"], ds[0]["band"]), dict(none=0, under_80_pct=0, most=0, all=0, places=0))
    row[key] += 1
    row["places"] += 1
    u = usual[(ds[0]["government_id"], ds[0]["platform"])]
    if u["n"] >= 8 and u["have"] >= 0.8 * u["n"]:
        candidates += [dict(d, meetings=n, with_minutes=have) for d in ds if not d["has"] and d["meeting_date"] < u["last"]]

# ── Agenda items whose title says sole source or single source ───────────────────────────────
c.execute(f"""create table read_items as select ai.government_id, ai.platform, {BAND} band, m.meeting_date,
  coalesce(nullif(ai.matter_file,''), lower(ai.title)) matter, regexp_matches(ai.title, '(?i)\\b(sole|single)[- ]sourc') hit
 from ai join m on m.meeting_id=ai.meeting_id join g on g.government_id=ai.government_id
 where date_diff('day', try_cast(m.meeting_date as date), date '{AS_OF}') between 0 and 365""")
sole = c.execute("""with p as (select government_id, platform, band, count(*) n, count(distinct matter) filter(hit) k
  from read_items group by all having count(*)>=50)
 select platform, band, count(*), count(*) filter(k>0), sum(k) from p group by 1,2 order by 1,2""").fetchall()

common = {
    "as_of": AS_OF, "min_places": MIN_PLACES,
    "minutes": [dict(portal=p, size=b, **v, comparable=v["places"] >= MIN_PLACES) for (p, b), v in sorted(minutes.items(), key=str)],
    "minutes_candidates": {"meetings": len(candidates), "governments": len({d["government_id"] for d in candidates})},
    "sole_source": [dict(portal=p, size=b, places=n, with_one=k, matters=int(t or 0), comparable=n >= MIN_PLACES) for p, b, n, k, t in sole],
}
os.makedirs(out, exist_ok=True)
json.dump(common, open(f"{out}/common.json", "w"), indent=2)
json.dump(candidates, open(f"{out}/candidates.json", "w"), indent=1)
print(json.dumps(common))
