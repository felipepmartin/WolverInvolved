/*
 * Copyright 2009-2026 C3 AI (www.c3.ai). All Rights Reserved.
 * Confidential and Proprietary C3 Materials.
 * This material, including without limitation any software, is the confidential trade secret and proprietary
 * information of C3 and its licensors. Reproduction, use and/or distribution of this material in any form is
 * strictly prohibited except as set forth in a written license agreement with C3 and/or its authorized distributors.
 * This material may be covered by one or more patents or pending patent applications.
 */

import React, { useState } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import SideNav from './components/SideNav/SideNav';
import TopNav from './components/TopNav/TopNav';
import ErrorReporterProvider from './components/ErrorBoundary/ErrorBoundary';
import PortalSwitcher, { portalForPath } from './components/PortalSwitcher';
import MaizyLauncher from './components/maizy/MaizyLauncher';
import { RecruiterProvider } from './contexts/RecruiterContext';
import { StudentProvider } from './contexts/StudentContext';
import ClubSearchPage from './pages/ClubSearch/ClubSearchPage';
import TrackerPage from './pages/Tracker/TrackerPage';
import CalendarPage from './pages/Calendar/CalendarPage';
import ProfilePage from './pages/Profile/ProfilePage';
import CandidatesPage from './pages/Recruiter/CandidatesPage';
import ClubProfilePage from './pages/Recruiter/ClubProfilePage';
import RecruiterCalendarPage from './pages/Recruiter/RecruiterCalendarPage';
import OutreachPage from './pages/Recruiter/OutreachPage';

/** WolverInvolved brand mark: a maize "W" on Michigan blue. */
const WolverLogo = (
  <svg viewBox="0 0 24 24" aria-hidden="true" role="img">
    <rect width="24" height="24" rx="4" fill="var(--wv-blue)" />
    <path
      d="M4.5 6.5h3l1.6 7 1.9-7h2l1.9 7 1.6-7h3l-3.2 11h-2.6L12 11.2l-1.7 6.3H7.7z"
      fill="var(--wv-maize)"
      stroke="none"
    />
  </svg>
);

/**
 * Application shell.
 *
 * The chrome — {@link TopNav} across the top and {@link SideNav} down the left —
 * is rendered here, OUTSIDE `<Routes>`, so it is present on **every** page. The
 * router only ever swaps the `<main>` content.
 */
export default function App() {
  const location = useLocation();
  const recruiter = portalForPath(location.pathname) === 'recruiter';
  // While Maizy's panel is open, the page narrows beside it so the changes her links point to stay visible.
  const [maizyOpen, setMaizyOpen] = useState(false);
  const maizyDocked = maizyOpen;
  return (
    <ErrorReporterProvider>
      <StudentProvider>
        <RecruiterProvider>
          <div className="h-screen flex flex-col max-w-full overflow-hidden">
            <div className="border-b-2 border-[var(--wv-maize)]">
              <TopNav
                title={recruiter ? 'WolverInvolved for Clubs' : 'WolverInvolved'}
                logo={WolverLogo}
                actions={<PortalSwitcher />}
              />
            </div>
            <div className={`flex flex-1 min-h-0 transition-[padding] ${maizyDocked ? 'sm:pr-[420px]' : ''}`}>
              <SideNav />
              <div className="flex-1 flex flex-col min-w-0">
                <main className="flex-1 overflow-auto bg-[var(--c3-style-basic-bg-page)]">
                  <Routes>
                    <Route path="/" element={<Navigate to="/clubs" replace />} />
                    <Route path="/clubs" element={<ClubSearchPage />} />
                    <Route path="/tracker" element={<TrackerPage />} />
                    <Route path="/calendar" element={<CalendarPage />} />
                    <Route path="/profile" element={<ProfilePage />} />
                    <Route path="/recruiter" element={<Navigate to="/recruiter/candidates" replace />} />
                    <Route path="/recruiter/candidates" element={<CandidatesPage />} />
                    <Route path="/recruiter/profile" element={<ClubProfilePage />} />
                    <Route path="/recruiter/calendar" element={<RecruiterCalendarPage />} />
                    <Route path="/recruiter/outreach" element={<OutreachPage />} />
                    <Route
                      path="*"
                      element={
                        <div className="flex h-full items-center justify-center p-8 text-center text-[var(--c3-style-basic-fg-neutral)]">
                          <p>Page not found.</p>
                        </div>
                      }
                    />
                  </Routes>
                </main>
              </div>
            </div>
          </div>
          <MaizyLauncher mode={recruiter ? 'recruiter' : 'student'} open={maizyOpen} onOpenChange={setMaizyOpen} />
        </RecruiterProvider>
      </StudentProvider>
    </ErrorReporterProvider>
  );
}
