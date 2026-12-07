import type { ReactNode } from "react";

/** Generic centered modal shell — distinct from PatternRulesDrawer's slide-in-from-right
 * drawer (that's for editing a long list; this is for a short picker or a detail view). */
export default function Modal({
  open,
  onClose,
  title,
  children,
  maxWidth = "max-w-lg",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  maxWidth?: string;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div
        className={`relative w-full ${maxWidth} bg-gray-950 border border-gray-800 rounded-lg p-6 space-y-4 max-h-[85vh] overflow-y-auto`}
      >
        <div className="flex items-start justify-between gap-4">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button
            onClick={onClose}
            className="min-w-11 min-h-11 px-3 py-1.5 rounded bg-gray-800 hover:bg-gray-700 text-sm shrink-0"
          >
            Close
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
