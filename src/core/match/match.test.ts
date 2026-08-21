import { describe, expect, it } from "vitest";
import { SECTION_RATE_BPS, type Quarter, type Section } from "@/core/domain";
import { addDays, quarterBounds } from "@/core/calendar";
import { rupeesToPaise, tdsAtBps } from "@/core/money";
import {
  MIN_LINK_SCORE,
  MIN_MARGIN,
  SIGNAL_WEIGHTS,
  buildCandidateIndex,
  findCandidates,
  levelForScore,
  matchLedger,
  scoreCandidate,
  type EngineCreditRow,
  type EngineLedgerRow,
} from "@/core/match";

const FY = "2024-25";
const AY = "2025-26";
const OUR_PAN = "AABCN1234K";
const TAN = "MUMK10001A";

function ledgerRow(over: Partial<EngineLedgerRow> = {}): EngineLedgerRow {
  const section: Section = over.section ?? "194J";
  const quarter: Quarter = over.quarter ?? 1;
  const grossPaise = over.grossPaise ?? rupeesToPaise(1_00_000);
  const rate = over.tdsRateBps ?? SECTION_RATE_BPS[section];
  const paymentDate = over.paymentDate ?? addDays(quarterBounds(FY, quarter).start, 20);
  return {
    id: "led_1",
    txnRef: "TXN-1",
    invoiceNo: "INV-1",
    deductorId: "det_1",
    deductorNameRaw: "Kestrel Consulting Pvt Ltd",
    deductorTanRaw: TAN,
    deducteePan: OUR_PAN,
    invoiceDate: addDays(paymentDate, -30),
    paymentDate,
    grossPaise,
    tdsRateBps: rate,
    tdsExpectedPaise: tdsAtBps(grossPaise, rate),
    section,
    fy: FY,
    quarter,
    bookStatus: "BOOKED",
    ...over,
  };
}

function creditRow(over: Partial<EngineCreditRow> = {}): EngineCreditRow {
  const section: Section = over.section ?? "194J";
  const quarter: Quarter = over.quarter ?? 1;
  const grossPaise = over.grossReportedPaise ?? rupeesToPaise(1_00_000);
  return {
    id: "tcr_1",
    statementId: "CIN-1",
    deductorNameReported: "KESTREL CONSULTING PRIVATE LIMITED",
    deductorTan: TAN,
    deducteePan: OUR_PAN,
    creditDate: over.creditDate ?? addDays(quarterBounds(FY, quarter).start, 20),
    grossReportedPaise: grossPaise,
    tdsCreditedPaise:
      over.tdsCreditedPaise ?? tdsAtBps(grossPaise, SECTION_RATE_BPS[section]),
    section,
    ay: AY,
    quarter,
    filingStatus: "F",
    version: 1,
    ...over,
  };
}

describe("signal weights", () => {
  it("sum to exactly one, so a perfect match scores 1.00", () => {
    const total = Object.values(SIGNAL_WEIGHTS).reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(1, 10);
  });

  it("cannot be satisfied by identity alone", () => {
    // The invariant behind MIN_LINK_SCORE: TAN plus PAN must not reach the floor.
    expect(SIGNAL_WEIGHTS.tan + SIGNAL_WEIGHTS.pan).toBeLessThan(MIN_LINK_SCORE);
  });
});

describe("level bands", () => {
  it("maps scores to levels", () => {
    expect(levelForScore(1)).toBe("L1_EXACT");
    expect(levelForScore(0.95)).toBe("L2_STRONG");
    expect(levelForScore(0.75)).toBe("L3_TOLERANT");
    expect(levelForScore(0.67)).toBe("L4_FUZZY");
  });
});

describe("scoring truth table", () => {
  it("L1 — everything exact scores 1.00", () => {
    const facts = scoreCandidate(ledgerRow(), creditRow());
    expect(facts.score).toBe(1);
    expect(facts.veto).toBeUndefined();
    expect(levelForScore(facts.score)).toBe("L1_EXACT");
  });

  it("L2 — a sub-rupee difference stays strong", () => {
    const ledger = ledgerRow();
    const facts = scoreCandidate(
      ledger,
      creditRow({ tdsCreditedPaise: ledger.tdsExpectedPaise - 40n }),
    );
    expect(facts.tdsResult).toBe("within_tolerance");
    expect(levelForScore(facts.score)).toBe("L2_STRONG");
  });

  it("L2 — a one-character PAN slip stays strong", () => {
    const facts = scoreCandidate(ledgerRow(), creditRow({ deducteePan: "AABCN1234R" }));
    expect(facts.panResult).toBe("near_miss");
    expect(facts.panDiff).toBe(1);
    expect(facts.score).toBeGreaterThan(0.9);
    expect(facts.veto).toBeUndefined();
  });

  it("L3 — a wrong applied rate is tolerable but clearly weaker", () => {
    const ledger = ledgerRow({ section: "194J" });
    // 2% applied where 10% was due, on the same gross.
    const facts = scoreCandidate(
      ledger,
      creditRow({ tdsCreditedPaise: tdsAtBps(ledger.grossPaise, 200) }),
    );
    expect(facts.tdsResult).toBe("short");
    expect(facts.grossResult).toBe("exact");
    expect(facts.score).toBeGreaterThanOrEqual(MIN_LINK_SCORE);
    expect(levelForScore(facts.score)).toBe("L3_TOLERANT");
  });

  it("L4 — identity rescued by the deductor name", () => {
    const facts = scoreCandidate(ledgerRow(), creditRow({ deductorTan: "DELX99999Z" }));
    expect(facts.tanResult).toBe("different");
    expect(facts.tanScore).toBeGreaterThan(0);
    expect(facts.score).toBeGreaterThanOrEqual(MIN_LINK_SCORE);
    expect(facts.veto).toBeUndefined();
  });

  it("a period shift of one quarter is scored, not vetoed", () => {
    const facts = scoreCandidate(
      ledgerRow({ quarter: 2 }),
      creditRow({ quarter: 3, creditDate: addDays(quarterBounds(FY, 3).start, 5) }),
    );
    expect(facts.periodResult).toBe("adjacent");
    expect(facts.veto).toBeUndefined();
  });

  it("a wrong assessment year is scored, not vetoed", () => {
    const facts = scoreCandidate(ledgerRow(), creditRow({ ay: "2026-27" }));
    expect(facts.periodResult).toBe("wrong_year");
    expect(facts.veto).toBeUndefined();
  });
});

describe("vetoes — the safety rails", () => {
  it("rejects a PAN belonging to another taxpayer", () => {
    const facts = scoreCandidate(ledgerRow(), creditRow({ deducteePan: "ZZXYQ9876W" }));
    expect(facts.veto).toBe("PAN_BELONGS_TO_ANOTHER_TAXPAYER");
  });

  it("rejects a credit row with no deductee PAN", () => {
    expect(scoreCandidate(ledgerRow(), creditRow({ deducteePan: "" })).veto).toBe(
      "MALFORMED_CREDIT_IDENTIFIER",
    );
  });

  it("rejects a credit row with no deductor TAN", () => {
    expect(scoreCandidate(ledgerRow(), creditRow({ deductorTan: "" })).veto).toBe(
      "MALFORMED_CREDIT_IDENTIFIER",
    );
  });

  it("rejects an unrelated deductor even when the amount is exact", () => {
    const facts = scoreCandidate(
      ledgerRow(),
      creditRow({ deductorTan: "DELX99999Z", deductorNameReported: "Quartz Pharma Ltd" }),
    );
    expect(facts.veto).toBe("DEDUCTOR_IDENTITY_UNRELATED");
  });

  it("rejects a credit two quarters away", () => {
    const facts = scoreCandidate(
      ledgerRow({ quarter: 1 }),
      creditRow({ quarter: 3, creditDate: addDays(quarterBounds(FY, 3).start, 5) }),
    );
    expect(facts.veto).toBe("PERIOD_TOO_DISTANT");
  });

  it("rejects an inexact amount on a different date", () => {
    const ledger = ledgerRow();
    const facts = scoreCandidate(
      ledger,
      creditRow({
        tdsCreditedPaise: rupeesToPaise(7_000),
        grossReportedPaise: rupeesToPaise(70_000),
        creditDate: addDays(ledger.paymentDate, 3),
      }),
    );
    expect(facts.veto).toBe("AMOUNT_AND_DATE_BOTH_DISAGREE");
  });

  it("rejects an incoherent excess — more tax on a smaller payment", () => {
    const facts = scoreCandidate(
      ledgerRow(),
      creditRow({
        grossReportedPaise: rupeesToPaise(50_000),
        tdsCreditedPaise: rupeesToPaise(15_000),
      }),
    );
    expect(facts.veto).toBe("EXCESS_CREDIT_INCOHERENT");
  });

  it("accepts a coherent excess — we understated the payment", () => {
    const ledger = ledgerRow();
    const gross = rupeesToPaise(1_50_000);
    const facts = scoreCandidate(
      ledger,
      creditRow({
        grossReportedPaise: gross,
        tdsCreditedPaise: tdsAtBps(gross, ledger.tdsRateBps),
      }),
    );
    expect(facts.tdsResult).toBe("excess");
    expect(facts.veto).toBeUndefined();
  });

  it("rejects identity with no transaction evidence at all", () => {
    // Same deductor and quarter, but a wholly different invoice.
    const ledger = ledgerRow();
    const facts = scoreCandidate(
      ledger,
      creditRow({
        grossReportedPaise: rupeesToPaise(5_000),
        tdsCreditedPaise: rupeesToPaise(500),
        creditDate: ledger.paymentDate,
      }),
    );
    expect(facts.veto).toBe("TRANSACTION_EVIDENCE_ABSENT");
  });
});

describe("candidate generation", () => {
  it("finds a counterpart through each blocking key", () => {
    const ledger = ledgerRow();
    // Reachable only by name (TAN differs), only by amount (identity differs),
    // and normally by TAN.
    const credits = [
      creditRow({ id: "by_tan" }),
      creditRow({ id: "by_name", deductorTan: "DELX99999Z" }),
      creditRow({
        id: "by_amount",
        deductorTan: "JAIZ11111Q",
        deductorNameReported: "Totally Different Ltd",
      }),
    ];
    const index = buildCandidateIndex(credits);
    const found = findCandidates(ledger, index).map((c) => c.id);
    expect(found).toContain("by_tan");
    expect(found).toContain("by_name");
    expect(found).toContain("by_amount");
  });

  it("returns candidates in a stable order regardless of input order", () => {
    const ledger = ledgerRow();
    const a = creditRow({ id: "tcr_a" });
    const b = creditRow({ id: "tcr_b" });
    const forward = findCandidates(ledger, buildCandidateIndex([a, b])).map((c) => c.id);
    const reverse = findCandidates(ledger, buildCandidateIndex([b, a])).map((c) => c.id);
    expect(forward).toEqual(reverse);
  });

  it("does not surface a row for an unrelated deductor, amount and period", () => {
    const index = buildCandidateIndex([
      creditRow({
        id: "unrelated",
        deductorTan: "JAIZ11111Q",
        deductorNameReported: "Totally Different Ltd",
        quarter: 4,
        grossReportedPaise: rupeesToPaise(9_99_999),
        tdsCreditedPaise: rupeesToPaise(12_345),
        creditDate: addDays(quarterBounds(FY, 4).start, 5),
      }),
    ]);
    expect(findCandidates(ledgerRow(), index)).toHaveLength(0);
  });
});

describe("1:1 assignment and the ambiguity margin", () => {
  it("gives one credit to exactly one claim", () => {
    const a = ledgerRow({ id: "led_a" });
    const b = ledgerRow({ id: "led_b", txnRef: "TXN-2" });
    const assignment = matchLedger([a, b], [creditRow({ id: "tcr_only" })]);
    const linked = assignment.links.filter((l) => l.chosenCreditId !== null);
    expect(linked).toHaveLength(1);
    // Deterministic tie-break: the lower ledger id wins.
    expect(linked[0]?.ledgerId).toBe("led_a");
  });

  it("refuses to choose inside the margin", () => {
    const ledger = ledgerRow();
    const gross = ledger.grossPaise;
    // Two candidates equally far away in opposite directions.
    const low = creditRow({
      id: "tcr_low",
      grossReportedPaise: (gross * 95n) / 100n,
      tdsCreditedPaise: tdsAtBps((gross * 95n) / 100n, ledger.tdsRateBps),
    });
    const high = creditRow({
      id: "tcr_high",
      grossReportedPaise: (gross * 105n) / 100n,
      tdsCreditedPaise: tdsAtBps((gross * 105n) / 100n, ledger.tdsRateBps),
    });
    const assignment = matchLedger([ledger], [low, high]);
    const link = assignment.links[0];
    expect(link?.ambiguous).toBe(true);
    expect(link?.chosenCreditId).toBeNull();
    expect(assignment.contestedCreditIds.size).toBe(2);
  });

  it("chooses when the margin is comfortable", () => {
    const ledger = ledgerRow();
    const exact = creditRow({ id: "tcr_exact" });
    const weak = creditRow({
      id: "tcr_weak",
      grossReportedPaise: (ledger.grossPaise * 70n) / 100n,
      tdsCreditedPaise: tdsAtBps((ledger.grossPaise * 70n) / 100n, ledger.tdsRateBps),
    });
    const link = matchLedger([ledger], [exact, weak]).links[0];
    expect(link?.chosenCreditId).toBe("tcr_exact");
    expect(link?.margin).not.toBeNull();
    expect(link?.margin).toBeGreaterThanOrEqual(MIN_MARGIN);
  });

  it("treats identical rows as a duplicate, not an ambiguity", () => {
    const ledger = ledgerRow();
    const link = matchLedger(
      [ledger],
      [creditRow({ id: "tcr_a" }), creditRow({ id: "tcr_b", statementId: "CIN-2" })],
    ).links[0];
    expect(link?.ambiguous).toBe(false);
    expect(link?.chosenCreditId).toBe("tcr_a");
    expect(link?.duplicateCreditIds).toEqual(["tcr_b"]);
  });

  it("does not call two same-amount invoices on different dates a duplicate", () => {
    // A monthly retainer: same amount, same quarter, different transaction dates.
    const ledger = ledgerRow();
    const link = matchLedger(
      [ledger],
      [
        creditRow({ id: "tcr_a" }),
        creditRow({
          id: "tcr_b",
          statementId: "CIN-2",
          creditDate: addDays(ledger.paymentDate, 15),
        }),
      ],
    ).links[0];
    expect(link?.duplicateCreditIds).toEqual([]);
  });

  it("reports no viable candidate when everything is vetoed", () => {
    const link = matchLedger(
      [ledgerRow()],
      [creditRow({ id: "tcr_other", deducteePan: "ZZXYQ9876W" })],
    ).links[0];
    expect(link?.blockedCandidateCount).toBeGreaterThan(0);
    expect(link?.candidateCount).toBe(0);
    expect(link?.chosenCreditId).toBeNull();
    expect(link?.vetoedReasons).toContain("PAN_BELONGS_TO_ANOTHER_TAXPAYER");
  });

  it("is order independent", () => {
    const rows = [
      ledgerRow({ id: "led_a" }),
      ledgerRow({ id: "led_b", txnRef: "TXN-2", quarter: 2, paymentDate: addDays(quarterBounds(FY, 2).start, 20) }),
    ];
    const credits = [creditRow({ id: "tcr_a" }), creditRow({ id: "tcr_b", quarter: 2, creditDate: addDays(quarterBounds(FY, 2).start, 20) })];
    const digest = (input: ReturnType<typeof matchLedger>) =>
      input.links
        .map((l) => `${l.ledgerId}->${l.chosenCreditId}`)
        .sort()
        .join(",");
    expect(digest(matchLedger(rows, credits))).toBe(
      digest(matchLedger([...rows].reverse(), [...credits].reverse())),
    );
  });
});
