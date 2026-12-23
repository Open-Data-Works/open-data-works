import { describe, expect, it } from "vitest";
import {
  CHECK_PHRASES,
  LIVE_CHECK_PHRASES,
  PILOT_EVIDENCE_FILES,
  checkPhrases,
  PilotEvidenceError,
  archiveSnapshotIds,
  buildPilotEvidence,
  humanize,
  normalizePilotEvidence,
  pilotQuotesByAgendaItem,
  pilotRowRefused,
} from "../trust-evidence.js";
import { RESEARCH_TOPIC_NAMES } from "../research-archive.js";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

describe("normalizePilotEvidence", () => {
  it("maps a row whose snapshot_row is a source_snapshots id (surveillance, immigration)", () => {
    const csv = [
      "row_id,state,government,gov_id,cls,date,body,evidence,source_file,quote,agenda_item_id,snapshot_row,snapshot_sha256,stored_check,live_check",
      `st-0001,AL,CITY OF X,160550,contract_new,2026-10-06,Council,https://x.gov/e,https://api.x/m,"Buy a ""drone"", now",52644,17461,${SHA_A.toUpperCase()},sha_match+exact,exact`,
    ].join("\n");
    const [r] = normalizePilotEvidence("surveillance_tech", csv);
    expect(r).toEqual({
      id: "st-0001",
      topic: "surveillance_tech",
      state: "AL",
      government: "CITY OF X",
      govId: "160550",
      date: "2026-10-06",
      claim: "Contract new · Council",
      cls: "contract_new",
      quote: 'Buy a "drone", now',
      evidenceUrl: "https://x.gov/e",
      sourceFile: "https://api.x/m",
      copies: [{ label: "platform answer", snapshotId: 17461, sha256: SHA_A }],
      storedCheck: "sha_match+exact",
      liveCheck: "exact",
      agendaItemIds: [52644],
    });
  });

  it("maps the data-center pilot's 16-hex snapshot key through archive.csv", () => {
    const csv = [
      "row_id,state,government,gov_id,cls,item,date,evidence,source_file,quote,snapshot_id,snapshot_sha256,quote_check",
      `dc-0001,AK,BOROUGH,100208,moratorium_proposed,Moratorium proposed,2026-11-10,https://e,https://s,quote one,${SHA_A.slice(0, 16)},${SHA_A},exact`,
      `dc-0002,AK,BOROUGH,100208,moratorium_proposed,Moratorium proposed,2026-11-10,https://e,https://s,quote two,${SHA_B.slice(0, 16)},${SHA_B},keyword`,
    ].join("\n");
    const archive = [
      "snapshot_id,outcome,fetched_sha256,snapshot_row",
      `${SHA_A.slice(0, 16)},match,${SHA_A},90043`,
      `${SHA_B.slice(0, 16)},changed,,`,
    ].join("\n");
    const rows = normalizePilotEvidence("datacenter", csv, archive);
    expect(rows[0]!.claim).toBe("Moratorium proposed");
    expect(rows[0]!.copies).toEqual([
      { label: "source document", snapshotId: 90043, sha256: SHA_A },
    ]);
    // Not stored (changed upstream): the sha256 stays, the id is null.
    expect(rows[1]!.copies).toEqual([
      { label: "source document", snapshotId: null, sha256: SHA_B },
    ]);
    expect(rows[1]!.storedCheck).toBe("keyword");
  });

  it("keeps both copies of a tax-incentives row and reads several agenda ids", () => {
    const csv = [
      "row_id,state,government,gov_id,cls,instrument,date,body,evidence,source_document,source_document_sha256,source_document_snapshot_row,quote,agenda_item_id,item_snapshot_row,item_snapshot_sha256,quote_check",
      `ti-0001,AL,CITY,122519,deal,grant_or_agreement,2026-10-26,General,https://e,https://doc,${SHA_B},55665,the quote,"43020; 43021",16410,${SHA_A},snapshot_exact agenda_pdf_exact`,
    ].join("\r\n");
    const [r] = normalizePilotEvidence("tax_incentives", csv);
    expect(r!.claim).toBe("Deal (grant or agreement) · General");
    expect(r!.sourceFile).toBe("https://doc");
    expect(r!.copies).toEqual([
      { label: "platform answer", snapshotId: 16410, sha256: SHA_A },
      { label: "source document", snapshotId: 55665, sha256: SHA_B },
    ]);
    expect(r!.agendaItemIds).toEqual([43020, 43021]);
  });

  it("treats empty and malformed snapshot fields as absent", () => {
    const csv = [
      "row_id,state,government,quote,snapshot_row,snapshot_sha256,agenda_item_ids",
      "os-0001,AK,BOROUGH,q,,not-a-sha,",
      "os-0002,AK,BOROUGH,q,12x,,",
    ].join("\n");
    const rows = normalizePilotEvidence("opioid_settlements", csv);
    expect(rows.map((r) => r.copies)).toEqual([[], []]);
    expect(rows[0]!.claim).toBe("Recorded item");
    expect(rows[0]!.storedCheck).toBeNull();
    expect(rows[0]!.agendaItemIds).toEqual([]);
  });

  it("adds the stored copy of the fetched document from snapshots.csv (energy siting)", () => {
    const csv = `row_id,quote,source_file,snapshot_id,snapshot_sha256\nes-0001,q,https://doc/1,16046,${SHA_A}\nes-0002,q,https://doc/2,16047,\n`;
    const snapshots = [
      "snapshot_id,source_file,outcome,sha256,source_snapshot_row",
      `x,https://doc/1,fetched,${SHA_B},108123`,
      "y,https://doc/2,too_large,,",
    ].join("\n");
    const rows = normalizePilotEvidence("energy_siting", csv, "", snapshots);
    expect(rows[0]!.copies).toEqual([
      { label: "platform answer", snapshotId: 16046, sha256: SHA_A },
      { label: "source document", snapshotId: 108123, sha256: SHA_B },
    ]);
    expect(rows[1]!.copies).toEqual([
      { label: "platform answer", snapshotId: 16047, sha256: null },
    ]);
  });

  it("refuses a row with no id or no quote", () => {
    expect(() => normalizePilotEvidence("police_settlements", "row_id,quote\nps-0001,\n")).toThrow(
      PilotEvidenceError,
    );
    expect(() => normalizePilotEvidence("police_settlements", "row_id,quote\n,q\n")).toThrow(
      /row 2/,
    );
  });

  it("reads the no-bid pilot's route as its class and local AI's kind as detail", () => {
    const nb = [
      "row_id,state,government,gov_id,route,vendor,date,body,evidence,source_file,quote,snapshot_row,snapshot_sha256,quote_check,agenda_item_ids",
      `nb-0001,TX,COUNTY OF X,1,sole_source,Acme,2026-11-10,Commissioners Court,https://e,https://s,sole source exemption,90070,${SHA_A},exact,"11;12"`,
    ].join("\n");
    const [n] = normalizePilotEvidence("no_bid_contracts", nb);
    expect(n!.cls).toBe("sole_source");
    expect(n!.claim).toBe("Sole source · Commissioners Court");
    expect(n!.copies).toEqual([{ label: "platform answer", snapshotId: 90070, sha256: SHA_A }]);
    expect(n!.storedCheck).toBe("exact");
    expect(n!.agendaItemIds).toEqual([11, 12]);
    const ai = [
      "row_id,state,government,gov_id,kind,cls,body,quote,stored_check,live_check",
      "ai-0001,CO,CITY X,2,genai_productivity,contract_new,Council,Buy Copilot,sha_match+exact,not_rechecked",
    ].join("\n");
    const [a] = normalizePilotEvidence("local_ai", ai);
    expect(a!.claim).toBe("Contract new (genai productivity) · Council");
    expect(a!.liveCheck).toBe("not_rechecked");
  });

  it("copies only the redacted quote, never other free-text columns (housing redaction)", () => {
    const csv = [
      "row_id,state,government,gov_id,topic,cls,body,action,matter_file,outcome_raw,quote,stored_check",
      'hz-0001,TX,CITY X,3,rezoning,rezoning,Council,Approve for Jane Roe,Z-1 Jane Roe,Jane Roe ok,"Rezone for [name removed]",sha_match+exact',
    ].join("\n");
    const [r] = normalizePilotEvidence("housing_zoning", csv);
    expect(r!.quote).toBe("Rezone for [name removed]");
    expect(r!.claim).toBe("Rezoning · Council");
    expect(JSON.stringify(r)).not.toContain("Jane Roe");
  });

  it("reads a UTF-8 BOM and non-ASCII text", () => {
    const [r] = normalizePilotEvidence(
      "energy_siting",
      "﻿row_id,quote\nes-0001,Sheriff’s Office — café\n",
    );
    expect(r!.id).toBe("es-0001");
    expect(r!.quote).toBe("Sheriff’s Office — café");
  });
});

describe("archiveSnapshotIds", () => {
  it("keeps only stored rows", () => {
    const m = archiveSnapshotIds(
      "snapshot_id,outcome,snapshot_row\nabc,match,7\ndef,not_fetched,\n",
    );
    expect([...m]).toEqual([["abc", 7]]);
  });
});

describe("buildPilotEvidence", () => {
  it("has an evidence file for every research topic", () => {
    expect(Object.keys(PILOT_EVIDENCE_FILES).sort()).toEqual([...RESEARCH_TOPIC_NAMES].sort());
  });

  it("reads every topic and refuses a duplicate row id", () => {
    const read = (_folder: string, file: string) =>
      file === "archive.csv" ? null : "row_id,quote\nxx-0001,q\n";
    expect(() => buildPilotEvidence(read)).toThrow(/duplicate row id xx-0001/);
  });

  it("refuses a missing evidence file", () => {
    expect(() => buildPilotEvidence(() => null)).toThrow(/is missing/);
  });
});

describe("pilotQuotesByAgendaItem", () => {
  it("maps each cited agenda item to every row's quote, in bundle order", () => {
    const csv = [
      "row_id,quote,agenda_item_id",
      'ps-0001,"Estate of [name removed] v. City",101',
      'ps-0002,"Second claim",101 102',
      "ps-0003,No item,",
    ].join("\n");
    const m = pilotQuotesByAgendaItem(normalizePilotEvidence("police_settlements", csv));
    expect(m.get(101)).toEqual([
      { id: "ps-0001", quote: "Estate of [name removed] v. City", agendaItemIds: [101] },
      { id: "ps-0002", quote: "Second claim", agendaItemIds: [101, 102] },
    ]);
    expect(m.get(102)).toEqual([
      { id: "ps-0002", quote: "Second claim", agendaItemIds: [101, 102] },
    ]);
    expect(m.size).toBe(2);
  });
});

describe("pilotRowRefused", () => {
  it("refuses a row when any item it cites is withheld, or its quote is a private case", () => {
    const row = { quote: "Approve the software contract", agendaItemIds: [1, 2] };
    expect(pilotRowRefused(row, new Set())).toBe(false);
    expect(pilotRowRefused(row, new Set([2]))).toBe(true);
    expect(pilotRowRefused({ ...row, agendaItemIds: [] }, new Set([2]))).toBe(false);
    const seat = "Appoint one lived experience member to the opioid committee: [name removed]";
    expect(pilotRowRefused({ quote: seat, agendaItemIds: [] }, new Set())).toBe(true);
  });
});

describe("humanize", () => {
  it("turns a code into words", () => {
    expect(humanize("agreement_287g")).toBe("Agreement 287g");
    expect(humanize("")).toBe("");
  });
});

describe("checkPhrases", () => {
  it("turns each code of a combined value into plain words, keeping the code", () => {
    expect(checkPhrases("snapshot_exact agenda_pdf_exact")).toEqual([
      { phrase: CHECK_PHRASES["snapshot_exact"], code: "snapshot_exact" },
      { phrase: CHECK_PHRASES["agenda_pdf_exact"], code: "agenda_pdf_exact" },
    ]);
    expect(checkPhrases("not_rechecked", LIVE_CHECK_PHRASES)[0]!.phrase).toMatch(/not re-checked/);
  });
  it("keeps an unknown code as itself and reads empty as nothing", () => {
    expect(checkPhrases("brand_new")).toEqual([{ phrase: "brand_new", code: "brand_new" }]);
    expect(checkPhrases(null)).toEqual([]);
    expect(checkPhrases("  ")).toEqual([]);
  });
});
