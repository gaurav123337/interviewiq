import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import ApplyAgentPanel from "../components/jobs/ApplyAgentPanel";

const viewSetup = vi.hoisted(() => vi.fn(async () => ({ label: "Synthetic Windows PC", approved: false, paired: false, repair: false })));
vi.mock("../services/applyAgent", () => ({ listAgentBindings: async () => [], viewCompanionSetup: viewSetup }));
vi.mock("../services/cloud", () => ({ getCloudState: () => ({ user: { id: "fixture-user" } }) }));
const tag = "apply-companion-v4.3.2";
const url = `https://github.com/gaurav123337/interviewiq/releases/download/${tag}/InterviewIQ-Companion-Windows-x64.exe`;
// This represents the verified build handoff, not a real installer or signing identity.
const release = { tag, url, publisher: "CN=Synthetic Fixture Only", sha256: "ab".repeat(32) };
const download = () => screen.queryByRole("link", { name: /Set up on Windows/i });
const manual = () => screen.queryByRole("button", { name: "Create pairing code" });
function platform(ua: string) { vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua); }
async function panel(canPair = true) {
  render(<ApplyAgentPanel canPair={canPair} />);
  await screen.findByText("No paired agents yet.");
}
beforeEach(() => { platform("Mozilla/5.0 (Windows NT 10.0; Win64; x64)"); });
afterEach(() => { cleanup(); window.history.replaceState(null, "", "#/"); vi.restoreAllMocks(); vi.unstubAllEnvs(); viewSetup.mockClear(); });

it.each([["Windows NT 10.0", true, true], ["Linux x86_64", true, false], ["Windows NT 10.0", false, false]] as const)(
  "only opens an existing Windows setup on the right platform and grant (%s, %s)", async (ua, canPair, allowed) => {
    window.history.replaceState(null, "", "#/jobs?companionSetup=3e3718ea-c2c9-4717-801a-70bc0aefdb64");
    platform(ua); await panel(canPair);
    if (allowed) { expect(await screen.findByText(/Synthetic Windows PC/)).toBeTruthy(); expect(viewSetup).toHaveBeenCalledOnce(); }
    else { expect(screen.queryByLabelText("Connect this computer")).toBeNull(); expect(viewSetup).not.toHaveBeenCalled(); }
    expect(download()).toBeNull();
  });

it("explains the manual fallback; a configured URL and ready flag alone never offer a download", async () => {
  vi.stubEnv("VITE_APPLY_WINDOWS_INSTALLER_URL", url); vi.stubEnv("VITE_APPLY_WINDOWS_INSTALLER_READY", "true");
  await panel(); expect(download()).toBeNull(); expect(manual()).not.toBeNull();
  expect(screen.getByText(/no verified Windows installer/i)).toBeTruthy();
  expect(screen.getByText(/InterviewIQ Companion \(Repair\)/)).toBeTruthy();
});
it("keeps manual pairing available for another computer or an unavailable native enrollment backend", async () => {
  vi.stubEnv("__APP_WINDOWS_COMPANION_RELEASE", JSON.stringify(release));
  viewSetup.mockRejectedValueOnce(new Error("Native enrollment unavailable"));
  window.history.replaceState(null, "", "#/jobs?companionSetup=3e3718ea-c2c9-4717-801a-70bc0a2a98cc");
  await panel(); expect((await screen.findByRole("alert")).textContent).toMatch(/manual pairing/i);
  expect(download()?.getAttribute("href")).toBe(url); expect(manual()).not.toBeNull();
  expect(screen.queryByRole("button", { name: "Connect and start companion" })).toBeNull();
});
it("offers the verified version and publisher on Windows with status and lifecycle instructions", async () => {
  vi.stubEnv("__APP_WINDOWS_COMPANION_RELEASE", JSON.stringify(release));
  await panel(); expect(download()?.getAttribute("href")).toBe(url);
  expect(screen.getByText(/4\.3\.2/)).toBeTruthy(); expect(screen.getByText(/CN=Synthetic Fixture Only/)).toBeTruthy();
  expect(screen.getByText(/Stop companion/)).toBeTruthy(); expect(screen.getByText(/to update/i)).toBeTruthy();
  expect(screen.getByText(/InterviewIQ Companion \(Repair\)/)).toBeTruthy();
});
it.each([JSON.stringify(url), "not json", JSON.stringify({ url, ready: true }), JSON.stringify({ ...release, sha256: "wrong" }),
  JSON.stringify({ ...release, publisher: "" }), JSON.stringify({ ...release, tag: "apply-companion-v4.3.3" }),
  JSON.stringify({ ...release, url: url.replace(tag, "latest") }), JSON.stringify({ ...release, url: url.replace("gaurav123337", "fork") })])(
  "never turns invalid installer metadata into a link", async value => {
    vi.stubEnv("__APP_WINDOWS_COMPANION_RELEASE", value); await panel(); expect(download()).toBeNull(); expect(manual()).not.toBeNull();
  });
it.each([["Linux x86_64", true], ["iPhone", true], ["Windows NT 10.0", false]] as const)("does not offer an installer for %s with pairing %s", async (ua, canPair) => {
  platform(ua); vi.stubEnv("__APP_WINDOWS_COMPANION_RELEASE", JSON.stringify(release)); await panel(canPair);
  expect(download()).toBeNull(); expect(screen.queryByText(/CN=Synthetic Fixture Only/)).toBeNull();
  if (canPair) expect(manual()).not.toBeNull();
});
