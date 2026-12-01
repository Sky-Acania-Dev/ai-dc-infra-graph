import { createContext, useContext, useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { SectionCalloutHost } from "./sectionCalloutHost";

const CalloutDepth = createContext(0);

export function SectionCallout({ title, summary, onClose, children }: {
  title: string; summary?: string; onClose: () => void; children: ReactNode;
}) {
  const host = useContext(SectionCalloutHost);
  const depth = useContext(CalloutDepth);
  const heading = useId(), close = useRef<HTMLButtonElement>(null);
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    if (document.activeElement !== close.current) opener.current = document.activeElement;
    close.current?.focus({ preventScroll: true });
  }, []);
  function dismiss() {
    onClose();
    if (opener.current instanceof HTMLElement || opener.current instanceof SVGElement) {
      opener.current.focus({ preventScroll: true });
    }
  }
  const callout = <section className={`routing-page pair-grid-callout section-map-callout${host ? " pair-grid-callout-hosted" : ""}`}
    role="dialog" aria-labelledby={heading} style={{ zIndex: 30 + depth }} onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); dismiss(); } }}>
    <header>
      <div><h3 id={heading}>{title}</h3>{summary && <small>{summary}</small>}</div>
      <button type="button" ref={close} onClick={dismiss}>Close</button>
    </header>
    <div className="pair-grid-callout-body"><CalloutDepth.Provider value={depth + 1}>{children}</CalloutDepth.Provider></div>
  </section>;
  return host ? createPortal(callout, host) : callout;
}
