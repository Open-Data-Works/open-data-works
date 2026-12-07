import type { ReactNode } from "react";

/**
 * Generic floating shell: sticky to the bottom of whichever scrolling
 * container it's rendered inside (not `position: fixed` + computed sidebar
 * width, unlike the pattern this was modeled on — this app's Layout.tsx is a
 * flex row where `main` already excludes the sidebar and fills the viewport
 * height, so `sticky bottom` lands in the same visual place with far less
 * code). Renders nothing when `visible` is false, so mounting/unmounting is
 * the only "animation" — matches this app's existing no-animation-library
 * convention rather than pulling one in for a single element.
 */
export default function FloatingBar({
  visible,
  children,
}: {
  visible: boolean;
  children: ReactNode;
}) {
  if (!visible) return null;
  return (
    <div className="sticky bottom-3 z-20 flex justify-center pointer-events-none px-3">
      <div className="pointer-events-auto rounded-lg border border-gray-800 bg-gray-900 shadow-xl px-4 py-2.5 max-w-full overflow-x-auto">
        {children}
      </div>
    </div>
  );
}
