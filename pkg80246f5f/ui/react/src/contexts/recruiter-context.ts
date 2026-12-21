/*
 * The recruiter-portal context object and its hook. Kept separate from RecruiterProvider (RecruiterContext.tsx) so
 * hot reloads of the provider never recreate the context: a recreated context leaves consumers reading a context that
 * no provider supplies ("useRecruiter must be used within a RecruiterProvider").
 */

import { createContext, useContext } from 'react';

import { Club } from '@/Interfaces';

/** What Maizy changed for the club, so the pages showing it reload. */
export interface RecruiterChanges {
  club?: boolean;
  events?: boolean;
  candidates?: boolean;
}

export interface RecruiterContextValue {
  clubs: Club[];
  club: Club | null;
  setClubId: (id: string) => void;
  refreshClubs: () => Promise<void>;
  loading: boolean;
  error: string | null;
  /** Bumped whenever Maizy changes the club's events; pages showing events reload when it changes. */
  eventsRevision: number;
  /** Bumped whenever Maizy changes a candidate's stage, notes, or pushed status. */
  candidatesRevision: number;
  /** Reloads the club (profile changes) and bumps the revisions for what changed. */
  applyChanges: (changes: RecruiterChanges) => Promise<void>;
}

export const RecruiterContext = createContext<RecruiterContextValue | null>(null);

export function useRecruiter(): RecruiterContextValue {
  const ctx = useContext(RecruiterContext);
  if (!ctx) throw new Error('useRecruiter must be used within a RecruiterProvider');
  return ctx;
}
