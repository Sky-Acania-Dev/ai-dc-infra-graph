import type { SyntheticEvent } from "react";
import type { SelectionGesture, SelectionMode } from "../App";

type Activation = Pick<SyntheticEvent, "target" | "preventDefault" | "stopPropagation"> & Partial<SelectionGesture>;

/** Add/remove gestures on a cabinet map stay within the cabinet selection family. */
export function preserveRackSelection(event: Activation, mode: SelectionMode) {
  if (mode === "single" && !event.shiftKey && !event.ctrlKey && !event.metaKey) return;
  const target = event.target as Element;
  if (target.closest?.('[data-selection-kind="cabinet"]')) return;
  event.preventDefault();
  event.stopPropagation();
}
