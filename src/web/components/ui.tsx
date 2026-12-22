// Primitives in the style of shadcn/ui, without its CLI or Radix: native elements, cva and
// tailwind-merge. Token classes only (src/web/styles/globals.css); no colours of their own.
import { cva, type VariantProps } from "class-variance-authority";
import { type ClassValue, clsx } from "clsx";
import { type ComponentProps, type ReactNode, useEffect, useId, useRef } from "react";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export const focusRing =
  "outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background";
const motion = "transition-colors duration-150 ease-out";

export const buttonVariants = cva(
  cn(
    "inline-flex items-center justify-center gap-2 rounded-lg font-medium whitespace-nowrap",
    "disabled:pointer-events-none disabled:opacity-50",
    motion,
    focusRing,
  ),
  {
    variants: {
      variant: {
        primary: "bg-primary text-primary-foreground hover:bg-primary/90",
        secondary: "border border-border bg-surface-2 text-foreground hover:bg-border",
        ghost: "text-foreground hover:bg-surface-2",
        destructive: "bg-status-down text-surface hover:bg-status-down/90",
      },
      size: { sm: "h-8 px-3 text-xs", md: "h-9 px-4 text-sm" },
    },
    defaultVariants: { variant: "primary", size: "md" },
  },
);

export type ButtonProps = ComponentProps<"button"> & VariantProps<typeof buttonVariants>;

/** `type` defaults to "button": a button never submits a form by accident. */
export function Button({ className, variant, size, type = "button", ...props }: ButtonProps) {
  return (
    <button type={type} className={cn(buttonVariants({ variant, size }), className)} {...props} />
  );
}

const field = cn(
  "h-9 w-full rounded-lg border border-border bg-surface px-3 text-sm text-foreground",
  "placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50",
  "aria-invalid:border-status-down",
  motion,
  focusRing,
);

export function Input({ className, ...props }: ComponentProps<"input">) {
  return <input className={cn(field, className)} {...props} />;
}

export function Label({ className, ...props }: ComponentProps<"label">) {
  // biome-ignore lint/a11y/noLabelWithoutControl: callers pass htmlFor or wrap the control.
  return <label className={cn("text-sm font-medium text-foreground", className)} {...props} />;
}

export function Select({ className, ...props }: ComponentProps<"select">) {
  return <select className={cn(field, "pr-8", className)} {...props} />;
}

export type SwitchProps = Omit<
  ComponentProps<"input">,
  "type" | "role" | "checked" | "defaultChecked"
> & {
  /** Controlled, so aria-checked always matches what is shown. */
  checked: boolean;
};

/** A native checkbox announced as a switch; label it like any other field. */
export function Switch({ className, checked, ...props }: SwitchProps) {
  return (
    <input
      type="checkbox"
      role="switch"
      checked={checked}
      aria-checked={checked}
      className={cn(
        "relative h-5 w-9 shrink-0 cursor-pointer appearance-none rounded-full bg-border",
        "before:absolute before:top-0.5 before:left-0.5 before:size-4 before:rounded-full",
        "before:bg-surface before:shadow-sm before:transition-transform before:duration-150",
        "checked:bg-primary checked:before:translate-x-4",
        "disabled:cursor-not-allowed disabled:opacity-50",
        motion,
        focusRing,
        className,
      )}
      {...props}
    />
  );
}

/** Cards: shadow in the light theme, border only in the dark one. */
export function Card({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "rounded-xl border border-border bg-surface text-foreground shadow-sm dark:shadow-none",
        className,
      )}
      {...props}
    />
  );
}

export function Badge({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border border-border bg-surface-2 px-2 py-0.5",
        "text-xs font-medium text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

export function Skeleton({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      aria-hidden="true"
      className={cn("rounded-lg bg-surface-2 motion-safe:animate-pulse", className)}
      {...props}
    />
  );
}

export type DialogProps = {
  open: boolean;
  /** Called on Esc, on the close button and after a native close; set `open` to false here. */
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
};

/**
 * Modal over the native <dialog>: showModal() traps focus, Esc closes it and the browser returns
 * focus to the element that opened it.
 */
export function Dialog({ open, onClose, title, description, children, className }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={description === undefined ? undefined : descriptionId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={() => {
        if (open) onClose();
      }}
      className={cn(
        "m-auto w-full max-w-lg rounded-xl border border-border bg-surface p-6 text-foreground",
        "shadow-sm backdrop:bg-foreground/40 dark:shadow-none",
        className,
      )}
    >
      <div className="mb-4 flex items-start justify-between gap-4">
        <div>
          <h2 id={titleId} className="text-lg font-semibold">
            {title}
          </h2>
          {description === undefined ? null : (
            <p id={descriptionId} className="mt-1 text-sm text-muted-foreground">
              {description}
            </p>
          )}
        </div>
        <Button variant="ghost" size="sm" aria-label="Cerrar" onClick={onClose}>
          ✕
        </Button>
      </div>
      {open ? children : null}
    </dialog>
  );
}

const alertVariants = cva("rounded-lg border px-4 py-3 text-sm", {
  variants: {
    tone: {
      error: "border-status-down bg-status-down-bg text-status-down",
      warning: "border-status-degraded bg-status-degraded-bg text-status-degraded",
      success: "border-status-up bg-status-up-bg text-status-up",
      info: "border-border bg-surface-2 text-foreground",
    },
  },
  defaultVariants: { tone: "error" },
});

export function Alert({
  className,
  tone,
  ...props
}: ComponentProps<"div"> & VariantProps<typeof alertVariants>) {
  return <div role="alert" className={cn(alertVariants({ tone }), className)} {...props} />;
}
