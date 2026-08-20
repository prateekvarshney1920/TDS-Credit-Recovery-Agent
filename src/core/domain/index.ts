/**
 * Domain barrel. Import closed value sets and domain types from "@/core/domain".
 *
 * The case lifecycle lives in "@/core/state-machine" and is re-exported here so
 * that CaseStatus is available alongside the other closed sets.
 */
export * from "@/core/domain/values";
export * from "@/core/domain/identifiers";
export type * from "@/core/domain/types";
export {
  CASE_STATUSES,
  isCaseStatus,
  INITIAL_CASE_STATUS,
  FALLBACK_CASE_STATUS,
  TERMINAL_CASE_STATUSES,
  SYSTEM_ONLY_STATUSES,
  NEEDS_HUMAN_STATUSES,
} from "@/core/state-machine";
export type { CaseStatus, TransitionActor } from "@/core/state-machine";
