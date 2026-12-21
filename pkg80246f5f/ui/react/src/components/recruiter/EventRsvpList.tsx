/*
 * The RSVP list for one of the club's events: who is coming, how well they match, their stage in the pipeline, and
 * check-in (attended / no-show) once the event has started. Downloads as CSV.
 */

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BadgeCheck, Check, Download, Sparkles, Undo2, X } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useErrorBoundary } from '@/components/ErrorBoundary/ErrorBoundary';
import { AttendanceBadge, SectionTitle } from '@/components/clubs/ClubBits';
import { AttendanceStatus, Club, ClubEvent, EventRsvp } from '@/Interfaces';
import { checkInStudent, fetchEventRsvps } from '@/lib/api';
import { downloadTextFile } from '@/lib/format';
import { currentStep, stageAppearance } from '@/lib/pipeline';

/** Check-in opens an hour before the event starts. */
const CHECK_IN_LEAD_MS = 60 * 60_000;

const csvCell = (v: string | number | undefined | null): string => {
  const s = v === undefined || v === null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

interface EventRsvpListProps {
  club: Club;
  event: ClubEvent;
  /** Called after a check-in so the calendar can refresh counts. */
  onChanged?: () => void;
}

export default function EventRsvpList({ club, event, onChanged }: EventRsvpListProps) {
  const { reportError } = useErrorBoundary();
  const navigate = useNavigate();
  const [rows, setRows] = useState<EventRsvp[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchEventRsvps(club.id, event.id)
      .then((r) => {
        if (!cancelled) setRows(r);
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
  }, [club.id, event.id, reportError]);

  const canCheckIn = !event.cancelled && Date.now() >= new Date(event.startTime).getTime() - CHECK_IN_LEAD_MS;

  const mark = async (row: EventRsvp, status: AttendanceStatus) => {
    setBusy(row.student.id);
    try {
      const att = await checkInStudent(club.id, event.id, row.student.id, status);
      setRows((rs) =>
        rs.map((r) =>
          r.student.id === row.student.id
            ? { ...r, status: att.status, confirmedByClub: Boolean(att.confirmedByClub) }
            : r,
        ),
      );
      onChanged?.();
    } catch (err) {
      reportError(err);
    } finally {
      setBusy(null);
    }
  };

  const exportCsv = () => {
    const header = ['Name', 'Email', 'Year', 'Major', 'Attendance', 'Confirmed by club', 'Match %', 'Pipeline stage'];
    const lines = rows.map((r) =>
      [
        r.student.name,
        r.student.email,
        r.student.classYear,
        r.student.major,
        r.status,
        r.confirmedByClub ? 'Yes' : 'No',
        r.matchPercent,
        currentStep(r.candidate, club.interviewRounds).label,
      ]
        .map(csvCell)
        .join(','),
    );
    const safe = event.name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
    downloadTextFile(`${safe || 'event'}-rsvps.csv`, [header.join(','), ...lines].join('\n'), 'text/csv;charset=utf-8');
  };

  const attended = rows.filter((r) => r.status === 'Attended').length;

  return (
    <section className="flex flex-col gap-2">
      <SectionTitle
        action={
          <Button
            size="sm"
            variant="ghost"
            appearance="secondary"
            leadingIcon={<Download />}
            disabled={rows.length === 0}
            onClick={exportCsv}
          >
            CSV
          </Button>
        }
      >
        RSVPs ({rows.length}
        {event.capacity ? ` / ${event.capacity}` : ''})
      </SectionTitle>
      {canCheckIn && rows.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Check-in is open: {attended} of {rows.length} marked attended. Your check-in overrides what students report.
        </p>
      )}
      {loading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner size="sm" /> Loading RSVPs…
        </div>
      ) : error ? (
        <p className="text-sm text-[var(--c3-style-basic-fg-danger)]">Could not load RSVPs: {error}</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No RSVPs yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border rounded-[var(--c3-style-border-radius-6)] border border-border bg-card">
          {rows.map((r) => {
            const step = currentStep(r.candidate, club.interviewRounds);
            return (
              <li key={r.student.id} className="flex flex-col gap-2 px-3 py-2">
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    className="min-w-0 text-left"
                    onClick={() => navigate(`/recruiter/candidates?student=${encodeURIComponent(r.student.id)}`)}
                    title="Open in Candidates"
                  >
                    <div className="truncate text-sm font-medium text-[var(--wv-blue-mid)] hover:underline">
                      {r.student.name}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">
                      {[r.student.classYear, r.student.major].filter(Boolean).join(' · ')}
                    </div>
                  </button>
                  <div className="flex shrink-0 items-center gap-1">
                    <span className="inline-flex items-center gap-0.5 rounded-[var(--c3-style-border-radius-4)] bg-[var(--wv-maize-soft)] px-1.5 py-0.5 text-c3-bold-label-l3 text-[var(--wv-maize-ink)]">
                      <Sparkles className="size-3" aria-hidden />
                      {r.matchPercent}%
                    </span>
                    <Badge
                      size="sm"
                      variant={step.stage === 'New' ? 'outline' : 'soft'}
                      appearance={stageAppearance(step.stage)}
                    >
                      {step.label}
                    </Badge>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <AttendanceBadge status={r.status} />
                  {r.confirmedByClub && (
                    <span className="inline-flex items-center gap-0.5 text-xs text-muted-foreground">
                      <BadgeCheck className="size-3.5" aria-hidden /> checked in by you
                    </span>
                  )}
                  {canCheckIn && (
                    <span className="ml-auto flex items-center gap-1">
                      {r.confirmedByClub ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          appearance="secondary"
                          leadingIcon={<Undo2 />}
                          loading={busy === r.student.id}
                          onClick={() => void mark(r, 'Going')}
                        >
                          Undo
                        </Button>
                      ) : (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            appearance="success"
                            leadingIcon={<Check />}
                            loading={busy === r.student.id}
                            onClick={() => void mark(r, 'Attended')}
                          >
                            {r.status === 'Attended' ? 'Confirm' : 'Attended'}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            appearance="danger"
                            leadingIcon={<X />}
                            disabled={busy === r.student.id}
                            onClick={() => void mark(r, 'Not Attended')}
                          >
                            No-show
                          </Button>
                        </>
                      )}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
