/*
 * Top-bar actions: switch between the student app and the club recruiter portal, plus the matching demo identity
 * switcher (student or club). The portal is derived from the route: every recruiter page lives under /recruiter.
 */

import { useLocation, useNavigate } from 'react-router-dom';

import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import ClubSwitcher from '@/components/ClubSwitcher';
import NotificationsBell from '@/components/NotificationsBell';
import StudentSwitcher from '@/components/StudentSwitcher';

export type Portal = 'student' | 'recruiter';

export const portalForPath = (pathname: string): Portal =>
  pathname.startsWith('/recruiter') ? 'recruiter' : 'student';

const HOME: Record<Portal, string> = {
  student: '/clubs',
  recruiter: '/recruiter/candidates',
};

export default function PortalSwitcher() {
  const location = useLocation();
  const navigate = useNavigate();
  const portal = portalForPath(location.pathname);

  return (
    <div className="flex items-center gap-3">
      <Tabs variant="boxed" size="sm" value={portal} onValueChange={(v) => navigate(HOME[v as Portal])}>
        <TabsList aria-label="Portal">
          <TabsTrigger value="student">Student</TabsTrigger>
          <TabsTrigger value="recruiter">Club recruiter</TabsTrigger>
        </TabsList>
      </Tabs>
      {portal === 'recruiter' ? (
        <ClubSwitcher />
      ) : (
        <>
          <NotificationsBell />
          <StudentSwitcher />
        </>
      )}
    </div>
  );
}
