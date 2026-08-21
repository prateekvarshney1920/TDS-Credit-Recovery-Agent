/**
 * The CommunicationBrief — the only thing the Communication Agent receives.
 *
 * It wraps the Phase 4 `EvidenceBundle` rather than re-deriving the facts, for
 * two reasons: there is one place where the case's authoritative facts are
 * assembled (and one place where ground truth is stripped by construction), and
 * the fact fence can reuse the same allow-list, so a draft can only cite what the
 * investigation could cite.
 *
 * Adds only what writing a letter needs: who to address, and what the
 * investigation concluded.
 */

import type { CommunicationKind } from "@/core/domain";
import {
  buildEvidenceBundle,
  CASE_INCLUDE,
  type EvidenceBundle,
  type InvestigationResult,
} from "@/agents/investigator";
import { formatInr } from "@/lib/format";

export interface CommunicationBrief {
  caseId: string;
  kind: CommunicationKind;
  /** Authoritative facts. Shared with the Investigator, ground truth stripped. */
  bundle: EvidenceBundle;
  /** The accepted investigation, when one exists. */
  investigation: InvestigationResult | null;
  /** The remedy the deterministic layer settled on. */
  requestedAction: string;
  recipient: {
    organisation: string;
    contactName: string;
    /** Whether a usable address exists. The address itself is not needed here. */
    hasContact: boolean;
  };
  sender: {
    organisation: string;
    pan: string;
  };
  /** Rupee string for display in the letter, from integer paise. */
  amountAtStake: string;
}

type CaseRow = Parameters<typeof buildEvidenceBundle>[0];

export { CASE_INCLUDE };

export function buildCommunicationBrief(input: {
  row: CaseRow & {
    deductor: { name: string; contactName: string; contactEmail: string };
    recommendedAction: string | null;
    recoverablePaise: bigint;
  };
  investigation: InvestigationResult | null;
  kind: CommunicationKind;
  sender: { organisation: string; pan: string };
}): CommunicationBrief {
  const { row, investigation, kind, sender } = input;
  const bundle = buildEvidenceBundle(row);

  return {
    caseId: row.id,
    kind,
    bundle,
    investigation,
    // The investigation may refine the action, but only within what the
    // deterministic track permits — Phase 4 guardrails already enforced that.
    requestedAction:
      investigation?.recovery.recommendedAction ?? row.recommendedAction ?? "MANUAL_REVIEW",
    recipient: {
      organisation: row.deductor.name,
      contactName: row.deductor.contactName,
      hasContact: row.deductor.contactEmail.length > 0,
    },
    sender,
    amountAtStake: formatInr(row.recoverablePaise),
  };
}
