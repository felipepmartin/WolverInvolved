/*
 * The right-hand club detail panel shared by Club Search and the Application Tracker.
 * In tracker mode it adds the student's status pipeline, notes, and attendance summary.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bookmark,
  BookmarkCheck,
  CalendarPlus,
  Clock,
  ExternalLink,
  Globe,
  GraduationCap,
  Instagram,
  Linkedin,
  Mail,
  MapPin,
  Sparkles,
  Trash2,
  TriangleAlert,
  Users,
} from 'lucide-react';

import { Alert, AlertContent, AlertDescription, AlertIcon, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { useErrorBoundary } from '@/components/ErrorBoundary/ErrorBoundary';
import { useStudent } from '@/contexts/student-context';
import {
  APPLICATION_STATUSES,
  ApplicationStatus,
  AttendanceStatus,
  CalendarItem,
  Club,
  ClubContact,
  ClubEvent,
  ClubRecommendation,
} from '@/Interfaces';
import {
  fetchClubContacts,
  fetchClubEvents,
  removeFromTracker,
  saveClubToTracker,
  setAttendance,
  updateApplication,
} from '@/lib/api';
import {
  daysUntil,
  flaggedClubTags,
  formatDate,
  formatShortDate,
  formatTimeRange,
  formatWeekday,
  googleCalendarUrl,
  isPast,
  reviewedClubTags,
  studentMatchTerms,
} from '@/lib/format';
import { cn } from '@/lib/utils';
import AttendanceControl from './AttendanceControl';
import { ApplicationBadge, ClubTags, LinkRow, RecruitingBadge, SectionTitle } from './ClubBits';

interface ClubDetailsProps {
  club: Club;
  mode: 'search' | 'tracker';
  /** Set when the club is a recommendation for the current student; explains the match. */
  recommendation?: ClubRecommendation;
}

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

export default function ClubDetails({ club, mode, recommendation }: ClubDetailsProps) {
  const { reportError } = useErrorBoundary();
  const { student, applicationByClub, refreshApplications, attendanceByEvent, refreshAttendance } = useStudent();
  const application = applicationByClub.get(club.id);

  const [contacts, setContacts] = useState<ClubContact[]>([]);
  const [events, setEvents] = useState<ClubEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notes, setNotes] = useState(application?.notes ?? '');
  const [notesSaved, setNotesSaved] = useState(false);

  useEffect(() => {
    setNotes(application?.notes ?? '');
    setNotesSaved(false);
  }, [application?.id, application?.notes]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    Promise.all([fetchClubContacts(club.id), fetchClubEvents(club.id)])
      .then(([c, e]) => {
        if (!cancelled) {
          setContacts(c);
          setEvents(e);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : String(err));
          reportError(err);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [club.id, reportError]);

  const generalContacts = contacts.filter((c) => c.contactKind === 'General');
  const people = contacts.filter((c) => c.contactKind === 'Person');

  // Split the recommendation's matched tags into the student's school and their topic interests.
  const clubSchools = new Set((club.schoolAffiliations ?? []).map((s) => s.toLowerCase()));
  const matched = recommendation?.matchedInterests ?? [];
  const matchedSchools = matched.filter((m) => clubSchools.has(m.toLowerCase()));
  const matchedTopics = matched.filter((m) => !clubSchools.has(m.toLowerCase()));

  // Tags the AI review found don't match the club's own description; students are warned not to rely on them.
  const flaggedTags = flaggedClubTags(club);
  const flaggedSet = new Set(flaggedTags);
  const flaggedMatches = matchedTopics.filter((m) => flaggedSet.has(m));

  const attendanceSummary = useMemo(() => {
    const pastEvents = events.filter((e) => isPast(e.startTime));
    const attended = pastEvents.filter((e) => attendanceByEvent.get(e.id)?.status === 'Attended').length;
    const going = events.filter((e) => !isPast(e.startTime) && attendanceByEvent.get(e.id)?.status === 'Going').length;
    return { pastCount: pastEvents.length, attended, going };
  }, [events, attendanceByEvent]);

  const toggleSaved = async () => {
    if (!student) return;
    setSaving(true);
    try {
      if (application) await removeFromTracker(application);
      else await saveClubToTracker(student.id, club.id);
      await refreshApplications();
    } catch (err) {
      reportError(err);
    } finally {
      setSaving(false);
    }
  };

  const changeStatus = async (status: ApplicationStatus) => {
    if (!application) return;
    try {
      await updateApplication(application.id, { status });
      await refreshApplications();
    } catch (err) {
      reportError(err);
    }
  };

  const saveNotes = async () => {
    if (!application || notes === (application.notes ?? '')) return;
    try {
      await updateApplication(application.id, { notes });
      await refreshApplications();
      setNotesSaved(true);
    } catch (err) {
      reportError(err);
    }
  };

  const changeAttendance = useCallback(
    async (eventId: string, status: AttendanceStatus | null) => {
      if (!student) return;
      await setAttendance(student.id, eventId, status);
      await refreshAttendance();
    },
    [student, refreshAttendance],
  );

  const days = daysUntil(club.applicationDeadline);

  return (
    <div className="flex flex-col gap-6 c3-page-content-enter">
      {/* Header */}
      <div className="flex flex-col gap-3 border-b border-border pb-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h2 className="text-2xl font-semibold text-[var(--wv-blue)]">{club.name}</h2>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
              {club.memberCount ? (
                <span className="inline-flex items-center gap-1">
                  <Users className="size-4" aria-hidden />
                  {club.memberCount} members
                </span>
              ) : null}
              {club.meetingInfo && (
                <span className="inline-flex items-center gap-1">
                  <Clock className="size-4" aria-hidden />
                  {club.meetingInfo}
                </span>
              )}
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            <Button
              variant={application ? 'outline' : 'solid'}
              appearance={application ? 'secondary' : 'accent'}
              leadingIcon={application ? mode === 'tracker' ? <Trash2 /> : <BookmarkCheck /> : <Bookmark />}
              loading={saving}
              disabled={!student}
              onClick={toggleSaved}
            >
              {application ? (mode === 'tracker' ? 'Remove from tracker' : 'Saved to tracker') : 'Save to tracker'}
            </Button>
            {club.applicationLink && (
              <Button
                variant="outline"
                appearance="accent"
                trailingIcon={<ExternalLink />}
                onClick={() => window.open(club.applicationLink, '_blank', 'noopener')}
              >
                Apply
              </Button>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <RecruitingBadge status={club.recruitingStatus} />
          {application && <ApplicationBadge status={application.status} />}
        </div>
        <ClubTags club={club} highlight={studentMatchTerms(student)} flagged={flaggedTags} />
        {flaggedTags.length > 0 && (
          <Alert variant="soft" appearance="warning">
            <AlertIcon>
              <TriangleAlert />
            </AlertIcon>
            <AlertContent>
              <AlertTitle>Some of these tags may not be accurate</AlertTitle>
              <AlertDescription>
                AI compared this club&apos;s tags with its own description, and {flaggedTags.length} of its{' '}
                {reviewedClubTags(club).length} tags don&apos;t seem to match: <strong>{flaggedTags.join(', ')}</strong>
                . Clubs pick their own tags, so read the About section or ask a recruitment contact before counting on
                them.
              </AlertDescription>
            </AlertContent>
          </Alert>
        )}
      </div>

      {recommendation && (
        <div className="flex items-start gap-3 rounded-[var(--c3-style-border-radius-6)] border border-[var(--wv-maize)] bg-[var(--wv-maize-soft)] p-3 text-sm text-[var(--wv-maize-ink)]">
          <Sparkles className="mt-0.5 size-4 shrink-0" aria-hidden />
          <div className="flex min-w-0 flex-col gap-1">
            <span className="font-semibold">{recommendation.matchPercent}% match for you</span>
            {matchedSchools.length > 0 && (
              <span>
                Affiliated with your school, <strong>{matchedSchools.join(' & ')}</strong>.
              </span>
            )}
            {matchedTopics.length > 0 && (
              <span>
                Shares your interests in <strong>{matchedTopics.join(', ')}</strong>.
                {flaggedMatches.length > 0 && (
                  <>
                    {' '}
                    {flaggedMatches.join(', ')} may not reflect what the club actually does (see the tag note above).
                  </>
                )}
              </span>
            )}
            {recommendation.closestPassage && (
              <span>
                Closest to your profile: <em>&ldquo;{recommendation.closestPassage}&rdquo;</em>
              </span>
            )}
            <span className="text-xs opacity-80">
              Tag match {Math.round(recommendation.tagScore * 100)}% · Meaning match{' '}
              {Math.round(recommendation.meaningScore * 100)}% (AI)
            </span>
          </div>
        </div>
      )}

      {/* Tracker: the student's pipeline */}
      {mode === 'tracker' && application && (
        <section className="flex flex-col gap-3 rounded-[var(--c3-style-border-radius-6)] border border-border bg-card p-4">
          <SectionTitle
            action={
              application.clubUpdatedAt ? (
                <span className="text-xs text-muted-foreground">
                  Status updated by {club.name} on {formatDate(application.clubUpdatedAt)}
                </span>
              ) : undefined
            }
          >
            Your application
          </SectionTitle>
          <div className="flex flex-wrap gap-1" role="group" aria-label="Application status">
            {APPLICATION_STATUSES.map((s) => {
              const active = application.status === s;
              return (
                <button
                  key={s}
                  type="button"
                  aria-pressed={active}
                  onClick={() => changeStatus(s)}
                  className={cn(
                    'rounded-[var(--c3-style-border-radius-4)] border px-3 py-1.5 text-c3-regular-label-l2 transition-colors',
                    active
                      ? s === 'Rejected'
                        ? 'border-[var(--c3-style-basic-border-danger)] bg-[var(--c3-style-basic-bg-danger)] text-[var(--c3-style-basic-fg-danger)]'
                        : 'border-[var(--wv-blue)] bg-[var(--wv-blue)] text-[var(--c3-style-basic-fg-inverse)]'
                      : 'border-border bg-card text-foreground hover:bg-muted',
                  )}
                >
                  {s}
                </button>
              );
            })}
          </div>
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-[var(--c3-style-border-radius-4)] bg-[var(--wv-blue-soft)] p-2">
              <div className="text-xl font-semibold text-[var(--wv-blue)]">
                {attendanceSummary.attended}/{attendanceSummary.pastCount}
              </div>
              <div className="text-xs text-muted-foreground">Past events attended</div>
            </div>
            <div className="rounded-[var(--c3-style-border-radius-4)] bg-[var(--wv-blue-soft)] p-2">
              <div className="text-xl font-semibold text-[var(--wv-blue)]">{attendanceSummary.going}</div>
              <div className="text-xs text-muted-foreground">Upcoming RSVPs</div>
            </div>
            <div className="rounded-[var(--c3-style-border-radius-4)] bg-[var(--wv-maize-soft)] p-2">
              <div className="text-xl font-semibold text-[var(--wv-maize-ink)]">
                {days === null ? '—' : days < 0 ? 'Closed' : `${days}d`}
              </div>
              <div className="text-xs text-muted-foreground">Until deadline</div>
            </div>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="app-notes" className="text-xs font-medium text-muted-foreground">
              Notes
            </label>
            <Textarea
              id="app-notes"
              rows={3}
              value={notes}
              placeholder="Who you talked to, what to prepare, follow-ups…"
              onChange={(e) => {
                setNotes(e.target.value);
                setNotesSaved(false);
              }}
              onBlur={saveNotes}
            />
            <span className="h-4 text-xs text-muted-foreground">
              {notesSaved ? 'Saved' : 'Saves when you click away'}
            </span>
          </div>
        </section>
      )}

      {/* About */}
      <section className="flex flex-col gap-2">
        <SectionTitle>About</SectionTitle>
        {(club.synopsis ?? '')
          .split(/\n\s*\n/)
          .filter((para) => para.trim())
          .map((para) => (
            <p key={para.slice(0, 40)} className="text-sm leading-relaxed text-foreground">
              {para.trim()}
            </p>
          ))}
      </section>

      {/* Recruitment timeline */}
      <section className="flex flex-col gap-2">
        <SectionTitle>Recruitment</SectionTitle>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <div className="rounded-[var(--c3-style-border-radius-4)] border border-border bg-card p-3">
            <div className="text-xs text-muted-foreground">Status</div>
            <div className="mt-1 text-sm font-medium text-foreground">{club.recruitingStatus ?? '—'}</div>
          </div>
          <div className="rounded-[var(--c3-style-border-radius-4)] border border-border bg-card p-3">
            <div className="text-xs text-muted-foreground">Applications open</div>
            <div className="mt-1 text-sm font-medium text-foreground">
              {club.recruitingStatus === 'Rolling' ? 'Anytime' : formatDate(club.applicationOpens)}
            </div>
          </div>
          <div className="rounded-[var(--c3-style-border-radius-4)] border border-border bg-card p-3">
            <div className="text-xs text-muted-foreground">Deadline</div>
            <div className="mt-1 text-sm font-medium text-foreground">
              {club.recruitingStatus === 'Rolling' ? 'Rolling' : formatDate(club.applicationDeadline)}
              {days !== null && days >= 0 && <span className="ml-1 text-xs text-muted-foreground">({days} days)</span>}
            </div>
          </div>
        </div>
      </section>

      {/* Contact points */}
      <section className="flex flex-col gap-2">
        <SectionTitle>Contact points</SectionTitle>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <LinkRow href={club.websiteUrl} icon={<Globe />} label="Website" />
          <LinkRow href={club.maizePagesUrl} icon={<GraduationCap />} label="Maize Pages" />
          <LinkRow href={club.instagramUrl} icon={<Instagram />} label="Instagram" />
          <LinkRow href={club.linkedinUrl} icon={<Linkedin />} label="LinkedIn" />
        </div>
      </section>

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner size="sm" /> Loading contacts and events…
        </div>
      ) : loadError ? (
        <p className="text-sm text-[var(--c3-style-basic-fg-danger)]">
          Could not load contacts and events: {loadError}
        </p>
      ) : (
        <>
          {/* Recruitment contacts */}
          <section className="flex flex-col gap-2">
            <SectionTitle>Recruitment contacts</SectionTitle>
            {contacts.length === 0 ? (
              <p className="text-sm text-muted-foreground">This club hasn&apos;t listed recruitment contacts.</p>
            ) : (
              <div className="flex flex-col divide-y divide-border rounded-[var(--c3-style-border-radius-6)] border border-border bg-card">
                {[...generalContacts, ...people].map((c) => (
                  <div key={c.id} className="flex items-center justify-between gap-3 px-3 py-2">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-medium text-foreground">
                        {c.contactKind === 'General' ? (c.contactRole ?? c.name) : c.name}
                      </div>
                      <div className="truncate text-xs text-muted-foreground">
                        {c.contactKind === 'General' ? 'General inbox' : c.contactRole}
                      </div>
                    </div>
                    <a
                      href={`mailto:${c.email}`}
                      className="inline-flex shrink-0 items-center gap-1 text-sm text-[var(--wv-blue-mid)] hover:underline"
                    >
                      <Mail className="size-4" aria-hidden />
                      {c.email}
                    </a>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Event calendar */}
          <section className="flex flex-col gap-2">
            <SectionTitle>Event calendar</SectionTitle>
            {events.length === 0 ? (
              <p className="text-sm text-muted-foreground">No recruiting events posted yet.</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {events.map((e) => {
                  const past = isPast(e.startTime);
                  return (
                    <li
                      key={e.id}
                      className={cn(
                        'flex flex-col gap-3 rounded-[var(--c3-style-border-radius-6)] border border-border bg-card p-3 sm:flex-row sm:items-center',
                        past && 'bg-muted',
                      )}
                    >
                      <div
                        className={cn(
                          'flex w-14 shrink-0 flex-col items-center rounded-[var(--c3-style-border-radius-4)] py-1',
                          past
                            ? 'bg-card text-muted-foreground'
                            : 'bg-[var(--wv-blue)] text-[var(--c3-style-basic-fg-inverse)]',
                        )}
                      >
                        <span className="text-[10px] font-semibold uppercase">{formatWeekday(e.startTime)}</span>
                        <span className="text-sm font-semibold">{formatShortDate(e.startTime)}</span>
                      </div>
                      <div className="min-w-0 flex-1">
                        <div
                          className={cn(
                            'text-sm font-semibold text-foreground',
                            e.cancelled && 'line-through opacity-70',
                          )}
                        >
                          {e.name}
                        </div>
                        <div className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                          <span>{e.eventKind}</span>
                          <span>{formatTimeRange(e.startTime, e.endTime)}</span>
                          {e.capacity && !e.cancelled ? (
                            <span>
                              {e.rsvpCount ?? 0}/{e.capacity} spots
                            </span>
                          ) : null}
                          {e.location && (
                            <span className="inline-flex items-center gap-1">
                              <MapPin className="size-3" aria-hidden />
                              {e.location}
                            </span>
                          )}
                        </div>
                        {e.description && <p className="mt-1 text-xs text-muted-foreground">{e.description}</p>}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <AttendanceControl
                          startTime={e.startTime}
                          status={attendanceByEvent.get(e.id)?.status}
                          onChange={(s) => changeAttendance(e.id, s)}
                          cancelled={e.cancelled}
                          full={!!e.capacity && (e.rsvpCount ?? 0) >= e.capacity}
                          confirmedByClub={attendanceByEvent.get(e.id)?.confirmedByClub}
                        />
                        {!past && !e.cancelled && (
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            appearance="secondary"
                            aria-label="Add to Google Calendar"
                            title="Add to Google Calendar"
                            onClick={() =>
                              window.open(googleCalendarUrl(toCalendarItem(e, club)), '_blank', 'noopener')
                            }
                          >
                            <CalendarPlus />
                          </Button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
