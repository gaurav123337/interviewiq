// @vitest-environment jsdom
/* Collapse/expand primitives — persisted, device-local panel state and the
   accessible toggle used by every panel. */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CollapseButton, CollapsibleBody, CollapsibleCard, panelBodyId, useCollapsed } from "../components/ui/Collapsible";
import { STORAGE_KEYS, storageGet } from "../services/storage";

function Panel({ id, defaultOpen = true }: { id: string; defaultOpen?: boolean }) {
  const [open, toggle] = useCollapsed(id, defaultOpen);
  const bodyId = panelBodyId(id);
  return (
    <section>
      <h3>Panel {id}</h3>
      <CollapseButton open={open} onToggle={toggle} label={`Panel ${id}`} controls={bodyId} />
      <CollapsibleBody id={bodyId} open={open}>
        <p>Body {id}</p>
      </CollapsibleBody>
    </section>
  );
}

afterEach(() => { cleanup(); localStorage.clear(); });

describe("useCollapsed", () => {
  it("defaults to expanded and toggles with aria-expanded", () => {
    render(<Panel id="resume" />);
    const toggle = screen.getByRole("button", { name: "Collapse Panel resume" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.getAttribute("aria-controls")).toBe("panel-resume");
    expect(screen.getByText("Body resume")).toBeTruthy();

    fireEvent.click(toggle);
    const expand = screen.getByRole("button", { name: "Expand Panel resume" });
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    const body = document.getElementById("panel-resume")!;
    expect(body.hidden).toBe(true);
    expect(body.style.display).toBe("none");

    fireEvent.click(expand);
    expect(screen.getByRole("button", { name: "Collapse Panel resume" }).getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById("panel-resume")!.hidden).toBe(false);
  });

  it("remembers the collapsed choice across remounts and stays device-local", () => {
    const first = render(<Panel id="tracker" />);
    fireEvent.click(screen.getByRole("button", { name: "Collapse Panel tracker" }));
    expect(storageGet<Record<string, boolean>>(STORAGE_KEYS.collapsedPanels, {})).toEqual({ tracker: false });
    first.unmount();

    render(<Panel id="tracker" />);
    expect(screen.getByRole("button", { name: "Expand Panel tracker" }).getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps panels independent and forgets an explicit default state", () => {
    render(<><Panel id="one" /><Panel id="two" /></>);
    fireEvent.click(screen.getByRole("button", { name: "Collapse Panel one" }));
    expect(screen.getByRole("button", { name: "Expand Panel one" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Collapse Panel two" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Expand Panel one" }));
    expect(storageGet<Record<string, boolean>>(STORAGE_KEYS.collapsedPanels, {})).toEqual({});
  });

  it("supports panels that start collapsed", () => {
    render(<Panel id="advanced" defaultOpen={false} />);
    expect(screen.getByRole("button", { name: "Expand Panel advanced" }).getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById("panel-advanced")!.hidden).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Expand Panel advanced" }));
    expect(document.getElementById("panel-advanced")!.hidden).toBe(false);
  });

  it("sanitizes ids for the controlled body", () => {
    expect(panelBodyId("jobs:resume card")).toBe("panel-jobs-resume-card");
  });
});

describe("CollapsibleCard", () => {
  it("derives the accessible label from the title and renders actions beside the toggle", () => {
    render(
      <CollapsibleCard id="card.demo" label="Progress" className="card" title={<h2>📈 Progress</h2>} actions={<span>Based on 3 sessions</span>}>
        <p>Card body</p>
      </CollapsibleCard>
    );
    const toggle = screen.getByRole("button", { name: "Collapse Progress" });
    expect(toggle.getAttribute("aria-controls")).toBe("panel-card-demo");
    expect(screen.getByText("Based on 3 sessions")).toBeTruthy();
    expect(screen.getByText("Card body")).toBeTruthy();

    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: "Expand Progress" }).getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById("panel-card-demo")!.hidden).toBe(true);
    // The header (title, actions, toggle) stays visible while the body is hidden.
    expect(screen.getByText("Based on 3 sessions")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Expand Progress" })).toBeTruthy();
  });
});
