/* Collapsible settings card — one header row (title + status chips + toggle)
   with the section body underneath. Collapsed state is device-local and
   defaults to expanded. */
import type { ReactNode } from "react";
import { cardCls, CollapseButton, CollapsibleBody, panelBodyId, useCollapsed } from "../ui";

export function SettingsSection({ id, title, label: labelProp, chips, children }: {
  id: string;
  title: string;
  /** Accessible name for the toggle; defaults to the title without a leading emoji. */
  label?: string;
  chips?: ReactNode;
  children: ReactNode;
}) {
  const [open, toggle] = useCollapsed(`settings.${id}`);
  const label = labelProp ?? (title.replace(/^[^\p{L}\p{N}]+/u, "").trim() || title);
  return (
    <section className={`${cardCls} p-6`}>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[16px] font-extrabold">{title}</h2>
          {chips}
        </div>
        <CollapseButton open={open} onToggle={toggle} label={label} controls={panelBodyId(`settings.${id}`)} />
      </div>
      <CollapsibleBody id={panelBodyId(`settings.${id}`)} open={open}>{children}</CollapsibleBody>
    </section>
  );
}
