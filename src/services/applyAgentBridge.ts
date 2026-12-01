const PORTS = [43110, 43111, 43112, 43113, 43114, 43115];
const PROTOCOL_VERSION = 1;
export type LocalAgentState = "available" | "incompatible" | "unreachable";
let lastPort: number | undefined;

export async function checkLocalApplyAgent(): Promise<LocalAgentState> {
  const ports = lastPort ? [lastPort, ...PORTS.filter(port => port !== lastPort)] : PORTS;
  let incompatible = false;
  // Don't send cloud auth, browser credentials, or profile data to loopback.
  for (const port of ports) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, {
        credentials: "omit", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(750),
      });
      if (!response.ok || !response.headers.get("Content-Type")?.startsWith("application/json")) continue;
      const health = await response.json();
      if (health?.service !== "interviewiq-apply-agent") continue;
      if (health.protocolVersion !== PROTOCOL_VERSION) { incompatible = true; continue; }
      lastPort = port;
      return "available";
    } catch { /* An occupied port, network permission denial, or absent agent is not a pairing result. */ }
  }
  lastPort = undefined;
  return incompatible ? "incompatible" : "unreachable";
}
