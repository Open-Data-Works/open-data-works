import { useEffect, type RefObject } from "react";

/**
 * Fires `onOutside` on a pointerdown outside `ref`'s subtree, or on Escape.
 * `active` gates the listeners so a closed dropdown costs nothing — every
 * hand-rolled menu in this app previously had neither, which is why they only
 * closed on an explicit re-click of the trigger or a menu item.
 */
export function useClickOutside(
  ref: RefObject<HTMLElement | null>,
  onOutside: () => void,
  active = true,
): void {
  useEffect(() => {
    if (!active) return;

    function handlePointerDown(e: PointerEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) onOutside();
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onOutside();
    }

    // Capture phase: runs before a target element's own onClick handler, so
    // outside-close and an unrelated trigger's toggle-open don't race.
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [ref, onOutside, active]);
}
