"""Draws regular main-board meetings with an agenda and no minutes link, and each one's next three
agendas, from the public nightly files (no D1, no fetches).

  python3 draw.py DATA_DIR OUT_FILE [--n 160] [--seed 20261230]

DATA_DIR holds odw-*.parquet from https://opendataworks.org/data/latest/. Needs duckdb and a built
@gap-map/core. Meetings are drawn one by one (not one per government), so the share found is an
estimate for all of them.
"""
import argparse, json, os, re, subprocess
import duckdb

a = argparse.ArgumentParser()
a.add_argument("data"); a.add_argument("out"); a.add_argument("--n", type=int, default=160); a.add_argument("--seed", type=int, default=20261230)
o = a.parse_args()
core = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../../projects/gap-map/core/dist/governing-body-names.js")
c = duckdb.connect()
for v, f in {"g": "governments", "m": "meetings"}.items():
    c.execute(f"create view {v} as select * from '{o.data}/odw-{f}.parquet'")
AS_OF = c.execute("select max(source_fetched_at)[:10] from m").fetchone()[0]
ODD = (r"(?i)no quorum|postpon|resched|cancel|no meeting|notice|closed|executive|work ?-?session|workshop|study|"
       r"retreat|training|tour\b|social|reception|joint|supplement|addend|canvass|open house|town hall|visit|trip|"
       r"committee|interview|special|emergency|goal|leadership|audit|round ?table|talk|test\b|swearing|inaugur|sister cit")
bodies = [r[0] for r in c.execute("select distinct body from m where body is not null").fetchall()]
js = f"""import {{isGoverningBodyName as f}} from {json.dumps(core)};let s="";for await(const d of process.stdin)s+=d;
console.log(JSON.stringify(JSON.parse(s).filter(b=>f(b))))"""
gov = json.loads(subprocess.run(["node", "--input-type=module", "-e", js], input=json.dumps(bodies), capture_output=True, text=True, check=True).stdout)
c.execute("create table gb(body varchar)")
c.executemany("insert into gb values (?)", [(b,) for b in gov])
# One row per board and day; a day counts as having minutes when any row of the government does.
c.execute(f"""create table d as select m.government_id, m.platform, m.body, m.meeting_date, min(m.meeting_id) meeting_id,
  arg_min(m.agenda_url, m.meeting_id) agenda_url, arg_min(m.detail_url, m.meeting_id) detail_url,
  bool_and(regexp_matches(coalesce(m.title,'')||' '||m.body, '{ODD}')) odd,
  date_diff('day', try_cast(m.meeting_date as date), date '{AS_OF}') age
 from m join gb using(body) where m.platform in ('agendacenter','civicclerk') and m.cancelled=0 and m.agenda_url is not null group by all""")
c.execute("create table dm as select distinct government_id, meeting_date from m where minutes_url is not null")
c.execute("""create table u as select d.* from d where age between 90 and 365 and not odd
 and not exists (select 1 from dm where dm.government_id=d.government_id and dm.meeting_date=d.meeting_date)""")
size = dict(c.execute("select platform, count(*) from u group by 1").fetchall())
govs = c.execute("select count(distinct government_id) from u").fetchone()[0]
rows = c.execute(f"""select u.meeting_id, u.government_id, g.name, g.state, g.population, u.platform, u.body, u.meeting_date
 from u join g using(government_id) order by (u.meeting_id::hugeint*1103515245+{o.seed}) % 2147483647, u.meeting_id limit {o.n}""").fetchall()
out = []
for r in rows:
    x = dict(zip("meeting_id government_id name state population platform board date".split(), r))
    x["next"] = [dict(zip(("meeting_id", "date", "agenda_url", "detail_url"), n)) for n in c.execute(
        """select meeting_id, meeting_date, agenda_url, detail_url from d where government_id=? and platform=? and body=?
           and meeting_date>? order by meeting_date limit 3""", [r[1], r[5], r[6], r[7]]).fetchall()]
    out.append(x)
json.dump({"as_of": AS_OF, "seed": o.seed, "universe": size, "governments": govs, "rows": out}, open(o.out, "w"), indent=1)
print("universe", size, "in", govs, "governments; drawn", len(out), "with no later agenda", sum(not x["next"] for x in out))
