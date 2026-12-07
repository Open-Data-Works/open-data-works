import { useRef, type ReactNode } from "react";
import { useClickOutside } from "../hooks/useClickOutside.js";

/**
 * The one "open on click" primitive for this app: a trigger plus an absolutely
 * positioned panel that closes on outside click or Escape. Fully controlled
 * (`open`/`onClose`) so callers that need only one dropdown open at a time
 * (e.g. DataTable's per-column filters) can coordinate that themselves — this
 * component only owns the outside-click/Escape behavior, not the open state.
 *
 * The click-outside ref wraps trigger + panel together, not just the panel:
 * that way clicking the trigger itself never races with the outside-click
 * listener (see useClickOutside's module doc) — the trigger's own onClick is
 * solely responsible for toggling `open`.
 */
export default function Dropdown({
  open,
  onClose,
  trigger,
  align = "left",
  panelClassName = "",
  children,
}: {
  open: boolean;
  onClose: () => void;
  trigger: ReactNode;
  align?: "left" | "right";
  panelClassName?: string;
  children: ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  useClickOutside(containerRef, onClose, open);

  return (
    <div className="relative" ref={containerRef}>
      {trigger}
      {open && (
        <div
          className={`absolute ${align === "right" ? "right-0" : "left-0"} top-full mt-1 z-30 rounded-lg border border-gray-800 bg-gray-900 p-1.5 shadow-xl ${panelClassName}`}
        >
          {children}
        </div>
      )}
    </div>
  );
}
