/*
 * The student context object and its hook. Kept separate from StudentProvider (StudentContext.tsx) so hot reloads of
 * the provider never recreate the context and leave consumers outside it.
 */

import { createContext, useContext } from 'react';

import { ClubApplication, EventAttendance, StudentProfile } from '@/Interfaces';

export interface StudentContextValue {
  students: StudentProfile[];
  student: StudentProfile | null;
  setStudentId: (id: string) => void;
  refreshStudents: () => Promise<void>;
  applications: ClubApplication[];
  applicationByClub: Map<string, ClubApplication>;
  refreshApplications: () => Promise<void>;
  attendanceByEvent: Map<string, EventAttendance>;
  refreshAttendance: () => Promise<void>;
  loading: boolean;
  error: string | null;
}

export const StudentContext = createContext<StudentContextValue | null>(null);

export function useStudent(): StudentContextValue {
  const ctx = useContext(StudentContext);
  if (!ctx) throw new Error('useStudent must be used within a StudentProvider');
  return ctx;
}
