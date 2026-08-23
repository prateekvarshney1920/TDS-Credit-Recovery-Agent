import { cn } from "@/lib/utils";
import { TONE_CHIP, TONE_DOT, type Tone } from "@/lib/labels";

/**
 * A status chip. Deliberately squarer and quieter than the shadcn Badge — in a
 * dense financial table a pill reads as decoration, a chip reads as data.
 */
export function Chip({
  tone = "neutral",
  dot = false,
  className,
  children,
  ...props
}: React.ComponentProps<"span"> & { tone?: Tone; dot?: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-md border px-1.5 py-[1.5px] text-[10.5px] font-medium whitespace-nowrap",
        TONE_CHIP[tone],
        className,
      )}
      {...props}
    >
      {dot ? (
        <span className={cn("size-1.5 shrink-0 rounded-full", TONE_DOT[tone])} aria-hidden />
      ) : null}
      {children}
    </span>
  );
}
