/**
 * Candidate generation by deterministic blocking.
 *
 * A full cross product would be 6,000 x 5,691 = 34 million comparisons. Instead
 * we build six hash indexes over the credit rows once, then look a ledger row up
 * in each and union the results.
 *
 * Complexity: O(M) to index, O(1) average per lookup, O(N x k) to score, where k
 * is the candidate count per ledger row (typically well under 100 and bounded by
 * how many rows a single deductor filed in a quarter). In practice this is a
 * ~500x reduction against the cross product.
 *
 * The blocks are chosen so that every defect the domain allows still surfaces
 * its true counterpart:
 *
 *   B1 tan + quarter    the ordinary case
 *   B2 tan              period shifts, and anything filed in the wrong quarter
 *   B3 name + quarter   wrong-TAN cases, where identity survives only in the name
 *   B4 name             wrong TAN *and* wrong quarter
 *   B5 amount + quarter identity broken on both sides but the money is exact
 *   B6 amount           last resort for an exact amount in another quarter
 *
 * A row missing its TAN is still reachable through B3/B4/B5, which is what makes
 * malformed statement rows visible rather than silently dropped.
 */

import { normalizeCompanyName } from "@/core/normalize";
import type { EngineCreditRow, EngineLedgerRow } from "@/core/match/types";

export interface CandidateIndex {
  byTanQuarter: Map<string, EngineCreditRow[]>;
  byTan: Map<string, EngineCreditRow[]>;
  byNameQuarter: Map<string, EngineCreditRow[]>;
  byName: Map<string, EngineCreditRow[]>;
  byAmountQuarter: Map<string, EngineCreditRow[]>;
  byAmount: Map<string, EngineCreditRow[]>;
  /** Every indexed row, for the unclaimed-credit pass. */
  all: readonly EngineCreditRow[];
}

function push<K>(map: Map<K, EngineCreditRow[]>, key: K, row: EngineCreditRow): void {
  const bucket = map.get(key);
  if (bucket) bucket.push(row);
  else map.set(key, [row]);
}

export function buildCandidateIndex(
  credits: readonly EngineCreditRow[],
): CandidateIndex {
  const index: CandidateIndex = {
    byTanQuarter: new Map(),
    byTan: new Map(),
    byNameQuarter: new Map(),
    byName: new Map(),
    byAmountQuarter: new Map(),
    byAmount: new Map(),
    all: credits,
  };

  for (const credit of credits) {
    const tan = credit.deductorTan;
    const name = normalizeCompanyName(credit.deductorNameReported);
    const amount = credit.tdsCreditedPaise.toString();

    if (tan.length > 0) {
      push(index.byTanQuarter, `${tan}|${credit.quarter}`, credit);
      push(index.byTan, tan, credit);
    }
    if (name.length > 0) {
      push(index.byNameQuarter, `${name}|${credit.quarter}`, credit);
      push(index.byName, name, credit);
    }
    push(index.byAmountQuarter, `${amount}|${credit.quarter}`, credit);
    push(index.byAmount, amount, credit);
  }

  return index;
}

/**
 * Candidate rows for one ledger entry, deduplicated and ordered deterministically
 * by credit id so the downstream ranking never depends on insertion order.
 */
export function findCandidates(
  ledger: EngineLedgerRow,
  index: CandidateIndex,
): EngineCreditRow[] {
  const seen = new Set<string>();
  const out: EngineCreditRow[] = [];

  const take = (rows: EngineCreditRow[] | undefined) => {
    if (!rows) return;
    for (const row of rows) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      out.push(row);
    }
  };

  const tan = ledger.deductorTanRaw;
  const name = normalizeCompanyName(ledger.deductorNameRaw);
  const amount = ledger.tdsExpectedPaise.toString();
  const quarter = ledger.quarter;

  take(index.byTanQuarter.get(`${tan}|${quarter}`));
  take(index.byTan.get(tan));
  take(index.byNameQuarter.get(`${name}|${quarter}`));
  take(index.byName.get(name));
  take(index.byAmountQuarter.get(`${amount}|${quarter}`));
  take(index.byAmount.get(amount));

  out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}
