/*
 * Recruiting calendar: application deadlines and club events in a month grid, with attendance confirmation
 * and export to Google Calendar (per-event links and a full .ics download).
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { CalendarClock, CalendarPlus, ChevronLeft, ChevronRight, Download, ExternalLink, MapPin } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useErrorBoundary } from '@/components/ErrorBoundary/ErrorBoundary';
import AttendanceControl from '@/components/clubs/AttendanceControl';
import { ApplicationBadge, AttendanceBadge, SectionTitle } from '@/components/clubs/ClubBits';
import { useStudent } from '@/contexts/student-context';
import { AttendanceStatus, CalendarItem } from '@/Interfaces';
import { fetchCalendarItems, setAttendance } from '@/lib/api';
import {
  buildIcs,
  dayKey,
  downloadTextFile,
  formatDate,
  formatShortDate,
  formatTime,
  formatTimeRange,
  formatWeekday,
  googleCalendarUrl,
  isPast,
} from '@/lib/format';
import { cn } from '@/lib/utils';

type Scope = 'mine' | 'all';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_MS = 86_400_000;
const MAX_PER_DAY = 3;

/** Local-noon date, so day math never trips over DST. */
const atNoon = (y: number, m: number, d: number) => new Date(y, m, d, 12);

/** True when the event reached its RSVP limit. */
const isFull = (item: CalendarItem): boolean => !!item.capacity && (item.rsvpCount ?? 0) >= item.capacity;

const itemTone = (item: CalendarItem): string => {
  if (item.cancelled) return 'border-border bg-muted text-muted-foreground line-through';
  if (item.itemKind === 'Deadline')
    return 'border-[var(--wv-maize)] bg-[var(--wv-maize-soft)] text-[var(--wv-maize-ink)]';
  if (item.attendanceStatus === 'Attended')
    return 'border-[var(--c3-style-basic-border-success)] bg-[var(--c3-style-basic-bg-success)] text-[var(--c3-style-basic-fg-success)]';
  if (item.attendanceStatus === 'Not Attended')
    return 'border-[var(--c3-style-basic-border-danger)] bg-[var(--c3-style-basic-bg-danger)] text-[var(--c3-style-basic-fg-danger)] line-through';
  if (item.attendanceStatus === 'Going')
    return 'border-[var(--wv-blue)] bg-[var(--wv-blue)] text-[var(--c3-style-basic-fg-inverse)]';
  return 'border-[var(--wv-blue-mid)] bg-[var(--wv-blue-soft)] text-[var(--wv-blue)]';
};

export default function CalendarPage() {
  const navigate = useNavigate();
  const { reportError } = useErrorBoundary();
  const { student, refreshAttendance } = useStudent();

  const today = new Date();
  const [month, setMonth] = useState(() => atNoon(today.getFullYear(), today.getMonth(), 1));
  const [scope, setScope] = useState<Scope>('mine');
  const [items, setItems] = useState<CalendarItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // The scope the current `items` were loaded for, so a linked event is only looked up in fresh results.
  const [loadedScope, setLoadedScope] = useState<Scope | null>(null);

  // `?event=<id>` (e.g. a link from Maizy) selects that event and jumps to its month. If it isn't on the student's
  // own calendar (the club isn't saved), switch to All clubs to find it.
  const [searchParams] = useSearchParams();
  const linkedEventId = searchParams.get('event');
  const linkKey = searchParams.toString();
  const [pendingEventId, setPendingEventId] = useState<string | null>(null);
  useEffect(() => {
    if (linkedEventId) setPendingEventId(linkedEventId);
    // linkKey changes on every link click, so the same event can be opened twice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkKey]);

  const load = useCallback(async () => {
    if (!student) return [];
    const now = Date.now();
    // Four months back (for attendance confirmation) through eight months ahead.
    return fetchCalendarItems(student.id, new Date(now - 120 * DAY_MS), new Date(now + 240 * DAY_MS), scope === 'all');
  }, [student, scope]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    load()
      .then((rows) => {
        if (!cancelled) {
          setItems(rows);
          setLoadedScope(scope);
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
    // `scope` is already part of `load`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, reportError]);

  useEffect(() => {
    if (!pendingEventId || loading || loadedScope !== scope) return;
    const item = items.find((i) => i.itemId === pendingEventId);
    if (item) {
      const d = new Date(item.startTime);
      setMonth(atNoon(d.getFullYear(), d.getMonth(), 1));
      setSelectedId(item.itemId);
      setPendingEventId(null);
    } else if (scope === 'mine') {
      setScope('all');
    } else {
      setPendingEventId(null);
    }
  }, [pendingEventId, items, loading, loadedScope, scope]);

  const changeAttendance = async (item: CalendarItem, status: AttendanceStatus | null) => {
    if (!student) return;
    await setAttendance(student.id, item.itemId, status);
    setItems((prev) =>
      prev.map((i) => (i.itemId === item.itemId ? { ...i, attendanceStatus: status ?? undefined } : i)),
    );
    await refreshAttendance();
  };

  const byDay = useMemo(() => {
    const m = new Map<string, CalendarItem[]>();
    items.forEach((i) => {
      const k = dayKey(i.startTime);
      m.set(k, [...(m.get(k) ?? []), i]);
    });
    return m;
  }, [items]);

  const weeks = useMemo(() => {
    const first = atNoon(month.getFullYear(), month.getMonth(), 1);
    const start = atNoon(first.getFullYear(), first.getMonth(), 1 - first.getDay());
    const last = atNoon(month.getFullYear(), month.getMonth() + 1, 0);
    const end = atNoon(last.getFullYear(), last.getMonth(), last.getDate() + (6 - last.getDay()));
    const rows: Date[][] = [];
    for (let d = start; d <= end; d = atNoon(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
      if (rows.length === 0 || rows[rows.length - 1].length === 7) rows.push([]);
      rows[rows.length - 1].push(d);
    }
    return rows;
  }, [month]);

  const needsConfirmation = useMemo(
    () =>
      items.filter(
        (i) => i.itemKind === 'Event' && i.attendanceStatus === 'Going' && isPast(i.startTime) && !i.cancelled,
      ),
    [items],
  );
  const upcoming = useMemo(() => items.filter((i) => !isPast(i.startTime)).slice(0, 8), [items]);
  const selected = items.find((i) => i.itemId === selectedId) ?? null;
  const todayKey = dayKey(today);

  const exportIcs = () => {
    const future = items.filter((i) => !isPast(i.startTime) && !i.cancelled);
    downloadTextFile('wolverinvolved-recruiting.ics', buildIcs(future), 'text/calendar;charset=utf-8');
  };

  const shiftMonth = (delta: number) => setMonth((m) => atNoon(m.getFullYear(), m.getMonth() + delta, 1));

  return (
    <div className="flex h-full min-h-0 flex-col xl:flex-row">
      <section className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-6">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h1 className="text-xl font-semibold text-[var(--wv-blue)]">Recruiting calendar</h1>
            <p className="text-xs text-muted-foreground">
              Application deadlines and events for {scope === 'mine' ? 'your saved clubs' : 'every club'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Tabs value={scope} onValueChange={(v) => setScope(v as Scope)} size="sm">
              <TabsList>
                <TabsTrigger value="mine">My clubs</TabsTrigger>
                <TabsTrigger value="all">All clubs</TabsTrigger>
              </TabsList>
            </Tabs>
            <Button
              size="sm"
              variant="solid"
              appearance="accent"
              leadingIcon={<Download />}
              onClick={exportIcs}
              disabled={items.length === 0}
            >
              Export to Google Calendar
            </Button>
          </div>
        </div>

        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1">
            <Button
              size="icon-sm"
              variant="ghost"
              appearance="secondary"
              aria-label="Previous month"
              onClick={() => shiftMonth(-1)}
            >
              <ChevronLeft />
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              appearance="secondary"
              aria-label="Next month"
              onClick={() => shiftMonth(1)}
            >
              <ChevronRight />
            </Button>
            <h2 className="ml-2 text-lg font-semibold text-foreground">
              {month.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
            </h2>
          </div>
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <span className="hidden items-center gap-1 sm:inline-flex">
              <span className="size-2.5 rounded-full bg-[var(--wv-maize)]" /> Deadline
            </span>
            <span className="hidden items-center gap-1 sm:inline-flex">
              <span className="size-2.5 rounded-full bg-[var(--wv-blue)]" /> Going
            </span>
            <span className="hidden items-center gap-1 sm:inline-flex">
              <span className="size-2.5 rounded-full bg-[var(--c3-style-basic-fg-success)]" /> Attended
            </span>
            <Button
              size="sm"
              variant="outline"
              appearance="secondary"
              onClick={() => setMonth(atNoon(today.getFullYear(), today.getMonth(), 1))}
            >
              Today
            </Button>
          </div>
        </div>

        {loading ? (
          <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
            <Spinner size="sm" /> Loading calendar…
          </div>
        ) : error ? (
          <p className="text-sm text-[var(--c3-style-basic-fg-danger)]">Could not load the calendar: {error}</p>
        ) : (
          <div className="overflow-hidden rounded-[var(--c3-style-border-radius-6)] border border-border bg-card">
            <div className="grid grid-cols-7 border-b border-border bg-muted">
              {WEEKDAYS.map((d) => (
                <div key={d} className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
                  {d}
                </div>
              ))}
            </div>
            {weeks.map((week) => (
              <div key={dayKey(week[0])} className="grid grid-cols-7 border-b border-border last:border-b-0">
                {week.map((d) => {
                  const k = dayKey(d);
                  const dayItems = byDay.get(k) ?? [];
                  const inMonth = d.getMonth() === month.getMonth();
                  return (
                    <div
                      key={k}
                      className={cn(
                        'flex min-h-24 flex-col gap-1 border-r border-border p-1 last:border-r-0',
                        !inMonth && 'bg-muted',
                      )}
                    >
                      <span
                        className={cn(
                          'self-start rounded-full px-1.5 text-xs',
                          k === todayKey
                            ? 'bg-[var(--wv-maize)] font-semibold text-[var(--wv-blue)]'
                            : inMonth
                              ? 'text-foreground'
                              : 'text-muted-foreground',
                        )}
                      >
                        {d.getDate()}
                      </span>
                      {dayItems.slice(0, MAX_PER_DAY).map((i) => (
                        <button
                          key={i.itemId}
                          type="button"
                          onClick={() => setSelectedId(i.itemId)}
                          title={`${i.title} — ${i.clubName}`}
                          className={cn(
                            'truncate rounded-[var(--c3-style-border-radius-2)] border px-1 py-0.5 text-left text-[11px] leading-tight',
                            itemTone(i),
                            selectedId === i.itemId && 'ring-2 ring-[var(--wv-maize)]',
                          )}
                        >
                          {i.itemKind === 'Deadline' ? `Due: ${i.clubName}` : `${formatTime(i.startTime)} ${i.title}`}
                        </button>
                      ))}
                      {dayItems.length > MAX_PER_DAY && (
                        <button
                          type="button"
                          className="text-left text-[11px] text-[var(--wv-blue-mid)] hover:underline"
                          onClick={() => setSelectedId(dayItems[MAX_PER_DAY].itemId)}
                        >
                          +{dayItems.length - MAX_PER_DAY} more
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Export downloads an .ics file of upcoming items. In Google Calendar, open Settings, then Import &amp; export,
          then Import, or use the <CalendarPlus className="inline size-3" aria-hidden /> button on any event to add it
          on its own.
        </p>
      </section>

      <aside className="flex w-full shrink-0 flex-col gap-5 overflow-y-auto border-t border-border bg-[var(--c3-style-basic-bg-page)] p-4 xl:w-[360px] xl:border-l xl:border-t-0">
        {selected && (
          <section className="flex flex-col gap-3 rounded-[var(--c3-style-border-radius-6)] border border-[var(--wv-blue-mid)] bg-card p-4 c3-page-content-enter">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-medium uppercase text-muted-foreground">
                  {selected.itemKind === 'Deadline' ? 'Application deadline' : selected.eventKind}
                </div>
                <div className="text-base font-semibold text-foreground">{selected.title}</div>
                <button
                  type="button"
                  className="text-sm text-[var(--wv-blue-mid)] hover:underline"
                  onClick={() => navigate(selected.applicationStatus ? '/tracker' : '/clubs')}
                >
                  {selected.clubName}
                </button>
              </div>
              <ApplicationBadge status={selected.applicationStatus} />
            </div>
            <div className="flex flex-col gap-1 text-sm text-foreground">
              <span className="inline-flex items-center gap-2">
                <CalendarClock className="size-4 text-muted-foreground" aria-hidden />
                {formatDate(selected.startTime)} ·{' '}
                {selected.itemKind === 'Deadline'
                  ? formatTime(selected.startTime)
                  : formatTimeRange(selected.startTime, selected.endTime)}
              </span>
              {selected.location && (
                <span className="inline-flex items-center gap-2">
                  <MapPin className="size-4 text-muted-foreground" aria-hidden />
                  {selected.location}
                </span>
              )}
            </div>
            {selected.itemKind === 'Event' && (selected.cancelled || selected.capacity) && (
              <p className="text-xs text-muted-foreground">
                {selected.cancelled
                  ? 'The club cancelled this event.'
                  : `${selected.rsvpCount ?? 0} of ${selected.capacity} spots taken${isFull(selected) ? ' (full)' : ''}`}
              </p>
            )}
            {selected.description && <p className="text-xs text-muted-foreground">{selected.description}</p>}
            <div className="flex flex-wrap items-center gap-2">
              {selected.itemKind === 'Event' && (
                <AttendanceControl
                  startTime={selected.startTime}
                  status={selected.attendanceStatus}
                  onChange={(s) => changeAttendance(selected, s)}
                  cancelled={selected.cancelled}
                  full={isFull(selected)}
                  confirmedByClub={selected.confirmedByClub}
                />
              )}
              {!isPast(selected.startTime) && !selected.cancelled && (
                <Button
                  size="sm"
                  variant="ghost"
                  appearance="accent"
                  leadingIcon={<CalendarPlus />}
                  onClick={() => window.open(googleCalendarUrl(selected), '_blank', 'noopener')}
                >
                  Add to Google Calendar
                </Button>
              )}
              {selected.itemKind === 'Deadline' && selected.link && (
                <Button
                  size="sm"
                  variant="outline"
                  appearance="accent"
                  trailingIcon={<ExternalLink />}
                  onClick={() => window.open(selected.link, '_blank', 'noopener')}
                >
                  Apply
                </Button>
              )}
            </div>
          </section>
        )}

        <section className="flex flex-col gap-2">
          <SectionTitle>Confirm attendance</SectionTitle>
          {needsConfirmation.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              You&apos;re all caught up. Past RSVPs show here until you confirm them.
            </p>
          ) : (
            needsConfirmation.map((i) => (
              <div
                key={i.itemId}
                className="flex flex-col gap-2 rounded-[var(--c3-style-border-radius-6)] border border-[var(--c3-style-basic-border-warning)] bg-card p-3"
              >
                <div>
                  <div className="text-sm font-medium text-foreground">{i.title}</div>
                  <div className="text-xs text-muted-foreground">
                    {i.clubName} · {formatWeekday(i.startTime)} {formatShortDate(i.startTime)}
                  </div>
                </div>
                <AttendanceControl
                  startTime={i.startTime}
                  status={i.attendanceStatus}
                  onChange={(s) => changeAttendance(i, s)}
                  cancelled={i.cancelled}
                  confirmedByClub={i.confirmedByClub}
                />
              </div>
            ))
          )}
        </section>

        <section className="flex flex-col gap-2">
          <SectionTitle>Coming up</SectionTitle>
          {upcoming.length === 0 ? (
            <p className="text-xs text-muted-foreground">Nothing scheduled. Save clubs to see their events here.</p>
          ) : (
            upcoming.map((i) => (
              <button
                key={i.itemId}
                type="button"
                onClick={() => {
                  setSelectedId(i.itemId);
                  const d = new Date(i.startTime);
                  setMonth(atNoon(d.getFullYear(), d.getMonth(), 1));
                }}
                className="flex items-center gap-3 rounded-[var(--c3-style-border-radius-6)] border border-border bg-card p-2 text-left hover:border-[var(--wv-blue-mid)]"
              >
                <div
                  className={cn(
                    'flex w-12 shrink-0 flex-col items-center rounded-[var(--c3-style-border-radius-4)] py-1',
                    i.itemKind === 'Deadline'
                      ? 'bg-[var(--wv-maize)] text-[var(--wv-blue)]'
                      : 'bg-[var(--wv-blue)] text-[var(--c3-style-basic-fg-inverse)]',
                  )}
                >
                  <span className="text-[10px] font-semibold uppercase">{formatWeekday(i.startTime)}</span>
                  <span className="text-xs font-semibold">{formatShortDate(i.startTime)}</span>
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-foreground">{i.title}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {i.itemKind === 'Deadline' ? 'Deadline' : `${i.clubName} · ${formatTime(i.startTime)}`}
                  </div>
                </div>
                <AttendanceBadge status={i.attendanceStatus} />
              </button>
            ))
          )}
        </section>
      </aside>
    </div>
  );
}
