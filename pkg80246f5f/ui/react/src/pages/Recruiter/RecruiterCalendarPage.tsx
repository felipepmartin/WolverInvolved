/*
 * Recruiter Calendar: the signed-in club's events (and application deadline) in a month grid. Create and edit events,
 * cancel them (RSVPs are told), see each event's RSVP list with check-in, message RSVPs, and export to Google Calendar.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Ban,
  CalendarClock,
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  Download,
  MapPin,
  Megaphone,
  Pencil,
  Plus,
  Users,
} from 'lucide-react';

import { Alert, AlertContent, AlertDescription, AlertIcon } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalFooterActions,
  ModalHeader,
  ModalSubtitle,
  ModalTitle,
} from '@/components/ui/modal';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { useErrorBoundary } from '@/components/ErrorBoundary/ErrorBoundary';
import { SectionTitle } from '@/components/clubs/ClubBits';
import EventFormModal from '@/components/recruiter/EventFormModal';
import EventRsvpList from '@/components/recruiter/EventRsvpList';
import { useRecruiter } from '@/contexts/recruiter-context';
import { CalendarItem, Club, ClubEvent, EventSaveResult } from '@/Interfaces';
import { cancelClubEvent, fetchClubEvents } from '@/lib/api';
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

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MAX_PER_DAY = 3;
const DEADLINE_ID = '__deadline';

const atNoon = (y: number, m: number, d: number) => new Date(y, m, d, 12);

const toCalendarItem = (e: ClubEvent, club: Club): CalendarItem => ({
  itemId: e.id,
  itemKind: 'Event',
  title: e.name,
  clubId: club.id,
  clubName: club.name,
  eventKind: e.eventKind,
  startTime: e.startTime,
  endTime: e.endTime,
  location: e.location,
  description: e.description,
  link: e.rsvpLink,
});

const tone = (e: ClubEvent): string => {
  if (e.cancelled) return 'border-border bg-muted text-muted-foreground line-through';
  if (isPast(e.startTime)) return 'border-border bg-card text-muted-foreground';
  return 'border-[var(--wv-blue)] bg-[var(--wv-blue)] text-[var(--c3-style-basic-fg-inverse)]';
};

/** One line describing what students were told, for the confirmation banner. */
const sentSummary = (result: EventSaveResult): string => {
  const m = result.message;
  if (!m)
    return result.changeSummary ? `${result.changeSummary}. Nobody had RSVP'd, so no one was notified.` : 'Saved.';
  const emailed = m.emailedCount ? `, ${m.emailedCount} by email` : '';
  return `${m.messageKind} sent to ${m.recipientCount} student${m.recipientCount === 1 ? '' : 's'}${emailed}.`;
};

export default function RecruiterCalendarPage() {
  const { reportError } = useErrorBoundary();
  const navigate = useNavigate();
  const { club, loading: clubsLoading, eventsRevision } = useRecruiter();

  const today = new Date();
  const [month, setMonth] = useState(() => atNoon(today.getFullYear(), today.getMonth(), 1));
  const [events, setEvents] = useState<ClubEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ClubEvent | null>(null);
  const [newDate, setNewDate] = useState<Date | undefined>(undefined);
  const [notice, setNotice] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelNote, setCancelNote] = useState('');
  const [cancelEmail, setCancelEmail] = useState(true);
  const [cancelling, setCancelling] = useState(false);

  const load = useCallback(async () => (club ? fetchClubEvents(club.id) : []), [club]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setSelectedId(null);
    setNotice(null);
    load()
      .then((rows) => {
        if (!cancelled) {
          setEvents(rows);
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
  }, [load, reportError]);

  const refresh = useCallback(async () => {
    try {
      setEvents(await load());
    } catch (err) {
      reportError(err);
    }
  }, [load, reportError]);

  // Reload when Maizy creates, updates, or cancels an event (skipping the first render, which loads above).
  const firstRevision = useRef(eventsRevision);
  useEffect(() => {
    if (eventsRevision !== firstRevision.current) void refresh();
  }, [eventsRevision, refresh]);

  // `?event=<id>` (e.g. from Maizy's "View on calendar") selects the event and shows its month once events load.
  const [searchParams] = useSearchParams();
  const linkKey = searchParams.toString();
  const [pendingEventId, setPendingEventId] = useState<string | null>(null);
  useEffect(() => {
    const id = searchParams.get('event');
    if (id) setPendingEventId(id);
    // linkKey changes on every link, so the same event can be opened twice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkKey]);
  useEffect(() => {
    if (!pendingEventId || loading) return;
    const ev = events.find((e) => e.id === pendingEventId);
    if (ev) {
      const d = new Date(ev.startTime);
      setMonth(atNoon(d.getFullYear(), d.getMonth(), 1));
      setSelectedId(ev.id);
    }
    setPendingEventId(null);
  }, [pendingEventId, events, loading]);

  const byDay = useMemo(() => {
    const m = new Map<string, ClubEvent[]>();
    events.forEach((e) => {
      const k = dayKey(e.startTime);
      m.set(k, [...(m.get(k) ?? []), e]);
    });
    return m;
  }, [events]);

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

  const upcoming = useMemo(() => events.filter((e) => !isPast(e.startTime)), [events]);

  if (clubsLoading) return <div className="p-6 text-sm text-muted-foreground">Loading club…</div>;
  if (!club) return <div className="p-6 text-sm text-muted-foreground">No club found.</div>;

  const selected = events.find((e) => e.id === selectedId) ?? null;
  const deadlineKey = club.applicationDeadline ? dayKey(club.applicationDeadline) : null;
  const todayKey = dayKey(today);

  const openNew = (date?: Date) => {
    setEditing(null);
    setNewDate(date);
    setFormOpen(true);
  };

  const onSaved = (result: EventSaveResult) => {
    setNotice(`${result.event.name}: ${sentSummary(result)}`);
    setSelectedId(result.event.id);
    const d = new Date(result.event.startTime);
    setMonth(atNoon(d.getFullYear(), d.getMonth(), 1));
    void refresh();
  };

  const doCancel = async () => {
    if (!selected) return;
    setCancelling(true);
    try {
      const msg = await cancelClubEvent(selected.id, cancelNote, cancelEmail);
      setNotice(
        msg
          ? `${selected.name} cancelled. ${msg.recipientCount} student${msg.recipientCount === 1 ? '' : 's'} who RSVP'd were told${msg.emailedCount ? `, ${msg.emailedCount} by email` : ''}.`
          : `${selected.name} cancelled. Nobody had RSVP'd.`,
      );
      setCancelOpen(false);
      setCancelNote('');
      await refresh();
    } catch (err) {
      reportError(err);
    } finally {
      setCancelling(false);
    }
  };

  const exportIcs = () => {
    const items = events.filter((e) => !isPast(e.startTime) && !e.cancelled).map((e) => toCalendarItem(e, club));
    downloadTextFile(
      `${club.name.replace(/[^A-Za-z0-9]+/g, '-')}-events.ics`,
      buildIcs(items),
      'text/calendar;charset=utf-8',
    );
  };

  const shiftMonth = (delta: number) => setMonth((m) => atNoon(m.getFullYear(), m.getMonth() + delta, 1));

  return (
    <div className="flex h-full min-h-0 flex-col xl:flex-row">
      <section className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-6">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h1 className="text-xl font-semibold text-[var(--wv-blue)]">Club calendar</h1>
            <p className="text-xs text-muted-foreground">
              {club.name}&apos;s events. Click a day to add one, or an event to see its RSVPs.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              appearance="secondary"
              leadingIcon={<Download />}
              onClick={exportIcs}
              disabled={upcoming.length === 0}
            >
              Export to Google Calendar
            </Button>
            <Button size="sm" variant="solid" appearance="accent" leadingIcon={<Plus />} onClick={() => openNew()}>
              New event
            </Button>
          </div>
        </div>

        {notice && (
          <Alert variant="soft" appearance="success">
            <AlertIcon>
              <Megaphone />
            </AlertIcon>
            <AlertContent>
              <AlertDescription>{notice}</AlertDescription>
            </AlertContent>
          </Alert>
        )}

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
          <Button
            size="sm"
            variant="outline"
            appearance="secondary"
            onClick={() => setMonth(atNoon(today.getFullYear(), today.getMonth(), 1))}
          >
            Today
          </Button>
        </div>

        {loading ? (
          <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
            <Spinner size="sm" /> Loading events…
          </div>
        ) : error ? (
          <p className="text-sm text-[var(--c3-style-basic-fg-danger)]">Could not load events: {error}</p>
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
                  const dayEvents = byDay.get(k) ?? [];
                  const inMonth = d.getMonth() === month.getMonth();
                  const past = d.getTime() < atNoon(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
                  return (
                    <div
                      key={k}
                      className={cn(
                        'group flex min-h-24 flex-col gap-1 border-r border-border p-1 last:border-r-0',
                        !inMonth && 'bg-muted',
                      )}
                    >
                      <div className="flex items-center justify-between">
                        <span
                          className={cn(
                            'rounded-full px-1.5 text-xs',
                            k === todayKey
                              ? 'bg-[var(--wv-maize)] font-semibold text-[var(--wv-blue)]'
                              : inMonth
                                ? 'text-foreground'
                                : 'text-muted-foreground',
                          )}
                        >
                          {d.getDate()}
                        </span>
                        {!past && (
                          <button
                            type="button"
                            aria-label={`Add an event on ${d.toDateString()}`}
                            onClick={() => openNew(d)}
                            className="rounded-[var(--c3-style-border-radius-2)] p-0.5 text-muted-foreground opacity-0 hover:bg-[var(--wv-blue-soft)] hover:text-[var(--wv-blue)] focus-visible:opacity-100 group-hover:opacity-100"
                          >
                            <Plus className="size-3.5" />
                          </button>
                        )}
                      </div>
                      {deadlineKey === k && (
                        <button
                          type="button"
                          onClick={() => setSelectedId(DEADLINE_ID)}
                          className={cn(
                            'truncate rounded-[var(--c3-style-border-radius-2)] border border-[var(--wv-maize)] bg-[var(--wv-maize-soft)] px-1 py-0.5 text-left text-[11px] leading-tight text-[var(--wv-maize-ink)]',
                            selectedId === DEADLINE_ID && 'ring-2 ring-[var(--wv-maize)]',
                          )}
                        >
                          Applications due
                        </button>
                      )}
                      {dayEvents.slice(0, MAX_PER_DAY).map((e) => (
                        <button
                          key={e.id}
                          type="button"
                          onClick={() => setSelectedId(e.id)}
                          title={e.name}
                          className={cn(
                            'truncate rounded-[var(--c3-style-border-radius-2)] border px-1 py-0.5 text-left text-[11px] leading-tight',
                            tone(e),
                            selectedId === e.id && 'ring-2 ring-[var(--wv-maize)]',
                          )}
                        >
                          {formatTime(e.startTime)} {e.name}
                          {!e.cancelled && e.rsvpCount ? ` · ${e.rsvpCount}` : ''}
                        </button>
                      ))}
                      {dayEvents.length > MAX_PER_DAY && (
                        <button
                          type="button"
                          className="text-left text-[11px] text-[var(--wv-blue-mid)] hover:underline"
                          onClick={() => setSelectedId(dayEvents[MAX_PER_DAY].id)}
                        >
                          +{dayEvents.length - MAX_PER_DAY} more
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
          The number on an event is its RSVP count. Export downloads an .ics file of upcoming events for Google Calendar
          (Settings, Import &amp; export, Import).
        </p>
      </section>

      <aside className="flex w-full shrink-0 flex-col gap-5 overflow-y-auto border-t border-border bg-[var(--c3-style-basic-bg-page)] p-4 xl:w-[400px] xl:border-l xl:border-t-0">
        {selectedId === DEADLINE_ID && club.applicationDeadline && (
          <section className="flex flex-col gap-2 rounded-[var(--c3-style-border-radius-6)] border border-[var(--wv-maize)] bg-card p-4">
            <div className="text-xs font-medium uppercase text-muted-foreground">Application deadline</div>
            <div className="text-base font-semibold text-foreground">{formatDate(club.applicationDeadline)}</div>
            <p className="text-xs text-muted-foreground">Change it on your Club Profile.</p>
            <Button
              size="sm"
              variant="outline"
              appearance="accent"
              leadingIcon={<Megaphone />}
              className="self-start"
              onClick={() => navigate(`/recruiter/outreach?kind=${encodeURIComponent('Application Announcement')}`)}
            >
              Announce applications
            </Button>
          </section>
        )}

        {selected && (
          <>
            <section className="flex flex-col gap-3 rounded-[var(--c3-style-border-radius-6)] border border-[var(--wv-blue-mid)] bg-card p-4 c3-page-content-enter">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-medium uppercase text-muted-foreground">
                    {selected.eventKind ?? 'Event'}
                  </div>
                  <div className={cn('text-base font-semibold text-foreground', selected.cancelled && 'line-through')}>
                    {selected.name}
                  </div>
                </div>
                {selected.cancelled && (
                  <Badge size="sm" variant="soft" appearance="danger">
                    Cancelled
                  </Badge>
                )}
              </div>
              <div className="flex flex-col gap-1 text-sm text-foreground">
                <span className="inline-flex items-center gap-2">
                  <CalendarClock className="size-4 text-muted-foreground" aria-hidden />
                  {formatDate(selected.startTime)} · {formatTimeRange(selected.startTime, selected.endTime)}
                </span>
                {selected.location && (
                  <span className="inline-flex items-center gap-2">
                    <MapPin className="size-4 text-muted-foreground" aria-hidden />
                    {selected.location}
                  </span>
                )}
                <span className="inline-flex items-center gap-2">
                  <Users className="size-4 text-muted-foreground" aria-hidden />
                  {selected.rsvpCount ?? 0} RSVP{selected.rsvpCount === 1 ? '' : 's'}
                  {selected.capacity ? ` of ${selected.capacity} spots` : ''}
                </span>
              </div>
              {selected.description && <p className="text-xs text-muted-foreground">{selected.description}</p>}
              {!selected.cancelled && (
                <div className="flex flex-wrap gap-2">
                  {!isPast(selected.startTime) && (
                    <Button
                      size="sm"
                      variant="outline"
                      appearance="secondary"
                      leadingIcon={<Pencil />}
                      onClick={() => {
                        setEditing(selected);
                        setFormOpen(true);
                      }}
                    >
                      Edit
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    appearance="accent"
                    leadingIcon={<Megaphone />}
                    onClick={() =>
                      navigate(
                        `/recruiter/outreach?kind=${encodeURIComponent('Event Announcement')}&event=${encodeURIComponent(selected.id)}`,
                      )
                    }
                  >
                    Announce
                  </Button>
                  {!isPast(selected.startTime) && (
                    <Button
                      size="sm"
                      variant="ghost"
                      appearance="accent"
                      leadingIcon={<CalendarPlus />}
                      onClick={() =>
                        window.open(googleCalendarUrl(toCalendarItem(selected, club)), '_blank', 'noopener')
                      }
                    >
                      Google Calendar
                    </Button>
                  )}
                  {!isPast(selected.startTime) && (
                    <Button
                      size="sm"
                      variant="ghost"
                      appearance="danger"
                      leadingIcon={<Ban />}
                      onClick={() => setCancelOpen(true)}
                    >
                      Cancel event
                    </Button>
                  )}
                </div>
              )}
            </section>
            <EventRsvpList key={selected.id} club={club} event={selected} onChanged={() => void refresh()} />
          </>
        )}

        {!selected && selectedId !== DEADLINE_ID && (
          <section className="flex flex-col gap-2">
            <SectionTitle>Upcoming events</SectionTitle>
            {upcoming.length === 0 ? (
              <p className="text-xs text-muted-foreground">No upcoming events. Use New event to post one.</p>
            ) : (
              upcoming.slice(0, 12).map((e) => (
                <button
                  key={e.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(e.id);
                    const d = new Date(e.startTime);
                    setMonth(atNoon(d.getFullYear(), d.getMonth(), 1));
                  }}
                  className="flex items-center gap-3 rounded-[var(--c3-style-border-radius-6)] border border-border bg-card p-2 text-left hover:border-[var(--wv-blue-mid)]"
                >
                  <div className="flex w-12 shrink-0 flex-col items-center rounded-[var(--c3-style-border-radius-4)] bg-[var(--wv-blue)] py-1 text-[var(--c3-style-basic-fg-inverse)]">
                    <span className="text-[10px] font-semibold uppercase">{formatWeekday(e.startTime)}</span>
                    <span className="text-xs font-semibold">{formatShortDate(e.startTime)}</span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className={cn('truncate text-sm font-medium text-foreground', e.cancelled && 'line-through')}>
                      {e.name}
                    </div>
                    <div className="truncate text-xs text-muted-foreground">
                      {formatTime(e.startTime)} · {e.cancelled ? 'Cancelled' : `${e.rsvpCount ?? 0} RSVPs`}
                      {e.capacity && !e.cancelled ? ` / ${e.capacity}` : ''}
                    </div>
                  </div>
                </button>
              ))
            )}
          </section>
        )}
      </aside>

      <EventFormModal
        open={formOpen}
        onOpenChange={setFormOpen}
        clubId={club.id}
        event={editing}
        defaultDate={newDate}
        onSaved={onSaved}
      />

      <Modal open={cancelOpen} onOpenChange={setCancelOpen}>
        <ModalContent contentWidth="contained">
          <ModalHeader>
            <ModalTitle>Cancel {selected?.name}?</ModalTitle>
            <ModalSubtitle>
              {selected?.rsvpCount
                ? `The ${selected.rsvpCount} student${selected.rsvpCount === 1 ? '' : 's'} who RSVP'd will be notified.`
                : 'Nobody has RSVP’d yet.'}
            </ModalSubtitle>
          </ModalHeader>
          <ModalBody>
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <label htmlFor="cancel-note" className="text-xs font-medium text-muted-foreground">
                  Note to students (optional)
                </label>
                <Textarea
                  id="cancel-note"
                  rows={3}
                  value={cancelNote}
                  placeholder="e.g. We'll reschedule after finals — watch for a new date."
                  onChange={(e) => setCancelNote(e.target.value)}
                />
              </div>
              <Checkbox
                checked={cancelEmail}
                onCheckedChange={(v) => setCancelEmail(v === true)}
                label="Also email students who allow it"
              />
            </div>
          </ModalBody>
          <ModalFooter>
            <ModalFooterActions className="gap-2">
              <Button variant="outline" appearance="secondary" onClick={() => setCancelOpen(false)}>
                Keep event
              </Button>
              <Button variant="solid" appearance="danger" loading={cancelling} onClick={() => void doCancel()}>
                Cancel event
              </Button>
            </ModalFooterActions>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </div>
  );
}
