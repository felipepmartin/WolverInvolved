/*
 * The demo "signed-in" club for the recruiter portal. Recruiters pick one club at a time; the choice persists in
 * localStorage so the demo survives a refresh.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';

import { useErrorBoundary } from '@/components/ErrorBoundary/ErrorBoundary';
import { Club } from '@/Interfaces';
import { fetchClubs } from '@/lib/api';
import { RecruiterChanges, RecruiterContext, RecruiterContextValue } from './recruiter-context';

const STORAGE_KEY = 'wolverinvolved.recruiterClubId';

const readStoredId = (): string | null => {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
};

/** Club shown first when nothing is stored: the demo data gives it the richest candidate pipeline. */
const DEFAULT_CLUB_ID = 'club_hack-blue';

export function RecruiterProvider({ children }: { children: React.ReactNode }) {
  const { reportError } = useErrorBoundary();
  const [clubs, setClubs] = useState<Club[]>([]);
  const [clubId, setClubIdState] = useState<string | null>(readStoredId);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const setClubId = useCallback((id: string) => {
    setClubIdState(id);
    try {
      window.localStorage.setItem(STORAGE_KEY, id);
    } catch {
      // Storage can be unavailable (private mode); the choice still applies for this session.
    }
  }, []);

  const refreshClubs = useCallback(async () => {
    try {
      setClubs(await fetchClubs());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      reportError(err);
      throw err;
    }
  }, [reportError]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetchClubs()
      .then((rows) => {
        if (!cancelled) {
          setClubs(rows);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          reportError(err);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reportError]);

  const club = useMemo<Club | null>(
    () => clubs.find((c) => c.id === clubId) ?? clubs.find((c) => c.id === DEFAULT_CLUB_ID) ?? clubs[0] ?? null,
    [clubs, clubId],
  );

  const [eventsRevision, setEventsRevision] = useState(0);
  const [candidatesRevision, setCandidatesRevision] = useState(0);

  const applyChanges = useCallback(
    async (changes: RecruiterChanges) => {
      if (changes.events) setEventsRevision((n) => n + 1);
      if (changes.candidates) setCandidatesRevision((n) => n + 1);
      if (changes.club) await refreshClubs();
    },
    [refreshClubs],
  );

  const value = useMemo<RecruiterContextValue>(
    () => ({
      clubs,
      club,
      setClubId,
      refreshClubs,
      loading,
      error,
      eventsRevision,
      candidatesRevision,
      applyChanges,
    }),
    [clubs, club, setClubId, refreshClubs, loading, error, eventsRevision, candidatesRevision, applyChanges],
  );

  return <RecruiterContext.Provider value={value}>{children}</RecruiterContext.Provider>;
}
