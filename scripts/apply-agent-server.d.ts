export function startApplyAgentServer(options: { dataRoot: string; ports?: number[]; origins?: string[] }): Promise<{ port: number; close: () => Promise<void> }>;
