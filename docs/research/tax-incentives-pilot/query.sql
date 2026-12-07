-- The keyword sweep over ODW's loaded agenda items (D1 civic-directory, read-only), run per platform
-- (platform = 'civicclerk' | 'legistar'). Terms and why: terms.csv.
SELECT a.id, a.government_id gid, g.state st, g.name gov, m.meeting_date d, m.body,
       substr(a.title,1,400) title, a.matter_id mid, a.matter_file mf, a.outcome, a.snapshot_id snap,
       m.detail_url url, ms.tenant
FROM (SELECT * FROM agenda_items WHERE platform = ?1 AND superseded_at IS NULL AND (
  (title LIKE '%tax abatement%' OR title LIKE '%abatement agreement%' OR title LIKE '%property tax abatement%'
   OR title LIKE '%abatement of real property tax%' OR title LIKE '%abatement of ad valorem%'
   OR title LIKE '%tax phase-in%' OR title LIKE '%phase-in agreement%')
  OR title GLOB '*PILOT*' OR title LIKE '%payment% in lieu of tax%'
  OR title LIKE '%tax increment%' OR title GLOB '*TIF *' OR title GLOB '*TIF)*' OR title GLOB '*TIF,*'
  OR title GLOB '*TIRZ*' OR title LIKE '%reinvestment zone%'
  OR title LIKE '%chapter 380%' OR title LIKE '%chapter 381%' OR title LIKE '%chapter 312%'
  OR title LIKE '%380 agreement%' OR title LIKE '%381 agreement%' OR title LIKE '%380 economic%'
  OR title LIKE '%enterprise zone%' OR title LIKE '%economic development agreement%'
  OR title LIKE '%economic development incentive%' OR title LIKE '%incentive agreement%'
  OR title LIKE '%performance agreement%' OR title LIKE '%development incentive%'
  OR title LIKE '%business incentive%' OR title LIKE '%economic incentive%'
  OR title LIKE '%community reinvestment area%' OR title LIKE '%industrial facilities exemption%'
  OR title LIKE '%industrial development revenue%' OR title LIKE '%industrial revenue bond%'
  OR title LIKE '%LERTA%' OR title LIKE '%brownfield%plan%' OR title LIKE '%job creation%'
  OR title LIKE '%economic development grant%' OR title LIKE '%tax exemption agreement%'
  OR title LIKE '%fee in lieu of%tax%' OR title LIKE '%fee-in-lieu of%tax%' OR title LIKE '%job%grant%'
  OR title LIKE '%sales tax rebate%' OR title LIKE '%sales tax sharing%'
  OR title LIKE '%revenue sharing agreement%' OR title LIKE '%tax credit%agreement%'
  OR title LIKE '%nondisclosure%' OR title LIKE '%non-disclosure%')
  AND title NOT LIKE '%nuisance%' AND title NOT LIKE '%summary abatement%'
  AND title NOT LIKE '%CODE OFFICER%' AND title NOT LIKE '%pilot program%' AND title NOT LIKE '%pilot project%') a
JOIN meetings m ON m.id = a.meeting_id
JOIN governments g ON g.id = a.government_id
JOIN meeting_sources ms ON ms.id = m.meeting_source_id
ORDER BY g.state, g.name, m.meeting_date;
