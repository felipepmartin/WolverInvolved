/*
 * Right-hand panel of the recruiter Candidates page: the student's profile, why they match the club, how they showed
 * interest, and the club's private pipeline with the control that pushes a status to the student's tracker.
 */

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowUpRight,
  Bookmark,
  CalendarCheck,
  Download,
  EyeOff,
  Linkedin,
  Lock,
  Mail,
  Megaphone,
  Send,
  Sparkles,
} from 'lucide-react';

import { Avatar } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useErrorBoundary } from '@/components/ErrorBoundary/ErrorBoundary';
import { ApplicationBadge, SectionTitle } from '@/components/clubs/ClubBits';
import { CandidateView, Club } from '@/Interfaces';
import { fetchCandidateResumeUrl, pushCandidateToStudent, saveCandidate } from '@/lib/api';
import { formatDate, initials } from '@/lib/format';
import { PipelineStep, currentStep, pipelineSteps, studentStatusForStage } from '@/lib/pipeline';
import { cn } from '@/lib/utils';

interface CandidateDetailsProps {
  view: CandidateView;
  club: Club;
  /** Called with the updated row after a pipeline change or push, so the list stays in sync without a refetch. */
  onChange: (view: CandidateView) => void;
}

export default function CandidateDetails({ view, club, onChange }: CandidateDetailsProps) {
  const { reportError } = useErrorBoundary();
  const navigate = useNavigate();
  const { student, candidate } = view;
  const steps = pipelineSteps(club.interviewRounds);
  const step = currentStep(candidate, club.interviewRounds);
  const target = studentStatusForStage(step.stage);
  const inSync = target !== null && candidate?.pushedStatus === target && view.studentStatus === target;

  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [pushing, setPushing] = useState(false);
  const [notes, setNotes] = useState(candidate?.recruiterNotes ?? '');
  const [notesSaved, setNotesSaved] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    setNotes(candidate?.recruiterNotes ?? '');
    setNotesSaved(false);
  }, [candidate?.id, candidate?.recruiterNotes]);

  useEffect(() => setActionError(null), [student.id]);

  const firstName = student.name.split(' ')[0];
  const matched = new Set((view.matchedInterests ?? []).map((i) => i.toLowerCase()));

  const moveTo = async (s: PipelineStep) => {
    if (s.key === step.key) return;
    setSavingKey(s.key);
    setActionError(null);
    try {
      const saved = await saveCandidate(club.id, student.id, {
        stage: s.stage,
        ...(s.interviewRound ? { interviewRound: s.interviewRound } : {}),
      });
      onChange({ ...view, candidate: saved });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
      reportError(err);
    } finally {
      setSavingKey(null);
    }
  };

  const saveNotes = async () => {
    if (notes === (candidate?.recruiterNotes ?? '')) return;
    try {
      const saved = await saveCandidate(club.id, student.id, {
        stage: candidate?.stage ?? 'New',
        recruiterNotes: notes,
      });
      onChange({ ...view, candidate: saved });
      setNotesSaved(true);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
      reportError(err);
    }
  };

  const push = async () => {
    if (!candidate) return;
    setPushing(true);
    setActionError(null);
    try {
      const updated = await pushCandidateToStudent(candidate);
      onChange({
        ...view,
        candidate: updated,
        studentStatus: updated.pushedStatus,
        saved: true,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
      reportError(err);
    } finally {
      setPushing(false);
    }
  };

  const openResume = async () => {
    try {
      const url = await fetchCandidateResumeUrl(club.id, student.id);
      if (url) window.open(url, '_blank', 'noopener');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
      reportError(err);
    }
  };

  return (
    <div className="flex flex-col gap-6 c3-page-content-enter">
      {/* Header */}
      <div className="flex flex-col gap-3 border-b border-border pb-5 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-center gap-4">
          <Avatar
            type="initials"
            shape="circle"
            initials={initials(student.name)}
            className="size-14 shrink-0 text-lg"
          />
          <div className="min-w-0">
            <h2 className="text-2xl font-semibold text-[var(--wv-blue)]">{student.name}</h2>
            <p className="text-sm text-muted-foreground">
              {[
                student.classYear,
                student.major,
                (student.schools ?? []).join(' & '),
                student.minor && `Minor in ${student.minor}`,
                student.graduationTerm && `Graduates ${student.graduationTerm}`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button
            variant="solid"
            appearance="accent"
            leadingIcon={<Megaphone />}
            onClick={() =>
              navigate(
                `/recruiter/outreach?kind=${encodeURIComponent('Profile Match')}&students=${encodeURIComponent(student.id)}`,
              )
            }
          >
            Send outreach
          </Button>
          {student.email && (
            <Button
              variant="outline"
              appearance="accent"
              leadingIcon={<Mail />}
              onClick={() => window.open(`mailto:${student.email}`, '_self')}
            >
              Email
            </Button>
          )}
          {student.linkedinUrl && (
            <Button
              variant="outline"
              appearance="secondary"
              leadingIcon={<Linkedin />}
              trailingIcon={<ArrowUpRight />}
              onClick={() => window.open(student.linkedinUrl, '_blank', 'noopener')}
            >
              LinkedIn
            </Button>
          )}
          {view.resumeVisible && (
            <Button variant="solid" appearance="accent" leadingIcon={<Download />} onClick={openResume}>
              Resume
            </Button>
          )}
        </div>
      </div>

      {!view.resumeVisible && (
        <p className="-mt-3 inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <Lock className="size-3.5" aria-hidden />
          {view.hasResume
            ? `${firstName}'s resume becomes visible once they apply to ${club.name}.`
            : `${firstName} hasn't uploaded a resume.`}
        </p>
      )}

      {actionError && <p className="text-sm text-[var(--c3-style-basic-fg-danger)]">{actionError}</p>}

      {/* Match */}
      <div className="flex items-start gap-3 rounded-[var(--c3-style-border-radius-6)] border border-[var(--wv-maize)] bg-[var(--wv-maize-soft)] p-3 text-sm text-[var(--wv-maize-ink)]">
        <Sparkles className="mt-0.5 size-4 shrink-0" aria-hidden />
        <div className="flex min-w-0 flex-col gap-1">
          <span className="font-semibold">
            {view.matchPercent}% match with {club.name}
          </span>
          {(view.matchedInterests ?? []).length > 0 && (
            <span>
              Interested in your tags <strong>{(view.matchedInterests ?? []).join(', ')}</strong>.
            </span>
          )}
          {view.closestPassage && (
            <span>
              Closest to your description: <em>&ldquo;{view.closestPassage}&rdquo;</em>
            </span>
          )}
          <span className="text-xs opacity-80">
            Tag match {Math.round(view.tagScore * 100)}% · Meaning match {Math.round(view.meaningScore * 100)}% (AI)
          </span>
        </div>
      </div>

      {/* Interest signals */}
      <section className="flex flex-col gap-2">
        <SectionTitle>Interest in {club.name}</SectionTitle>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="flex items-start gap-3 rounded-[var(--c3-style-border-radius-4)] border border-border bg-card p-3">
            <Bookmark
              className={cn(
                'mt-0.5 size-4 shrink-0',
                view.saved ? 'fill-[var(--wv-maize)] text-[var(--wv-maize-ink)]' : 'text-muted-foreground',
              )}
              aria-hidden
            />
            <div className="min-w-0">
              <div className="text-sm font-medium text-foreground">
                {view.saved ? 'Saved your club' : 'Has not saved your club'}
              </div>
              {view.saved && (
                <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                  Their tracker shows <ApplicationBadge status={view.studentStatus} />
                </div>
              )}
            </div>
          </div>
          <div className="flex items-start gap-3 rounded-[var(--c3-style-border-radius-4)] border border-border bg-card p-3">
            <CalendarCheck className="mt-0.5 size-4 shrink-0 text-[var(--wv-blue-mid)]" aria-hidden />
            <div className="min-w-0">
              <div className="text-sm font-medium text-foreground">
                {(view.rsvpCount ?? 0) === 0
                  ? 'No RSVPs to your events'
                  : `RSVP'd to ${view.rsvpCount} event${view.rsvpCount === 1 ? '' : 's'} · attended ${view.attendedCount ?? 0}`}
              </div>
              {(view.rsvpEvents ?? []).length > 0 && (
                <ul className="mt-1 flex flex-col gap-0.5 text-xs text-muted-foreground">
                  {(view.rsvpEvents ?? []).map((e) => (
                    <li key={e}>{e}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
        {!view.openToAllClubs && (
          <p className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <EyeOff className="size-3.5" aria-hidden />
            {firstName} hides their profile from clubs they haven&apos;t interacted with.
          </p>
        )}
      </section>

      {/* Pipeline */}
      <section className="flex flex-col gap-3 rounded-[var(--c3-style-border-radius-6)] border border-border bg-card p-4">
        <SectionTitle>Your pipeline</SectionTitle>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Pipeline stage">
          {steps.map((s) => {
            const active = s.key === step.key;
            const isRound = s.stage === 'Interviewing';
            return (
              <button
                key={s.key}
                type="button"
                aria-pressed={active}
                disabled={savingKey !== null}
                onClick={() => moveTo(s)}
                className={cn(
                  'rounded-[var(--c3-style-border-radius-4)] border px-3 py-1.5 text-c3-regular-label-l2 transition-colors disabled:opacity-60',
                  active
                    ? s.stage === 'Rejected'
                      ? 'border-[var(--c3-style-basic-border-danger)] bg-[var(--c3-style-basic-bg-danger)] text-[var(--c3-style-basic-fg-danger)]'
                      : 'border-[var(--wv-blue)] bg-[var(--wv-blue)] text-[var(--c3-style-basic-fg-inverse)]'
                    : isRound
                      ? 'border-dashed border-[var(--wv-blue-mid)] bg-[var(--wv-blue-soft)] text-foreground hover:bg-muted'
                      : 'border-border bg-card text-foreground hover:bg-muted',
                )}
              >
                {savingKey === s.key ? 'Saving…' : s.label}
              </button>
            );
          })}
        </div>
        <p className="text-xs text-muted-foreground">
          Dashed steps are your interview rounds; students see all of them as <strong>Interviewing</strong>. Rename
          rounds on your club profile.
        </p>

        <div className="flex flex-col gap-3 rounded-[var(--c3-style-border-radius-4)] bg-[var(--wv-blue-soft)] p-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 flex-col gap-1 text-sm">
            <span className="flex flex-wrap items-center gap-1.5 text-foreground">
              {firstName}&apos;s tracker shows
              {view.studentStatus ? (
                <ApplicationBadge status={view.studentStatus} />
              ) : (
                <Badge size="sm" variant="outline" appearance="secondary">
                  Not saved
                </Badge>
              )}
            </span>
            <span className="text-xs text-muted-foreground">
              {target === null
                ? `${step.label} stays private to your club. Students only see Applied and later.`
                : inSync
                  ? `Up to date. Pushed ${candidate?.pushedStatus} on ${formatDate(candidate?.pushedAt)}.`
                  : `Your stage shows to ${firstName} as ${target}. Nothing changes on their side until you push it.`}
            </span>
          </div>
          <Button
            variant="solid"
            appearance="accent"
            leadingIcon={<Send />}
            loading={pushing}
            disabled={target === null || inSync || !candidate}
            onClick={push}
            className="shrink-0"
          >
            {target ? `Show "${target}" to ${firstName}` : 'Push to student'}
          </Button>
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor="cand-notes" className="text-xs font-medium text-muted-foreground">
            Recruiter notes (private to your club)
          </label>
          <Textarea
            id="cand-notes"
            rows={3}
            value={notes}
            placeholder="Impressions from coffee chats, interview feedback, follow-ups…"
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

      {/* About */}
      <section className="flex flex-col gap-2">
        <SectionTitle>About {firstName}</SectionTitle>
        <p className="text-sm leading-relaxed text-foreground">{student.bio || 'No bio yet.'}</p>
      </section>

      <section className="flex flex-col gap-2">
        <SectionTitle>Interests</SectionTitle>
        <div className="flex flex-wrap gap-1">
          {(student.interests ?? []).length === 0 && (
            <span className="text-sm text-muted-foreground">None listed.</span>
          )}
          {(student.interests ?? []).map((i) =>
            matched.has(i.toLowerCase()) ? (
              <span
                key={i}
                className="inline-flex items-center rounded-[var(--c3-style-border-radius-4)] border border-[var(--wv-maize)] bg-[var(--wv-maize-soft)] px-1.5 py-0.5 text-c3-regular-label-l3 text-[var(--wv-maize-ink)]"
              >
                {i}
              </span>
            ) : (
              <Badge key={i} size="sm" shape="rounded" variant="soft" appearance="secondary">
                {i}
              </Badge>
            ),
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          Interests that match your club&apos;s tags are highlighted in maize.
        </p>
      </section>
    </div>
  );
}
