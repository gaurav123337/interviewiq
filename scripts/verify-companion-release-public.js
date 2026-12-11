/* Public projection only. The producer's proof, Actions token and verifier never enter the client. */
export const REPOSITORY = 'gaurav123337/interviewiq';
export const INSTALLER = 'InterviewIQ-Companion-Windows-x64.exe';
const base = `https://github.com/${REPOSITORY}/releases/download/`;
export function installerTag(url) {
  if (typeof url !== 'string' || !url.startsWith(base) || url.length > 200) return null;
  const tag = url.slice(base.length).split('/')[0];
  return /^apply-companion-v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(tag)
    && url === `${base}${tag}/${INSTALLER}` ? tag : null;
}
export const validPublisher = value => typeof value === 'string' && value.length > 0 && value.length <= 1024
  && value.trim() === value && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
export function parsePublicRelease(text) {
  if (typeof text !== 'string' || text.length > 4096) return null;
  try {
    const data = JSON.parse(text), tag = installerTag(data?.url);
    return tag && tag === data.tag && validPublisher(data.publisher) && typeof data.sha256 === 'string' && /^[a-f0-9]{64}$/.test(data.sha256)
      ? { tag, url: data.url, sha256: data.sha256, publisher: data.publisher } : null;
  } catch { return null; }
}
