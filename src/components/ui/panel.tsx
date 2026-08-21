import { cn } from "@/lib/utils";

/**
 * The layout unit for every screen: a bordered surface with a titled header rail
 * and a flush body. One radius, one border weight, one header height — so a page
 * of eight panels reads as one document rather than eight cards.
 */
export function Panel({
  className,
  ...props
}: React.ComponentProps<"section">) {
  return (
    <section
      className={cn(
        "overflow-hidden rounded-lg border bg-card text-card-foreground",
        className,
      )}
      {...props}
    />
  );
}

export function PanelHeader({
  title,
  description,
  action,
  className,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <header
      className={cn(
        "flex items-start justify-between gap-4 border-b bg-muted/30 px-4 py-2.5",
        className,
      )}
    >
      <div className="min-w-0">
        <h2 className="text-[13px] font-semibold tracking-tight">{title}</h2>
        {description ? (
          <p className="mt-0.5 text-[11.5px] leading-snug text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </header>
  );
}

export function PanelBody({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("px-4 py-3.5", className)} {...props} />;
}

/** A label/value row. The workhorse of the case detail screen. */
export function Field({
  label,
  children,
  mono = false,
  className,
}: {
  label: React.ReactNode;
  children: React.ReactNode;
  mono?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("flex items-baseline justify-between gap-4 py-1", className)}>
      <dt className="text-[12px] text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "text-right text-[12.5px] tabular-nums",
          mono && "font-mono text-[12px]",
        )}
      >
        {children}
      </dd>
    </div>
  );
}

/** Empty, loading and error states share one shape so they never look ad hoc. */
export function PanelState({
  title,
  detail,
  action,
}: {
  title: string;
  detail?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
      <p className="text-[13px] font-medium">{title}</p>
      {detail ? (
        <p className="max-w-md text-[12px] leading-relaxed text-muted-foreground">
          {detail}
        </p>
      ) : null}
      {action ? <div className="mt-1">{action}</div> : null}
    </div>
  );
}
