export const REPOSITORY: string;
export const INSTALLER: string;
export function installerTag(url: unknown): string | null;
export function validPublisher(value: unknown): value is string;
export interface CompanionInstallerRelease { tag: string; url: string; sha256: string; publisher: string }
export function parsePublicRelease(text: unknown): CompanionInstallerRelease | null;
