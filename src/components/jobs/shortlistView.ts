/* Pure view rules for the verified shortlist: how items are grouped once a
   user moves a rejected posting to manual review for this session, and when a
   decision is stale because the confirmed profile or preferences changed. */

import type { VerifiedJobMatch, VerifiedJobShortlist } from "../../services/applyPipeline";

export interface ShortlistView {
  shortlisted: VerifiedJobMatch[];
  needsReview: VerifiedJobMatch[];
  rejected: VerifiedJobMatch[];
}

/** A rejected item moved to manual review is shown under Needs review, but it
 *  is still the same rejected decision: it never becomes shortlisted and
 *  never gains approval or submission controls. */
export function partitionShortlist(items: VerifiedJobMatch[], movedToReview: Record<string, boolean> = {}): ShortlistView {
  const shortlisted: VerifiedJobMatch[] = [];
  const needsReview: VerifiedJobMatch[] = [];
  const rejected: VerifiedJobMatch[] = [];
  for (const item of items) {
    if (item.state === "shortlist") shortlisted.push(item);
    else if (item.state === "needs_review" || (item.state === "rejected" && movedToReview[item.id] === true)) needsReview.push(item);
    else rejected.push(item);
  }
  return { shortlisted, needsReview, rejected };
}

export interface DecisionStaleness {
  stale: boolean;
  profile: boolean;
  settings: boolean;
}

/** True when the shortlist was scored against an older confirmed profile or
 *  preferences revision. Missing revisions never claim staleness. */
export function decisionStaleness(
  result: Pick<VerifiedJobShortlist, "state" | "profileRevision" | "settingsRevision">,
  confirmedProfileRevision: number | null | undefined,
  settingsRevision: number | null | undefined
): DecisionStaleness {
  if (result.state !== "ready") return { stale: false, profile: false, settings: false };
  const profile = result.profileRevision !== null && typeof confirmedProfileRevision === "number" && result.profileRevision !== confirmedProfileRevision;
  const settings = result.settingsRevision !== null && typeof settingsRevision === "number" && result.settingsRevision !== settingsRevision;
  return { stale: profile || settings, profile, settings };
}
