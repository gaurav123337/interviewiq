/// <reference types="node" />
export function main(argv?: string[], env?: NodeJS.ProcessEnv, onState?: (event: { status: string; engineVersion: string; bindingId: string; at: string }) => void): Promise<{ cycles: number; status: string }>;
