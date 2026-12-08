/*
 * Application Tracker: the student's saved clubs with their status on the list and the full club detail
 * (plus status pipeline, notes, and attendance tracking) on the right.
 */

import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ClipboardList } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { InputSearch } from '@/components/ui/input-search';
import ClubDetails from '@/components/clubs/ClubDetails';
import ClubListItem from '@/components/clubs/ClubListItem';
import MasterDetail, { EmptyPanel } from '@/components/clubs/MasterDetail';
import { useStudent } from '@/contexts/student-context';
import { APPLICATION_STATUSES, ApplicationStatus } from '@/Interfaces';
import { studentMatchTerms } from '@/lib/format';
import { cn } from '@/lib/utils';

type StatusFilter = 'all' | ApplicationStatus;

const STATUS_ORDER = new Map(APPLICATION_STATUSES.map((s, i) => [s, i]));

export default function TrackerPage() {
  const navigate = useNavigate();
  const { student, applications } = useStudent();
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // `?club=<id>` (e.g. a link from Maizy) opens that club with the filters cleared.
  const [searchParams] = useSearchParams();
  const linkedClubId = searchParams.get('club');
  const linkKey = searchParams.toString();
  useEffect(() => {
    if (!linkedClubId) return;
    setFilter('all');
    setQuery('');
    setSelectedId(linkedClubId);
    // linkKey changes on every link click, so the same club can be opened twice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkKey]);

  const counts = useMemo(() => {
    const m = new Map<ApplicationStatus, number>();
    applications.forEach((a) => m.set(a.status, (m.get(a.status) ?? 0) + 1));
    return m;
  }, [applications]);

  const visible = useMemo(() => {
    const q = query.toLowerCase();
    return applications
      .filter((a) => (filter === 'all' || a.status === filter) && (!q || a.club.name.toLowerCase().includes(q)))
      .slice()
      .sort((a, b) => {
        // Active pipelines first, then soonest deadline.
        const sa = STATUS_ORDER.get(a.status) ?? 0;
        const sb = STATUS_ORDER.get(b.status) ?? 0;
        const da = a.club.applicationDeadline ? new Date(a.club.applicationDeadline).getTime() : Infinity;
        const db = b.club.applicationDeadline ? new Date(b.club.applicationDeadline).getTime() : Infinity;
        return da - db || sa - sb;
      });
  }, [applications, filter, query]);

  useEffect(() => {
    if (visible.length > 0 && !visible.some((a) => a.club.id === selectedId)) setSelectedId(visible[0].club.id);
  }, [visible, selectedId]);

  const selected = applications.find((a) => a.club.id === selectedId);

  const list = (
    <div className="flex flex-col gap-3">
      <div>
        <h1 className="text-xl font-semibold text-[var(--wv-blue)]">Application tracker</h1>
        <p className="text-xs text-muted-foreground">
          {student ? `${student.name.split(' ')[0]}'s` : 'Your'} {applications.length} saved clubs, sorted by deadline
        </p>
      </div>
      <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="Filter by status">
        {(['all', ...APPLICATION_STATUSES] as StatusFilter[]).map((s) => {
          const active = filter === s;
          const n = s === 'all' ? applications.length : (counts.get(s) ?? 0);
          return (
            <button
              key={s}
              type="button"
              aria-pressed={active}
              onClick={() => setFilter(s)}
              className={cn(
                'flex flex-col items-start rounded-[var(--c3-style-border-radius-4)] border px-2 py-1.5 text-left transition-colors',
                active
                  ? 'border-[var(--wv-blue)] bg-[var(--wv-blue)] text-[var(--c3-style-basic-fg-inverse)]'
                  : 'border-border bg-card text-foreground hover:bg-muted',
              )}
            >
              <span className="text-lg font-semibold leading-tight">{n}</span>
              <span className={cn('text-[11px]', active ? 'opacity-90' : 'text-muted-foreground')}>
                {s === 'all' ? 'All' : s}
              </span>
            </button>
          );
        })}
      </div>
      <InputSearch
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onClear={() => setQuery('')}
        placeholder="Search saved clubs"
        aria-label="Search saved clubs"
      />
      {visible.length === 0 ? (
        <div className="py-6 text-center text-sm text-muted-foreground">
          {applications.length === 0 ? 'No saved clubs yet.' : 'No saved clubs match this filter.'}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {visible.map((a) => (
            <ClubListItem
              key={a.id}
              club={a.club}
              selected={a.club.id === selectedId}
              onSelect={() => setSelectedId(a.club.id)}
              applicationStatus={a.status}
              showApplicationStatus
              highlight={studentMatchTerms(student)}
            />
          ))}
        </div>
      )}
    </div>
  );

  return (
    <MasterDetail
      list={list}
      detail={
        selected ? (
          <ClubDetails key={selected.club.id} club={selected.club} mode="tracker" />
        ) : (
          <EmptyPanel
            icon={<ClipboardList />}
            title="Your tracker is empty"
            subtitle="Save clubs from Discover Clubs to track deadlines, your application status, and the events you attend."
            action={
              <Button variant="solid" appearance="accent" onClick={() => navigate('/clubs')}>
                Discover clubs
              </Button>
            }
          />
        )
      }
    />
  );
}
