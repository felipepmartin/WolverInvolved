/*
 * The demo "signed-in" student plus their tracker and attendance data, shared by every page.
 * The selected student id persists in localStorage so the demo survives a refresh.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';

import { useErrorBoundary } from '@/components/ErrorBoundary/ErrorBoundary';
import { ClubApplication, EventAttendance, StudentProfile } from '@/Interfaces';
import { fetchApplications, fetchAttendance, fetchStudents } from '@/lib/api';
import { StudentContext, StudentContextValue } from './student-context';

const STORAGE_KEY = 'wolverinvolved.studentId';

const readStoredId = (): string | null => {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
};

export function StudentProvider({ children }: { children: React.ReactNode }) {
  const { reportError } = useErrorBoundary();
  const [students, setStudents] = useState<StudentProfile[]>([]);
  const [studentId, setStudentIdState] = useState<string | null>(readStoredId);
  const [applications, setApplications] = useState<ClubApplication[]>([]);
  const [attendance, setAttendance] = useState<EventAttendance[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const setStudentId = useCallback((id: string) => {
    setStudentIdState(id);
    try {
      window.localStorage.setItem(STORAGE_KEY, id);
    } catch {
      // Storage can be unavailable (private mode); the choice still applies for this session.
    }
  }, []);

  const refreshStudents = useCallback(async () => {
    try {
      setStudents(await fetchStudents());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      reportError(err);
    }
  }, [reportError]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetchStudents()
      .then((rows) => {
        if (!cancelled) {
          setStudents(rows);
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

  const student = useMemo<StudentProfile | null>(
    () => students.find((s) => s.id === studentId) ?? students[0] ?? null,
    [students, studentId],
  );
  const activeId = student?.id ?? null;

  const refreshApplications = useCallback(async () => {
    if (!activeId) return;
    try {
      setApplications(await fetchApplications(activeId));
    } catch (err) {
      reportError(err);
      throw err;
    }
  }, [activeId, reportError]);

  const refreshAttendance = useCallback(async () => {
    if (!activeId) return;
    try {
      setAttendance(await fetchAttendance(activeId));
    } catch (err) {
      reportError(err);
      throw err;
    }
  }, [activeId, reportError]);

  useEffect(() => {
    let cancelled = false;
    if (!activeId) {
      setApplications([]);
      setAttendance([]);
      return undefined;
    }
    Promise.all([fetchApplications(activeId), fetchAttendance(activeId)])
      .then(([apps, att]) => {
        if (!cancelled) {
          setApplications(apps);
          setAttendance(att);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          reportError(err);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeId, reportError]);

  const applicationByClub = useMemo(() => new Map(applications.map((a) => [a.club.id, a])), [applications]);
  const attendanceByEvent = useMemo(() => new Map(attendance.map((a) => [a.recruitmentEvent.id, a])), [attendance]);

  const value = useMemo<StudentContextValue>(
    () => ({
      students,
      student,
      setStudentId,
      refreshStudents,
      applications,
      applicationByClub,
      refreshApplications,
      attendanceByEvent,
      refreshAttendance,
      loading,
      error,
    }),
    [
      students,
      student,
      setStudentId,
      refreshStudents,
      applications,
      applicationByClub,
      refreshApplications,
      attendanceByEvent,
      refreshAttendance,
      loading,
      error,
    ],
  );

  return <StudentContext.Provider value={value}>{children}</StudentContext.Provider>;
}
