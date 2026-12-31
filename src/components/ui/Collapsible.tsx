/* Collapsible panel primitives — one consistent collapse/expand affordance
   for every content panel in the app (Jobs cards, pipeline sections, Settings,
   Account, Progress, Counselor, Resources, Team, History, Bank, SkillDetail,
   Results). The panel keeps its own heading and action buttons; only the body
   is hidden, so aria regions and form state survive a collapse.

   Collapsed state is device-local (iq.collapsedPanels, policy "local") and
   defaults to expanded: nothing changes for a first-time visitor or a test
   that queries panel content without touching the toggle. */
import { useCallback, useState, type ReactNode } from "react";
import { STORAGE_KEYS, storageGet, storageSet } from "../../services/storage";

type PanelState = Record<string, boolean>;

function readPanels(): PanelState {
  const value = storageGet<PanelState>(STORAGE_KEYS.collapsedPanels, {});
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

/** Returns [open, toggle, setOpen] for one panel id. `defaultOpen` false keeps
 *  a panel collapsed until the user opens it; the explicit choice is
 *  remembered. */
export function useCollapsed(id: string, defaultOpen = true): [boolean, () => void, (next: boolean) => void] {
  const [open, setOpenState] = useState<boolean>(() => {
    const value = readPanels()[id];
    return typeof value === "boolean" ? value : defaultOpen;
  });
  const setOpen = useCallback((next: boolean) => {
    setOpenState(next);
    const panels = readPanels();
    if (next === defaultOpen) delete panels[id];
    else panels[id] = next;
    storageSet(STORAGE_KEYS.collapsedPanels, panels);
  }, [id, defaultOpen]);
  const toggle = useCallback(() => setOpen(!open), [setOpen, open]);
  return [open, toggle, setOpen];
}

/** Stable DOM id for the region controlled by a CollapseButton. */
export function panelBodyId(id: string): string {
  return `panel-${id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

export function CollapseButton({ open, onToggle, label, controls }: {
  open: boolean;
  onToggle: () => void;
  /** Visible panel title used for the accessible name. */
  label: string;
  controls?: string;
}) {
  const action = open ? "Collapse" : "Expand";
  return (
    <button
      type="button"
      className="inline-flex flex-none items-center gap-1 rounded-lg border border-line/15 px-2.5 py-1 text-[11.5px] font-bold text-mut transition-all hover:bg-wht/10 hover:text-ink"
      aria-expanded={open}
      aria-controls={controls}
      aria-label={`${action} ${label}`}
      title={`${action} ${label}`}
      onClick={onToggle}
    >
      <span aria-hidden="true">{open ? "▾" : "▸"}</span>
      <span>{action}</span>
    </button>
  );
}

/** Hides a panel body without unmounting it (keeps drafts, focus targets and
 *  aria regions intact). Inline display:none wins over Tailwind display
 *  utilities such as `grid`/`flex` on the same element. */
export function CollapsibleBody({ id, open, children, className }: {
  id: string;
  open: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div id={id} hidden={!open} style={open ? undefined : { display: "none" }} className={className}>
      {children}
    </div>
  );
}

/** Card-level panel: a heading row (title + optional actions + toggle) with a
 *  collapsible body. Pages that already render their own card wrapper can use
 *  useCollapsed/CollapseButton/CollapsibleBody directly instead. */
export function CollapsibleCard({ id, title, label, className, headerClassName, bodyClassName, actions, children }: {
  id: string;
  title: ReactNode;
  /** Accessible name for the toggle (defaults to the plain-text title). */
  label?: string;
  className?: string;
  headerClassName?: string;
  bodyClassName?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const [open, toggle] = useCollapsed(id);
  const bodyId = panelBodyId(id);
  const accessible = label ?? (typeof title === "string" ? title.replace(/^[^\p{L}\p{N}]+/u, "").trim() || title : id);
  return (
    <section className={className}>
      <div className={headerClassName ?? "flex flex-wrap items-center justify-between gap-2"}>
        <div className="flex flex-wrap items-center gap-2">{title}</div>
        <div className="flex flex-wrap items-center gap-2">
          {actions}
          <CollapseButton open={open} onToggle={toggle} label={accessible} controls={bodyId} />
        </div>
      </div>
      <CollapsibleBody id={bodyId} open={open} className={bodyClassName}>{children}</CollapsibleBody>
    </section>
  );
}
