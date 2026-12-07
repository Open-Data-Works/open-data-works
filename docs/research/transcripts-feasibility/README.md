# Meeting video transcripts: feasibility and cost (2026-12-03)

Research only. Nothing was downloaded in bulk, no accounts were made, no paid API was called and
no money was spent. Every request honoured robots.txt and sent our real User-Agent. Video
platforms were not opened by machine where their terms forbid it, YouTube included.

## The answer

- **Pilot budget: $74,000.** That covers 12 months, **30 governments that opt in**, and about
  **5,000 hours** of meetings (one year back plus one year going forward). The line items are below.
- **After the pilot, each extra 1,000 hours costs about $500.** About $100 of that is compute and
  about $400 is quality checks and operations. Transcribing all U.S. local meeting video would run
  about **$150k–$500k a year**.
- **Compute is not the hard part. Permission is.** In our sample, 79% of the governments that
  publish meeting video publish it **only on YouTube**. YouTube's terms and API rules forbid us
  from downloading, scraping or splitting out the audio. The route that works is for each
  government (or a partner newsroom working with it) to give us its own recordings or caption
  files. We then transcribe them ourselves and publish the result with provenance.
- **Recommended route:** opt-in plus self-run speech-to-text (route b), recruited through
  partners (route c). Where a host already publishes a transcript and allows access, take that
  first (route a): Swagit does this for about 6 in 10 of its tenants.

## 1. Where meeting video lives

### Seeded sample of 100 governments

- **How the sample was drawn.** 25 governments per population band (50k+, 10–50k, 2.5–10k,
  under 2.5k), taken from governments whose website status is `found`. They were ordered by a
  fixed hash of `rowid` (seed 20261203); the query is in
  [`sample.csv`](sample.csv)'s commit message and below.
- **How each site was read.** [`scan.py`](scan.py) read each government's homepage, its known
  meetings page, and up to five same-site pages whose link mentions video, watch, stream,
  recording or TV. It honoured robots.txt and waited 1.5 s between requests to the same host.
  [`classify.py`](classify.py) then combined that with ODW's meetings index (meetings dated
  2025-12-01 to 2026-11-30) and dropped false hits (theme background clips, Granicus support and
  chatbot links). Raw results: [`scan.json`](scan.json). Classes per government:
  [`sample_results.csv`](sample_results.csv).

| Band (pop.) | Vendor archive | ODW index video links | YouTube video links | YouTube channel only | None seen | Unreadable |
| ----------- | -------------: | --------------------: | ------------------: | -------------------: | --------: | ---------: |
| 50k+        |              2 |                     0 |                   4 |                    6 |         6 |          7 |
| 10–50k      |              4 |                     4 |                   2 |                    7 |         7 |          1 |
| 2.5–10k     |              0 |                     2 |                   2 |                    1 |        15 |          5 |
| < 2.5k      |              1 |                     0 |                   1 |                    2 |        19 |          2 |
| **All**     |          **7** |                 **6** |               **9** |               **16** |    **47** |     **15** |

- **Hosts, among the 38 governments with any video signal:**
  - YouTube alone: 30 (79%).
  - A non-YouTube archive: 8. Granicus 3 (Colorado Springs, Lombard, Powell), Cablecast 2
    (Brewster, Gloucester Co), Swagit 1 (Avondale), eScribe/ISI 1 (Hollister) and Zoom cloud
    recordings 1 (Schwenksville).
  - Vimeo and Facebook show up only alongside another host.
  - CivicClerk links in the sample were agenda files, not media.
- **Share of governments that publish meeting video** (low = strong evidence ÷ 25; high = strong
  plus channel-only ÷ sites we could read):

  | Band    | Low | High |
  | ------- | --: | ---: |
  | 50k+    | 24% |  67% |
  | 10–50k  | 40% |  71% |
  | 2.5–10k | 16% |  25% |
  | < 2.5k  |  8% |  17% |

- **Limits:**
  - 15 sites refused us or did not answer. Five of these were 50k+ governments, blocked by
    robots.txt or a 403.
  - Channel-only cases were not opened: YouTube forbids automated access, so we cannot tell
    whether those channels carry meetings.
  - 25 per band gives wide error bars, about ±15–20 points.

### Whole meetings index (cross-check)

These are video links on 256k meeting rows across 2,284 governments, for the same 12 months.

- **YouTube:** 18,751 links, **539 governments**.
- **Zoom:** 119 governments. These are mostly live-meeting links, not recordings.
- **Granicus:** 18. Swagit 32. Vimeo 24. Cablecast 16. CivicPlus/CivicClerk media 35. eScribe 9.
  Self-hosted files 14. Others (Teams, Google Drive, Dropbox, Castus, TelVue, BoxCast,
  archive.org) are under 20 each.
- **Caveat:** Granicus is undercounted, because large cities link Granicus from their own
  pages rather than per meeting.
- **Conclusion:** both views agree. YouTube dominates, with a long tail of a dozen vendors.

## 2. Captions and transcripts the hosts publish, and what we may take

| Host                                           | Publishes text?                                                                                                                                                                                                                                       | Automated access (robots.txt / terms)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | What we may do                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **YouTube**                                    | Auto-captions on most videos                                                                                                                                                                                                                          | ToS: no access "using any automated means (such as robots, botnets or scrapers)" except search engines or with written permission. robots.txt disallows `/timedtext_video`, `/api/`, `/youtubei/`. API: `captions.list` needs OAuth; `captions.download` "requires the user to have permission to edit the video" (403 otherwise). Developer Policies III.E.1 (no storing copies of audiovisual content), III.E.4 (API data kept ≤ 30 days, then refreshed or deleted), III.E.6 (no scraping), III.I.7 (no separating audio from video). | **Not allowed** without the owner. Two allowed routes: (1) the government sends us its own recording or its caption export from YouTube Studio, outside the API; (2) the government authorises our app with OAuth and we call `captions.download` on its videos. Route 2 is 200 quota units a call (10,000 a day by default) and is bound by the 30-day refresh rule, so (1) is the practical route. Unverified: whether `captions.download` returns auto-generated (ASR) tracks to the owner. |
| **Swagit** (a Granicus product)                | **Yes.** Video pages carry a voice-to-text transcript marked "has not been edited ... not the official minutes". The latest video had one at **12 of 19** tenants checked ([`swagit_transcripts.csv`](swagit_transcripts.csv)); lengths 2k–54k words. | robots.txt allows all (tenant `*.new.swagit.com` file is all comments; old hosts redirect to an HTML page). Granicus terms cover "this website" and say use is "for individual and private use"; nothing names client archives or automated access.                                                                                                                                                                                                                                                                                      | Allowed by robots. Because the terms are ambiguous, **ask Granicus in writing before bulk use**. Reads would be about one page per meeting.                                                                                                                                                                                                                                                                                                                                                    |
| **Granicus** (`*.granicus.com` media archives) | Player supports captions (not checked)                                                                                                                                                                                                                | robots.txt on tenant hosts: `User-agent: *` `Disallow: /` (checked `sanjose.granicus.com`).                                                                                                                                                                                                                                                                                                                                                                                                                                              | **Not allowed** by robots. Needs the government's files or Granicus's permission.                                                                                                                                                                                                                                                                                                                                                                                                              |
| **Cablecast** (Reflect)                        | Caption files (`.vtt`) exist                                                                                                                                                                                                                          | robots.txt lets only named search and preview bots read show pages. For everyone, "Media is off-limits"; `.mp4`, `.m3u8`, `.vtt` are disallowed for all.                                                                                                                                                                                                                                                                                                                                                                                 | **Not allowed.** Needs the government's files.                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **eScribe / ISI player**                       | Not visible (script-loaded player, file name only)                                                                                                                                                                                                    | robots.txt 404 (no rules). No terms found.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Unknown. Ask the vendor.                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Vimeo**                                      | Captions when uploaded                                                                                                                                                                                                                                | Terms §5.4: no automated access except through the API or with written permission. robots.txt says user content is "not permitted for scraping, harvesting".                                                                                                                                                                                                                                                                                                                                                                             | **Not allowed** without the owner.                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **Facebook**                                   | Auto-captions                                                                                                                                                                                                                                         | Terms §3.2: no automated collection without permission.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | **Not allowed.**                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **CivicPlus / CivicClerk**                     | Agenda and minutes text, not transcripts                                                                                                                                                                                                              | Portal robots: `Allow: /` with `Content-Signal: search=yes, ai-train=no`. The API policy bans "automated scraping".                                                                                                                                                                                                                                                                                                                                                                                                                      | Documents yes, within signals; no media seen.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **Zoom cloud recordings, self-hosted files**   | Rarely                                                                                                                                                                                                                                                | Per the government's own site robots.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Allowed where robots allow, case by case.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

**Minutes are not transcripts.** In this sample and in ODW's index, minutes are summaries. None
were verbatim.

## 3. Hours of video

- **Meeting length.** We measured this on Swagit archives, which list durations publicly
  ([`swagit_hours.csv`](swagit_hours.csv)): 712 videos at 19 governments, 12 months to
  2026-12-01.
  - The median government averages **1.8 h** a meeting; pooled, 2.4 h (Dallas, Coral Gables and
    Harlingen pull it up).
  - MeetingBank (6 cities, 1,366 meetings) averages 2.6 h.
- **Recorded meetings a year**, from ODW's index, for governments with any video links:

  | Band    | Meetings a year |
  | ------- | --------------: |
  | 50k+    |              50 |
  | 10–50k  |              40 |
  | 2.5–10k |              33 |
  | < 2.5k  |              22 |

- **Hours per government a year** (typical):

  | Band    | Hours a year |
  | ------- | -----------: |
  | 50k+    |       90–250 |
  | 10–50k  |        70–95 |
  | 2.5–10k |        60–80 |
  | < 2.5k  |        40–55 |

  Large cities run far higher: Dallas has 865 h of Swagit video in 12 months.

- **National, all 38,633 general-purpose governments:** about **0.3–1.0 million hours a year**,
  midpoint about 0.6M. That is the share with video × hours, per band. The under-2.5k band is the
  least certain: it is the largest band, and its sample is the thinnest.

## 4. Cost per 1,000 hours

The prices below are list prices read 2026-12-03 (links in the sources section). 1,000 h is
60,000 minutes.

### (a) Host-published captions or minutes only

- **Compute:** $0. Storage is about 0.1 GB of text per 1,000 h, under $0.01 a month on R2.
- **Work:** a parser per host (Swagit first), plus about one polite GET a meeting.
- **Cost per 1,000 h: about $0 to $50.**
- **Coverage is the problem.** Only Swagit publishes text we may read, and only about 60% of its
  tenants do. Swagit has 32 governments in our index, so this is **under 5% of governments that
  publish video**. YouTube captions, the bulk, are off limits.
- **Quality:** unedited machine text, timestamps, no speaker names.

### (b) Self-run speech-to-text

| Option                                                                        | List price                                                                                                          | Per 1,000 h |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ----------: |
| Cloudflare Workers AI `@cf/openai/whisper-large-v3-turbo`                     | $0.0005 / audio min (46.63 neurons/min at $0.011 per 1k neurons; 10k neurons/day free ≈ 3.6 h/day)                  |     **$30** |
| Open Whisper (faster-whisper, large-v3-turbo) on a rented L4                  | RunPod $0.44–0.69/h, Modal $0.74/h; ~20–46× real time (faster-whisper README batched ≈ 46×; FunASR turbo RTF 0.022) |  **$10–37** |
| Same on A100 80GB                                                             | RunPod $1.19–2.09/h, Lambda $3.19/h, Modal $2.69/h                                                                  |      $25–80 |
| AssemblyAI Universal-2 / top tier (managed, includes diarization at +$0.02/h) | $0.15–0.21/h                                                                                                        |    $170–230 |
| OpenAI gpt-4o-mini-transcribe / whisper-1                                     | $0.003 / $0.006 per min                                                                                             | $180 / $360 |
| Deepgram Nova-3 pre-recorded                                                  | $0.0043/min                                                                                                         |        $258 |

What else self-running adds:

- **Speaker labels:** an open diarization model run alongside roughly doubles GPU time, to
  $20–75 per 1,000 h.
- **Audio extraction:** this needs a container or GPU box with ffmpeg, not a Worker; video files
  of 0.5–1.5 GB an hour are too large to handle in a Worker. Keeping a 32 kbps audio copy is
  about 14 GB per 1,000 h, about $0.20 a month on R2.
- **Quality checks:** a reviewer listens to 30 ten-minute excerpts per 1,000 h. That is about
  10 h of review, about $300–400.
- **Total: about $100 compute + about $400 checks ≈ $500 per 1,000 h.**

### (c) Partnering

| Partner                                                   | What they have                                                                                           | Open data?                     | Fit                                                                                        |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------ |
| Council Data Project                                      | Open-source pipeline (MPL-2.0), Whisper since v4; about 18 cities, some no longer updating               | Code yes; data per deployment  | Reuse code and methods; possible host for cities it already covers                         |
| City Bureau Documenters                                   | Paid human note-takers, about 25 communities; 2,300+ meetings covered by 2022; piloting AI context tools | No licence found               | Best partner for **recruiting governments and checking quality**, not for bulk text        |
| Big Local News (Stanford) Agenda Watch                    | Agendas and documents from 2,000+ agencies, free to journalists                                          | Documents, not transcripts     | Distribution and newsroom users                                                            |
| MeetingBank                                               | 3,579 h, 6 cities, Speechmatics transcripts                                                              | **CC BY-NC-SA, research only** | Benchmark for accuracy tests only; cannot be republished as open data                      |
| Hamlet, CitizenPortal.ai, LocalLens (APM), Civic Sunlight | Commercial transcripts: Hamlet 3,000+ bodies; CitizenPortal claims 1.8M meetings                         | No; proprietary                | A licence would cost money and not be open; ask only if a funder wants speed over openness |

**Partnering cuts outreach cost, not transcription cost.** Nobody offers open, reusable local
meeting transcripts at scale.

## 5. Recommendation

1. **Route: (b) self-run, on files governments give us, recruited through (c), with (a) where it
   exists.** Ask each pilot government to (i) give us read access to its recordings or a caption
   export, or name an open host whose robots allow it, and (ii) agree to CC BY publication of the
   transcript. This also settles YouTube: the government is sharing its own record, and we never
   touch YouTube's service.
2. **Engine:** start on Workers AI Whisper turbo ($30 per 1,000 h, no box to run). Use a rented
   L4 with faster-whisper plus diarization for speaker labels. Keep AssemblyAI as the managed
   fallback, about $200 per 1,000 h.
3. **Pilot:** 30 governments, about 5,000 hours.
   - Ten each from three partner channels: a Documenters network city, a state municipal league,
     and Swagit or other open hosts.
   - Mixed sizes, weighted to 10k+ where video is common.
   - **Accuracy bar:** word error rate under 15% on a hand-checked sample, measured against
     MeetingBank-style references. Every transcript links its source file and sha256 in
     `source_snapshots`, as the sources rule requires.
4. **Before any bulk work, ask in writing:** Granicus (Swagit transcripts and Granicus archives)
   and eScribe.

### Funder-ready budget line

**Meeting transcripts pilot: 30 local governments, about 5,000 hours of public meetings made
searchable as open data (CC BY), 12 months: $74,000.**

| Item                                                                                |        Cost |
| ----------------------------------------------------------------------------------- | ----------: |
| Engineering, 0.4 FTE × 12 months (ingest, speech-to-text, search, provenance)       |     $48,000 |
| Partnerships and government outreach, 0.15 FTE                                      |     $12,000 |
| Legal review of host terms and consent template                                     |      $3,000 |
| Quality checks: about 60 reviewer hours at $40                                      |      $2,400 |
| Compute: speech-to-text plus diarization for 5,000 h, managed-API fallback included |      $1,500 |
| Storage (R2), audio and text                                                        |        $100 |
| Contingency, 10%                                                                    |      $6,700 |
| **Total**                                                                           | **$73,700** |

**Scale-up:** about $500 per further 1,000 hours, plus outreach.

## Assumptions and what was not verified

- **Assumed:** "100 governments from the directory" means a size-stratified sample of governments
  with a found website. An unweighted sample would be about 64% under-2.5k governments, with
  almost no video.
- **Assumed:** FTE rates of $120k/yr loaded and reviewers at $40/h, which are typical U.S.
  nonprofit rates. Not quoted from a source.
- **Not verified:**
  - Google Speech-to-Text v2 pricing (page is script-only).
  - AWS Transcribe's current batch tier.
  - Whether YouTube `captions.download` returns ASR tracks to the owner.
  - Cablecast and CivicClerk portal terms (none found).
  - Swagit transcript presence beyond each tenant's latest video.
  - Whether channel-only YouTube governments post meetings.
- **The national hours estimate is an order of magnitude, not a count.**

## Sources

- **YouTube:**
  - Terms: https://www.youtube.com/static?template=terms
  - API `captions.download`: https://developers.google.com/youtube/v3/docs/captions/download
  - API `captions.list`: https://developers.google.com/youtube/v3/docs/captions/list
  - Developer Policies: https://developers.google.com/youtube/terms/developer-policies
  - Quota: https://developers.google.com/youtube/v3/getting-started
  - robots.txt: read 2026-12-03.
- **Granicus terms** (updated 2026-07-20): https://granicus.com/terms-of-use/. swagit.com
  redirects to Granicus.
- **Vimeo** terms: https://vimeo.com/terms
- **Facebook** terms: https://www.facebook.com/terms.php
- **CivicPlus** API acceptable-use policy:
  https://www.civicplus.help/docs/civicplus-proprietary-api-acceptable-use-policy
- **Speech-to-text and GPU prices:**
  - Cloudflare Workers AI: https://developers.cloudflare.com/workers-ai/platform/pricing/
  - OpenAI: https://developers.openai.com/api/docs/pricing
  - Deepgram: https://deepgram.com/pricing
  - AssemblyAI: https://www.assemblyai.com/pricing
  - RunPod: https://www.runpod.io/pricing
  - Modal: https://modal.com/pricing
  - Lambda: https://lambda.com/pricing
- **Throughput benchmarks:**
  - faster-whisper: https://github.com/SYSTRAN/faster-whisper
  - FunASR benchmark: https://modelscope.github.io/FunASR/benchmark.html
- **MeetingBank:** https://arxiv.org/abs/2305.17529 ·
  https://huggingface.co/datasets/huuuyeah/meetingbank
- **Partners and comparable projects:**
  - Council Data Project: https://github.com/CouncilDataProject
  - City Bureau Documenters: https://citybureau.org/documenters
  - Agenda Watch:
    https://www.editorandpublisher.com/stories/agenda-watch-shining-a-bright-light-on-local-government-meetings-agendas-and-documents,245854
  - Hamlet:
    https://www.publicceo.com/2026/02/hamlet-launches-nationwide-public-meeting-coverage-over-3000-local-governments-videos-now-discoverable/
  - LocalLens:
    https://www.americanpublicmedia.org/blog/american-public-media-acquires-locallens-ai-tool-to-empower-journalists-nationwide

## Files

- **[`sample.csv`](sample.csv):** the 100 governments, with ODW meeting counts.
- **Sample query** (D1 `civic-directory`, read 2026-12-03):

  ```sql
  WITH f AS (SELECT g.id, CASE WHEN g.population>=50000 THEN 'a' WHEN g.population>=10000 THEN 'b'
    WHEN g.population>=2500 THEN 'c' ELSE 'd' END band,
    ((g.rowid * 2654435761 + 20261203) % 4294967296) h
    FROM governments g JOIN government_websites w ON w.government_id = g.id
    WHERE g.is_active = 1 AND w.status = 'found'),
  r AS (SELECT *, ROW_NUMBER() OVER (PARTITION BY band ORDER BY h) rn FROM f)
  SELECT * FROM r WHERE rn <= 25;
  ```

- **Scan and classification:** [`scan.py`](scan.py) → [`scan.json`](scan.json);
  [`classify.py`](classify.py) → [`sample_results.csv`](sample_results.csv).
- **Swagit measurements:** [`swagit_hours.csv`](swagit_hours.csv) (durations) and
  [`swagit_transcripts.csv`](swagit_transcripts.csv) (published transcript word counts).
