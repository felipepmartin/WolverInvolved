/*
 * The Ask Maizy chat panel, for students and for club recruiters. Shows the owner's latest conversation with Maizy,
 * suggested prompts, the changes she made with links to where they show up, and links to the clubs (student chat) or
 * candidates (recruiter chat) she mentions. Changes Maizy makes refresh the rest of the app.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ArrowUp, Check, ExternalLink, Mail, RotateCcw, SquarePen, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useErrorBoundary } from '@/components/ErrorBoundary/ErrorBoundary';
import { useRecruiter } from '@/contexts/recruiter-context';
import { useStudent } from '@/contexts/student-context';
import { Club, MaizyChange, MaizyChat, MaizyMessage, MaizyOutreachDraft } from '@/Interfaces';
import {
  ConnectionLostError,
  MaizyOwner,
  createMaizyChat,
  fetchClubs,
  fetchLatestMaizyChat,
  fetchMaizyMessages,
  fetchStudentNames,
  sendMaizyMessage,
} from '@/lib/api';
import { outreachPathForDraft } from '@/lib/maizyDraft';
import MaizyAvatar from './MaizyAvatar';

export type MaizyMode = 'student' | 'recruiter';

const STUDENT_SUGGESTIONS = [
  'Which clubs fit me best?',
  'I want something hands-on where I can build things',
  'What recruiting deadlines are coming up?',
  'Help me plan which events to go to this month',
];

const RECRUITER_SUGGESTIONS = [
  'Who are our strongest interested candidates?',
  'Who RSVP’d to our next event?',
  'Draft an announcement for our next event',
  'Tighten up our club description',
];

const MAX_INPUT = 2000;

const RECOVERY_POLLS_MS = [3000, 6000, 10000, 15000];

/**
 * After a dropped connection, polls the chat until Maizy's reply to `text` is saved. Returns the chat's messages, or
 * null when no reply shows up.
 */
async function recoverReply(chatId: string, text: string): Promise<MaizyMessage[] | null> {
  for (const delay of RECOVERY_POLLS_MS) {
    await new Promise<void>((resolve) => window.setTimeout(resolve, delay));
    try {
      const rows = await fetchMaizyMessages(chatId);
      const lastUser = [...rows].reverse().findIndex((m) => m.role === 'User');
      if (lastUser > 0 && rows[rows.length - 1 - lastUser].content === text) return rows;
    } catch {
      // Still offline; keep waiting until the last poll.
    }
  }
  return null;
}

/** Where a change Maizy made is visible, as a link label and app path. */
function changeLink(change: MaizyChange): { label: string; path: string } | null {
  const club = change.clubId ? encodeURIComponent(change.clubId) : null;
  const event = change.eventId ? encodeURIComponent(change.eventId) : null;
  switch (change.kind) {
    case 'Tracker Updated':
      return club
        ? { label: 'View in tracker', path: `/tracker?club=${club}` }
        : { label: 'View tracker', path: '/tracker' };
    case 'Tracker Removed':
      return club ? { label: 'View club', path: `/clubs?club=${club}` } : null;
    case 'Event Attendance':
      if (event) return { label: 'View on calendar', path: `/calendar?event=${event}` };
      return club ? { label: 'View club', path: `/clubs?club=${club}` } : null;
    case 'Profile Interests':
      return { label: 'View profile', path: '/profile?section=interests' };
    case 'Club Profile':
      return { label: 'View profile', path: '/recruiter/profile' };
    case 'Club Event':
      return event
        ? { label: 'View on calendar', path: `/recruiter/calendar?event=${event}` }
        : { label: 'View calendar', path: '/recruiter/calendar' };
    case 'Candidate':
      return change.studentId
        ? { label: 'View candidate', path: `/recruiter/candidates?student=${encodeURIComponent(change.studentId)}` }
        : { label: 'View candidates', path: '/recruiter/candidates' };
    default:
      return null;
  }
}

/** "Interested students · 8 recipients, 8 by email" for a draft card. */
function draftReach(d: MaizyOutreachDraft): string {
  const who = d.audience ?? 'Interested';
  if (d.recipientCount == null) return who;
  const n = `${d.recipientCount} student${d.recipientCount === 1 ? '' : 's'}`;
  return `${who} · ${n}${d.emailCount ? `, ${d.emailCount} by email` : ''}`;
}

/** Markdown with the app's typography (no Tailwind typography plugin in this template). */
function MaizyMarkdown({ text }: { text: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        p: ({ children }) => <p className="mb-2 last:mb-0">{children}</p>,
        ul: ({ children }) => <ul className="mb-2 ml-4 list-disc space-y-1 last:mb-0">{children}</ul>,
        ol: ({ children }) => <ol className="mb-2 ml-4 list-decimal space-y-1 last:mb-0">{children}</ol>,
        strong: ({ children }) => <strong className="font-semibold text-[var(--wv-blue)]">{children}</strong>,
        a: ({ href, children }) => (
          <a href={href} target="_blank" rel="noreferrer" className="text-[var(--wv-blue-mid)] underline">
            {children}
          </a>
        ),
      }}
    >
      {text}
    </ReactMarkdown>
  );
}

const LINK_CHIP =
  'inline-flex items-center gap-1 rounded-[var(--c3-style-border-radius-4)] border border-[var(--wv-blue-mid)] bg-card px-2 py-0.5 text-xs text-[var(--wv-blue-mid)] hover:bg-[var(--wv-blue-soft)]';

/** A message Maizy drafted: subject, body, who it would reach, and a button to open it on the Outreach page. */
function DraftCard({ draft, onOpen }: { draft: MaizyOutreachDraft; onOpen: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const long = draft.body.length > 280;
  return (
    <div className="flex flex-col gap-2 rounded-[var(--c3-style-border-radius-6)] border border-[var(--wv-maize)] bg-card p-3 text-xs">
      <div className="flex items-center gap-1.5 text-[var(--wv-maize-ink)]">
        <Mail className="size-3.5 shrink-0" aria-hidden />
        <span className="font-semibold">Draft · {draft.messageKind}</span>
        <span className="ml-auto text-muted-foreground">Not sent</span>
      </div>
      <div className="text-sm font-semibold text-foreground">{draft.subject}</div>
      <div
        className={`whitespace-pre-wrap text-foreground ${long && !expanded ? 'max-h-28 overflow-hidden [mask-image:linear-gradient(to_bottom,black_60%,transparent)]' : ''}`}
      >
        {draft.body}
      </div>
      {long && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="self-start text-[var(--wv-blue-mid)] underline"
        >
          {expanded ? 'Show less' : 'Show full draft'}
        </button>
      )}
      <div className="text-muted-foreground">{draftReach(draft)}</div>
      <Button size="sm" variant="solid" appearance="accent" className="self-start" onClick={onOpen}>
        Open in Outreach to review and send
      </Button>
    </div>
  );
}

interface MaizyChatPanelProps {
  mode: MaizyMode;
  onClose: () => void;
}

export default function MaizyChatPanel({ mode, onClose }: MaizyChatPanelProps) {
  const navigate = useNavigate();
  const { reportError } = useErrorBoundary();
  const { student, applicationByClub, refreshApplications, refreshAttendance, refreshStudents } = useStudent();
  const { club, applyChanges } = useRecruiter();
  const recruiter = mode === 'recruiter';

  const [chat, setChat] = useState<MaizyChat | null>(null);
  const [messages, setMessages] = useState<MaizyMessage[]>([]);
  const [clubs, setClubs] = useState<Club[]>([]);
  const [studentNames, setStudentNames] = useState<Map<string, string>>(new Map());
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failedText, setFailedText] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const clubById = useMemo(() => new Map(clubs.map((c) => [c.id, c])), [clubs]);

  // The chat's owner, keyed on the id rather than the student / club object, which is replaced whenever it is
  // refetched (e.g. after Maizy edits the student's interests or the club profile).
  const ownerId = recruiter ? club?.id : student?.id;
  const owner = useMemo<MaizyOwner | null>(
    () => (ownerId ? (recruiter ? { clubId: ownerId } : { studentId: ownerId }) : null),
    [ownerId, recruiter],
  );

  /** Looks up names for candidate links the messages mention that aren't known yet. */
  const loadNames = useCallback(
    async (rows: MaizyMessage[]) => {
      const ids = rows.flatMap((m) => m.studentIds ?? []).filter((id) => !studentNames.has(id));
      if (ids.length === 0) return;
      const found = await fetchStudentNames(ids);
      setStudentNames((prev) => new Map([...prev, ...found]));
    },
    [studentNames],
  );

  // Load the owner's latest chat when the panel opens or the demo student / club changes.
  useEffect(() => {
    let cancelled = false;
    if (!owner) return undefined;
    setLoading(true);
    setError(null);
    setMessages([]);
    setChat(null);
    Promise.all([fetchLatestMaizyChat(owner), recruiter ? Promise.resolve<Club[]>([]) : fetchClubs()])
      .then(async ([latest, allClubs]) => {
        if (cancelled) return;
        setClubs(allClubs);
        if (latest) {
          const rows = await fetchMaizyMessages(latest.id);
          const names = recruiter ? await fetchStudentNames(rows.flatMap((m) => m.studentIds ?? [])) : new Map();
          if (!cancelled) {
            setChat(latest);
            setMessages(rows);
            setStudentNames(names);
          }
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
  }, [owner, recruiter, reportError]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, sending]);

  useEffect(() => {
    if (!loading) inputRef.current?.focus();
  }, [loading]);

  /** Reloads everything Maizy may have changed (used when we can't tell, after a dropped connection). */
  const refreshEverything = useCallback(
    () =>
      recruiter
        ? applyChanges({ club: true, events: true, candidates: true })
        : Promise.all([refreshApplications(), refreshAttendance(), refreshStudents()]).then(() => undefined),
    [recruiter, applyChanges, refreshApplications, refreshAttendance, refreshStudents],
  );

  const send = useCallback(
    async (raw: string) => {
      const text = raw.trim();
      if (!text || !owner || sending) return;
      setSending(true);
      setError(null);
      setFailedText(null);
      setInput('');
      const optimistic: MaizyMessage = {
        id: `pending-${Date.now()}`,
        sequence: Number.MAX_SAFE_INTEGER,
        role: 'User',
        content: text,
      };
      setMessages((m) => [...m, optimistic]);
      let activeId: string | null = chat?.id ?? null;
      try {
        const active = chat ?? (await createMaizyChat(owner));
        activeId = active.id;
        if (!chat) setChat(active);
        const reply = await sendMaizyMessage(active.id, text);
        setMessages((m) => [...m.filter((x) => x.id !== optimistic.id), ...reply.messages]);
        if (recruiter) {
          await Promise.all([
            loadNames(reply.messages),
            applyChanges({
              club: reply.clubChanged,
              events: reply.eventsChanged,
              candidates: reply.candidatesChanged,
            }),
          ]);
        } else {
          const refreshes: Promise<void>[] = [];
          if (reply.trackerChanged) refreshes.push(refreshApplications(), refreshAttendance());
          if (reply.profileChanged) refreshes.push(refreshStudents());
          await Promise.all(refreshes);
        }
      } catch (err) {
        // The connection can drop while Maizy is still working; the server keeps going and saves her reply.
        // Wait for it and show it instead of an error.
        if (err instanceof ConnectionLostError && err.mayHaveSent && activeId) {
          const recovered = await recoverReply(activeId, text);
          if (recovered) {
            setMessages(recovered);
            await Promise.all([refreshEverything(), recruiter ? loadNames(recovered) : undefined]).catch(reportError);
            return;
          }
        }
        setMessages((m) => m.filter((x) => x.id !== optimistic.id));
        setError(err instanceof Error ? err.message : String(err));
        setFailedText(text);
        reportError(err);
      } finally {
        setSending(false);
      }
    },
    [
      chat,
      owner,
      sending,
      recruiter,
      loadNames,
      applyChanges,
      refreshApplications,
      refreshAttendance,
      refreshStudents,
      refreshEverything,
      reportError,
    ],
  );

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void send(input);
    }
  };

  const newChat = () => {
    setChat(null);
    setMessages([]);
    setError(null);
    setFailedText(null);
    inputRef.current?.focus();
  };

  // `at` makes every click a new URL, so the same link can be opened twice.
  const openLink = (path: string) => navigate(`${path}${path.includes('?') ? '&' : '?'}at=${Date.now()}`);

  const openClub = (clubId: string) =>
    openLink(`${applicationByClub.has(clubId) ? '/tracker' : '/clubs'}?club=${encodeURIComponent(clubId)}`);

  const openCandidate = (studentId: string) =>
    openLink(`/recruiter/candidates?student=${encodeURIComponent(studentId)}`);

  const openDraft = (draft: MaizyOutreachDraft) => {
    if (club) openLink(outreachPathForDraft(club.id, draft));
  };

  const firstName = student?.name?.split(' ')[0] ?? 'there';
  const suggestions = recruiter ? RECRUITER_SUGGESTIONS : STUDENT_SUGGESTIONS;

  return (
    <aside
      aria-label="Ask Maizy"
      className="fixed bottom-0 right-0 top-[50px] z-40 flex w-full flex-col border-l border-border bg-card shadow-[var(--c3-style-shadow-default-lg)] sm:w-[420px] c3-page-content-enter"
    >
      {/* Header */}
      <div className="flex items-center gap-3 border-b border-border bg-[var(--wv-maize-soft)] px-4 py-3">
        <MaizyAvatar className="size-10" />
        <div className="min-w-0 flex-1">
          <div className="text-base font-semibold text-[var(--wv-blue)]">Maizy</div>
          <div className="truncate text-xs text-[var(--wv-maize-ink)]">
            {recruiter
              ? `Recruiting assistant for ${club?.name ?? 'your club'} · AI`
              : 'Your WolverInvolved guide · AI'}
          </div>
        </div>
        <Button
          size="icon-sm"
          variant="ghost"
          appearance="secondary"
          aria-label="New chat"
          title="New chat"
          onClick={newChat}
          disabled={sending || messages.length === 0}
        >
          <SquarePen />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          appearance="secondary"
          aria-label="Close Maizy"
          title="Close"
          onClick={onClose}
        >
          <X />
        </Button>
      </div>

      {/* Messages */}
      <div ref={scrollRef} className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4">
        {loading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner size="sm" /> Loading your chat…
          </div>
        ) : (
          <>
            {messages.length === 0 && (
              <div className="flex flex-col gap-3">
                <div className="flex items-start gap-2">
                  <MaizyAvatar className="mt-0.5 size-7" />
                  <div className="rounded-[var(--c3-style-border-radius-8)] rounded-tl-none bg-muted px-3 py-2 text-sm text-foreground">
                    {recruiter ? (
                      <>
                        <p className="mb-2">
                          Hi! I&apos;m Maizy, your recruiting assistant for {club?.name ?? 'your club'}.
                        </p>
                        <p className="mb-2">
                          I can update your club profile, draft outreach, add events to your calendar, and help you find
                          and manage candidates.
                        </p>
                        <p>
                          I&apos;ll check with you before saving profile edits, moving candidates, or notifying
                          students, and I never send messages myself.
                        </p>
                      </>
                    ) : (
                      <>
                        <p className="mb-2">
                          Hey {firstName}! I&apos;m Maizy, a junior here at Michigan and your guide to getting involved
                          on campus. Go Blue!
                        </p>
                        <p>
                          Tell me what you&apos;re looking for, and I&apos;ll find clubs that fit, explain why, and keep
                          your tracker up to date.
                        </p>
                      </>
                    )}
                  </div>
                </div>
                <div className="flex flex-col gap-1.5 pl-9">
                  {suggestions.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => void send(s)}
                      disabled={sending}
                      className="rounded-[var(--c3-style-border-radius-6)] border border-[var(--wv-maize)] bg-card px-3 py-1.5 text-left text-sm text-foreground transition-colors hover:bg-[var(--wv-maize-soft)]"
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((m) => {
              if (m.role === 'User') {
                return (
                  <div key={m.id} className="flex justify-end">
                    <div className="max-w-[85%] whitespace-pre-wrap rounded-[var(--c3-style-border-radius-8)] rounded-tr-none bg-[var(--wv-blue)] px-3 py-2 text-sm text-[var(--c3-style-basic-fg-inverse)]">
                      {m.content}
                    </div>
                  </div>
                );
              }
              const changes = m.changes ?? [];
              const drafts = changes.filter((c) => c.kind === 'Outreach Draft' && c.outreach);
              const done = changes.filter((c) => c.kind !== 'Outreach Draft');
              const clubChips = (m.clubIds ?? []).filter((id) => clubById.has(id));
              const studentChips = (m.studentIds ?? []).filter((id) => studentNames.has(id));
              return (
                <div key={m.id} className="flex items-start gap-2">
                  <MaizyAvatar className="mt-0.5 size-7" />
                  <div className="flex min-w-0 max-w-[88%] flex-col gap-2">
                    <div className="rounded-[var(--c3-style-border-radius-8)] rounded-tl-none bg-muted px-3 py-2 text-sm leading-relaxed text-foreground">
                      <MaizyMarkdown text={m.content ?? ''} />
                    </div>
                    {drafts.map((c, i) => (
                      <DraftCard
                        key={`draft-${i}`}
                        draft={c.outreach as MaizyOutreachDraft}
                        onOpen={() => openDraft(c.outreach as MaizyOutreachDraft)}
                      />
                    ))}
                    {done.length > 0 && (
                      <ul className="flex flex-col gap-1" aria-label="What Maizy changed">
                        {done.map((c, i) => {
                          const link = changeLink(c);
                          return (
                            <li
                              key={`${c.summary}-${i}`}
                              className="flex items-center gap-1.5 rounded-[var(--c3-style-border-radius-4)] border border-[var(--c3-style-basic-border-success)] bg-[var(--c3-style-basic-bg-success)] px-2 py-1 text-xs text-[var(--c3-style-basic-fg-success)]"
                            >
                              <Check className="size-3.5 shrink-0" aria-hidden />
                              <span className="min-w-0 flex-1">{c.summary}</span>
                              {link && (
                                <button
                                  type="button"
                                  onClick={() => openLink(link.path)}
                                  className="inline-flex shrink-0 items-center gap-1 rounded-[var(--c3-style-border-radius-4)] border border-[var(--wv-blue-mid)] bg-card px-1.5 py-0.5 text-[11px] text-[var(--wv-blue-mid)] hover:bg-[var(--wv-blue-soft)]"
                                >
                                  {link.label}
                                  <ExternalLink className="size-3" aria-hidden />
                                </button>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    {clubChips.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {clubChips.map((id) => (
                          <button key={id} type="button" onClick={() => openClub(id)} className={LINK_CHIP}>
                            {clubById.get(id)?.name}
                            <ExternalLink className="size-3" aria-hidden />
                          </button>
                        ))}
                      </div>
                    )}
                    {studentChips.length > 0 && (
                      <div className="flex flex-wrap gap-1.5" aria-label="Candidates Maizy mentioned">
                        {studentChips.map((id) => (
                          <button key={id} type="button" onClick={() => openCandidate(id)} className={LINK_CHIP}>
                            {studentNames.get(id)}
                            <ExternalLink className="size-3" aria-hidden />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {sending && (
              <div className="flex items-center gap-2" aria-live="polite">
                <MaizyAvatar className="size-7" />
                <div className="flex items-center gap-2 rounded-[var(--c3-style-border-radius-8)] rounded-tl-none bg-muted px-3 py-2 text-sm text-muted-foreground">
                  <Spinner size="sm" /> Maizy is looking into it…
                </div>
              </div>
            )}

            {error && (
              <div className="flex flex-col gap-2 rounded-[var(--c3-style-border-radius-6)] border border-[var(--c3-style-basic-border-danger)] bg-[var(--c3-style-basic-bg-danger)] p-3 text-sm text-[var(--c3-style-basic-fg-danger)]">
                <span>Maizy couldn&apos;t reply: {error}</span>
                {failedText && (
                  <Button
                    size="sm"
                    variant="outline"
                    appearance="danger"
                    leadingIcon={<RotateCcw />}
                    className="self-start"
                    onClick={() => void send(failedText)}
                  >
                    Try again
                  </Button>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Composer */}
      <div className="border-t border-border p-3">
        <div className="flex items-end gap-2 rounded-[var(--c3-style-border-radius-8)] border border-input bg-background p-2 focus-within:border-[var(--wv-blue-mid)]">
          <label htmlFor="maizy-input" className="sr-only">
            Message Maizy
          </label>
          <textarea
            id="maizy-input"
            ref={inputRef}
            rows={1}
            value={input}
            maxLength={MAX_INPUT}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={recruiter ? 'Ask Maizy about candidates, events, outreach…' : 'Ask Maizy about clubs…'}
            disabled={!owner || loading}
            className="max-h-32 min-h-[24px] flex-1 resize-none bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
          <Button
            size="icon-sm"
            variant="solid"
            appearance="accent"
            aria-label="Send"
            loading={sending}
            disabled={!input.trim() || !owner || loading}
            onClick={() => void send(input)}
            className="shrink-0"
          >
            <ArrowUp />
          </Button>
        </div>
        <p className="mt-1.5 text-center text-[11px] text-muted-foreground">
          {recruiter
            ? 'Maizy is AI and can make mistakes. Review drafts and changes before students see them.'
            : 'Maizy is AI and can make mistakes. Check club details before you apply.'}
        </p>
      </div>
    </aside>
  );
}
