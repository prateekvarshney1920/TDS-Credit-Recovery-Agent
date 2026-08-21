/** Static application identity and display constants. */
export const APP = {
  /** Machine-readable service id — used by /api/health and logs. */
  service: "tds-credit-recovery-agent",
  name: "TDS Credit Recovery Agent",
  shortName: "TDS Recovery",
  version: "0.1.0",
  /** The entity whose books this instance reconciles (synthetic in all phases). */
  entity: {
    name: "Nexora Technologies Pvt Ltd",
    pan: "AABCN1234K",
    financialYear: "2024-25",
  },
  /** Every dataset in this prototype is synthetic. Surfaced in the UI, never hidden. */
  dataIsSynthetic: true,
} as const;

/** Primary navigation. */
export const NAV = [
  { href: "/", label: "Dashboard" },
  { href: "/cases", label: "Recovery Queue" },
] as const;
