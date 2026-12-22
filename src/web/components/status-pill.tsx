import { CircleCheck, CirclePause, CircleX, LoaderCircle, TriangleAlert } from "lucide-react";
import { STATUS_META, type StatusTone, type SystemStatus } from "../lib/types.ts";
import { cn } from "./ui.tsx";

const ICONS = {
  UP: CircleCheck,
  DEGRADED: TriangleAlert,
  DOWN: CircleX,
  PAUSED: CirclePause,
  UNKNOWN: LoaderCircle,
} satisfies Record<SystemStatus, unknown>;

// Full class names, so Tailwind's scanner finds every one of them.
const TONES: Record<StatusTone, string> = {
  up: "bg-status-up-bg text-status-up",
  degraded: "bg-status-degraded-bg text-status-degraded",
  down: "bg-status-down-bg text-status-down",
  paused: "bg-status-paused-bg text-status-paused",
};

/** Status as icon + text, never colour alone. */
export function StatusPill({ status, className }: { status: SystemStatus; className?: string }) {
  const meta = STATUS_META[status];
  const Icon = ICONS[status];
  return (
    <span
      data-status={status}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium",
        TONES[meta.tone],
        className,
      )}
    >
      <Icon
        aria-hidden="true"
        className={cn("size-3.5", status === "UNKNOWN" && "motion-safe:animate-spin")}
      />
      {meta.label}
    </span>
  );
}
