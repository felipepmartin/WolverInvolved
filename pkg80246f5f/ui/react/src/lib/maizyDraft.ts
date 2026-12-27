/*
 * Hands a message Maizy drafted in the recruiter chat to the Outreach page. The draft is kept in sessionStorage under
 * a one-time key passed in the URL (`/recruiter/outreach?maizyDraft=<key>`), so long drafts never go in the URL.
 */

import { MaizyOutreachDraft } from '@/Interfaces';

const PREFIX = 'wolverinvolved.maizyDraft.';

interface StoredDraft {
  clubId: string;
  draft: MaizyOutreachDraft;
}

/** Stores the draft and returns the Outreach page path that opens it. */
export function outreachPathForDraft(clubId: string, draft: MaizyOutreachDraft): string {
  const key = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  try {
    window.sessionStorage.setItem(PREFIX + key, JSON.stringify({ clubId, draft } satisfies StoredDraft));
  } catch {
    // Storage unavailable (private mode): the Outreach page opens without the draft.
  }
  return `/recruiter/outreach?maizyDraft=${key}`;
}

/** The draft stored under `key` for this club, or null. */
export function readMaizyDraft(key: string, clubId: string): MaizyOutreachDraft | null {
  try {
    const raw = window.sessionStorage.getItem(PREFIX + key);
    if (!raw) return null;
    const stored = JSON.parse(raw) as StoredDraft;
    return stored.clubId === clubId ? stored.draft : null;
  } catch {
    return null;
  }
}
