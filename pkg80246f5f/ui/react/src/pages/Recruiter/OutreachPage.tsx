/*
 * Recruiter Outreach: the club's message templates (starters for each kind, editable, plus custom ones), an AI writer
 * that follows the recruiter's own prompt, and a sender that picks an audience, previews every student's version, and
 * sends to notifications and (when students allow it) email. The Sent tab lists everything the club has sent.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode, SyntheticEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CopyPlus, FilePlus2, Mail, MessageSquareText, Save, Send, Sparkles, Trash2, Wand2 } from 'lucide-react';

import { Alert, AlertContent, AlertDescription, AlertIcon } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox } from '@/components/ui/combobox';
import { Input } from '@/components/ui/input';
import { MultiSelect } from '@/components/ui/multi-select';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useErrorBoundary } from '@/components/ErrorBoundary/ErrorBoundary';
import { SectionTitle } from '@/components/clubs/ClubBits';
import MasterDetail, { EmptyPanel } from '@/components/clubs/MasterDetail';
import OutreachPreviewModal from '@/components/recruiter/OutreachPreviewModal';
import { useRecruiter } from '@/contexts/recruiter-context';
import {
  CandidateView,
  ClubContact,
  ClubEvent,
  OUTREACH_KINDS,
  OutreachAudience,
  OutreachKind,
  OutreachMessage,
  OutreachPreview,
  OutreachSpec,
  OutreachTemplate,
  OutreachTone,
} from '@/Interfaces';
import {
  draftOutreach,
  fetchCandidatePool,
  fetchClubContacts,
  fetchClubEvents,
  fetchOutreachMessages,
  fetchOutreachTemplates,
  previewOutreach,
  removeOutreachTemplate,
  saveOutreachTemplate,
  sendOutreach,
} from '@/lib/api';
import { formatDate, formatShortDate, formatTime, isPast } from '@/lib/format';
import { readMaizyDraft } from '@/lib/maizyDraft';
import { pipelineSteps, stepKey } from '@/lib/pipeline';
import { cn } from '@/lib/utils';

type ListTab = 'templates' | 'sent';

interface Draft {
  templateId?: string;
  name: string;
  kind: OutreachKind;
  subject: string;
  body: string;
}

const PLACEHOLDERS: { key: string; label: string }[] = [
  { key: 'studentFirstName', label: 'First name' },
  { key: 'clubName', label: 'Club name' },
  { key: 'eventName', label: 'Event' },
  { key: 'eventTime', label: 'Event time' },
  { key: 'eventLocation', label: 'Event location' },
  { key: 'eventDescription', label: 'Event details' },
  { key: 'applicationDeadline', label: 'Deadline' },
  { key: 'applicationLink', label: 'Application link' },
  { key: 'roundName', label: 'Round name' },
  { key: 'matchReasons', label: 'Why they match' },
  { key: 'senderName', label: 'Sender name' },
  { key: 'senderEmail', label: 'Sender email' },
];

const AUDIENCES: { value: OutreachAudience; label: string }[] = [
  { value: 'Interested', label: 'All interested students (saved or RSVP’d)' },
  { value: 'Saved', label: 'Students who saved the club' },
  { value: 'Event RSVPs', label: 'RSVPs for an event' },
  { value: 'Pipeline Stage', label: 'A stage of your pipeline' },
  { value: 'Selected Students', label: 'Specific students' },
];

const TONES: OutreachTone[] = ['Friendly', 'Professional', 'Excited'];

const defaultAudience = (kind: OutreachKind): OutreachAudience => {
  switch (kind) {
    case 'Application Round':
      return 'Pipeline Stage';
    case 'Profile Match':
      return 'Selected Students';
    default:
      return 'Interested';
  }
};

const uses = (d: Draft, key: string): boolean => d.subject.includes(`{${key}}`) || d.body.includes(`{${key}}`);

const EMPTY_DRAFT: Draft = { name: 'New message', kind: 'General', subject: '', body: '' };

function Field({
  id,
  label,
  children,
  className,
}: {
  id: string;
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      {children}
    </div>
  );
}

export default function OutreachPage() {
  const { reportError } = useErrorBoundary();
  const { club, loading: clubsLoading, eventsRevision } = useRecruiter();
  const [searchParams] = useSearchParams();

  const [tab, setTab] = useState<ListTab>('templates');
  const [templates, setTemplates] = useState<OutreachTemplate[]>([]);
  const [messages, setMessages] = useState<OutreachMessage[]>([]);
  const [events, setEvents] = useState<ClubEvent[]>([]);
  const [contacts, setContacts] = useState<ClubContact[]>([]);
  const [pool, setPool] = useState<CandidateView[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState<Draft | null>(null);
  const [sentId, setSentId] = useState<string | null>(null);
  const [savingTemplate, setSavingTemplate] = useState(false);

  // Context and audience
  const [eventId, setEventId] = useState<string | null>(null);
  const [roundNo, setRoundNo] = useState<number | null>(null);
  const [audience, setAudience] = useState<OutreachAudience>('Interested');
  const [stageKey, setStageKey] = useState<string>('Interviewing:1');
  const [studentIds, setStudentIds] = useState<string[]>([]);
  const [senderId, setSenderId] = useState<string>('');
  const [sendEmail, setSendEmail] = useState(true);
  const [aiPersonalize, setAiPersonalize] = useState(true);

  // AI writer
  const [prompt, setPrompt] = useState('');
  const [tone, setTone] = useState<OutreachTone>('Friendly');
  const [generating, setGenerating] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  // Preview and send
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<OutreachPreview | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Where the cursor was in the subject or body, so placeholder chips insert there.
  const cursor = useRef<{ field: 'subject' | 'body'; pos: number }>({ field: 'body', pos: -1 });

  const startDraft = useCallback((d: Draft, opts?: { audience?: OutreachAudience }) => {
    setDraft(d);
    setSaved(d.templateId ? d : null);
    setSentId(null);
    setAudience(opts?.audience ?? defaultAudience(d.kind));
    setPreview(null);
    setNotice(null);
    setAiError(null);
    cursor.current = { field: 'body', pos: -1 };
  }, []);

  const fromTemplate = (t: OutreachTemplate): Draft => ({
    templateId: t.id,
    name: t.name,
    kind: t.templateKind,
    subject: t.subject,
    body: t.body,
  });

  // Load everything for the club, then apply any deep link (?kind, ?event, ?audience, ?students, ?template).
  useEffect(() => {
    let cancelled = false;
    if (!club) return undefined;
    setLoading(true);
    setLoadError(null);
    setPool(null);
    Promise.all([
      fetchOutreachTemplates(club.id),
      fetchOutreachMessages(club.id),
      fetchClubEvents(club.id),
      fetchClubContacts(club.id),
    ])
      .then(([t, m, e, c]) => {
        if (cancelled) return;
        setTemplates(t);
        setMessages(m);
        setEvents(e);
        setContacts(c);
        const maizyKey = searchParams.get('maizyDraft');
        const fromMaizy = maizyKey ? readMaizyDraft(maizyKey, club.id) : null;
        if (fromMaizy) {
          startDraft(
            { name: 'Draft from Maizy', kind: fromMaizy.messageKind, subject: fromMaizy.subject, body: fromMaizy.body },
            { audience: fromMaizy.audience },
          );
          setEventId(fromMaizy.eventId ?? e.find((ev) => !ev.cancelled && !isPast(ev.startTime))?.id ?? null);
          setStudentIds(fromMaizy.studentIds ?? []);
          if (fromMaizy.stage) setStageKey(stepKey(fromMaizy.stage, fromMaizy.interviewRound));
          setRoundNo(null);
          setSenderId('');
          setNotice('Maizy’s draft is loaded. Nothing has been sent: preview it, then send when it looks right.');
          return;
        }
        const kind = searchParams.get('kind') as OutreachKind | null;
        const templateParam = searchParams.get('template');
        const linkedEvent = searchParams.get('event');
        const linkedStudents = (searchParams.get('students') ?? '').split(',').filter(Boolean);
        const linkedAudience = searchParams.get('audience') as OutreachAudience | null;
        const tmpl =
          t.find((x) => x.id === templateParam) ?? (kind ? t.find((x) => x.templateKind === kind) : undefined) ?? t[0];
        if (tmpl) {
          startDraft(fromTemplate(tmpl), {
            audience: linkedAudience ?? (linkedEvent && kind === 'Event Announcement' ? 'Interested' : undefined),
          });
        } else {
          startDraft({ ...EMPTY_DRAFT, kind: kind ?? 'General' });
        }
        setEventId(linkedEvent ?? e.find((ev) => !ev.cancelled && !isPast(ev.startTime))?.id ?? null);
        setStudentIds(linkedStudents);
        setSenderId('');
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : String(err));
        reportError(err);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // Deep links apply when the page (or club) loads; later param changes come from the same page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [club?.id, searchParams.toString(), reportError, startDraft]);

  // Keep the event picker current when Maizy creates or changes an event while this page is open.
  const firstEventsRevision = useRef(eventsRevision);
  useEffect(() => {
    let cancelled = false;
    if (!club || eventsRevision === firstEventsRevision.current) return undefined;
    fetchClubEvents(club.id)
      .then((rows) => {
        if (!cancelled) setEvents(rows);
      })
      .catch((err: unknown) => {
        if (!cancelled) reportError(err);
      });
    return () => {
      cancelled = true;
    };
    // Only Maizy's event changes trigger this; switching clubs reloads everything above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventsRevision]);

  // Students for "Specific students": everyone the club can see, loaded on first use.
  useEffect(() => {
    let cancelled = false;
    if (!club || audience !== 'Selected Students' || pool) return undefined;
    fetchCandidatePool(club.id, 'all')
      .then((rows) => {
        if (!cancelled) setPool(rows);
      })
      .catch((err: unknown) => {
        if (!cancelled) reportError(err);
      });
    return () => {
      cancelled = true;
    };
  }, [club, audience, pool, reportError]);

  const steps = useMemo(() => pipelineSteps(club?.interviewRounds), [club?.interviewRounds]);
  const rounds = useMemo(() => steps.filter((s) => s.stage === 'Interviewing'), [steps]);
  const upcomingEvents = useMemo(() => events.filter((e) => !e.cancelled), [events]);

  if (clubsLoading) return <div className="p-6 text-sm text-muted-foreground">Loading club…</div>;
  if (!club) return <div className="p-6 text-sm text-muted-foreground">No club found.</div>;

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => (d ? { ...d, [key]: value } : d));
  const templateDirty = Boolean(draft && saved && JSON.stringify(draft) !== JSON.stringify(saved));
  // The event matters for event messages, the event-RSVP audience, and drafts that use event placeholders.
  const eventRelevant =
    draft !== null &&
    (draft.kind === 'Event Announcement' ||
      audience === 'Event RSVPs' ||
      /\{event[A-Za-z]*\}/.test(draft.subject + draft.body));
  const selectedEvent = eventRelevant ? events.find((e) => e.id === eventId) : undefined;
  const stageStep = steps.find((s) => s.key === stageKey) ?? steps[0];
  const roundForMessage =
    roundNo ??
    (audience === 'Pipeline Stage' && stageStep.stage === 'Interviewing' ? stageStep.interviewRound : undefined);

  const insertPlaceholder = (key: string) => {
    if (!draft) return;
    const token = `{${key}}`;
    const { field, pos } = cursor.current;
    const text = draft[field];
    const at = pos < 0 || pos > text.length ? text.length : pos;
    set(field, text.slice(0, at) + token + text.slice(at));
    cursor.current = { field, pos: at + token.length };
  };

  const trackCursor = (field: 'subject' | 'body') => (e: SyntheticEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    cursor.current = { field, pos: e.currentTarget.selectionStart ?? -1 };
  };

  const runAi = async (revise: boolean) => {
    if (!draft) return;
    setGenerating(true);
    setAiError(null);
    try {
      const res = await draftOutreach(club.id, {
        messageKind: draft.kind,
        prompt,
        tone,
        event: selectedEvent ? { id: selectedEvent.id } : undefined,
        roundName: roundForMessage ? rounds[roundForMessage - 1]?.label : undefined,
        currentSubject: revise ? draft.subject : undefined,
        currentBody: revise ? draft.body : undefined,
      });
      setDraft((d) => (d ? { ...d, subject: res.subject || d.subject, body: res.body || d.body } : d));
    } catch (err) {
      setAiError(err instanceof Error ? err.message : String(err));
      reportError(err);
    } finally {
      setGenerating(false);
    }
  };

  const reloadTemplates = async (selectId?: string) => {
    const t = await fetchOutreachTemplates(club.id);
    setTemplates(t);
    const pick = t.find((x) => x.id === selectId);
    if (pick && draft) {
      const d = { ...draft, templateId: pick.id, name: pick.name };
      setDraft(d);
      setSaved(d);
    }
  };

  const saveTemplate = async (asNew: boolean) => {
    if (!draft) return;
    if (!draft.subject.trim() || !draft.body.trim()) {
      setAiError('A template needs a subject and a message.');
      return;
    }
    setSavingTemplate(true);
    try {
      const name = asNew && draft.templateId ? `${draft.name} (copy)` : draft.name.trim() || draft.kind;
      const id = await saveOutreachTemplate(club.id, {
        id: asNew ? undefined : draft.templateId,
        name,
        templateKind: draft.kind,
        subject: draft.subject,
        body: draft.body,
      });
      setDraft({ ...draft, name });
      await reloadTemplates(id);
      setNotice(`Template "${name}" saved.`);
    } catch (err) {
      reportError(err);
    } finally {
      setSavingTemplate(false);
    }
  };

  const deleteTemplate = async () => {
    if (!draft?.templateId) return;
    try {
      await removeOutreachTemplate(draft.templateId);
      const t = await fetchOutreachTemplates(club.id);
      setTemplates(t);
      if (t[0]) startDraft(fromTemplate(t[0]));
      else startDraft(EMPTY_DRAFT);
    } catch (err) {
      reportError(err);
    }
  };

  const buildSpec = (): OutreachSpec | string => {
    if (!draft) return 'Write a message first.';
    if (!draft.subject.trim() || !draft.body.trim()) return 'Add a subject and a message.';
    const needsEvent = audience === 'Event RSVPs' || /\{event[A-Za-z]*\}/.test(draft.subject + draft.body);
    if (needsEvent && !eventId) return 'Pick the event this message is about.';
    if (audience === 'Selected Students' && studentIds.length === 0) return 'Pick at least one student.';
    return {
      messageKind: draft.kind,
      subject: draft.subject,
      body: draft.body,
      audience,
      event: eventId && needsEvent ? { id: eventId } : undefined,
      stage: audience === 'Pipeline Stage' ? stageStep.stage : undefined,
      interviewRound: roundForMessage,
      studentIds: audience === 'Selected Students' ? studentIds : undefined,
      sendEmail,
      senderContact: senderId ? { id: senderId } : undefined,
      template: draft.templateId ? { id: draft.templateId } : undefined,
      aiPersonalize: uses(draft, 'matchReasons') && aiPersonalize,
    };
  };

  const openPreview = async () => {
    const spec = buildSpec();
    if (typeof spec === 'string') {
      setSendError(spec);
      return;
    }
    setPreviewing(true);
    setSendError(null);
    try {
      setPreview(await previewOutreach(club.id, spec));
      setPreviewOpen(true);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : String(err));
      reportError(err);
    } finally {
      setPreviewing(false);
    }
  };

  const send = async () => {
    const spec = buildSpec();
    if (typeof spec === 'string' || !preview) return;
    setSending(true);
    setSendError(null);
    try {
      const msg = await sendOutreach(club.id, { ...spec, personalLines: preview.personalLines });
      setPreviewOpen(false);
      setNotice(
        `Sent to ${msg.recipientCount} student${msg.recipientCount === 1 ? '' : 's'}${
          msg.emailedCount
            ? `, ${msg.emailedCount} by email${msg.emailDelivery === 'Test Inbox' ? ' (test inbox)' : msg.emailDelivery === 'Simulate' ? ' (simulated)' : ''}`
            : ''
        }.${msg.emailError ? ` Email problem: ${msg.emailError}` : ''}`,
      );
      setMessages(await fetchOutreachMessages(club.id));
      if (spec.messageKind === 'Profile Match') setPool(null);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : String(err));
      reportError(err);
    } finally {
      setSending(false);
    }
  };

  const grouped = OUTREACH_KINDS.map((k) => ({ kind: k, items: templates.filter((t) => t.templateKind === k) })).filter(
    (g) => g.items.length > 0,
  );
  const sentMessage = messages.find((m) => m.id === sentId);

  const list = (
    <div className="flex flex-col gap-3">
      <div>
        <h1 className="text-xl font-semibold text-[var(--wv-blue)]">Outreach</h1>
        <p className="text-xs text-muted-foreground">Templates and messages to students from {club.name}</p>
      </div>
      <Tabs variant="boxed" value={tab} onValueChange={(v) => setTab(v as ListTab)}>
        <TabsList className="w-full">
          <TabsTrigger value="templates" className="flex-1">
            Templates
          </TabsTrigger>
          <TabsTrigger value="sent" className="flex-1">
            Sent ({messages.length})
          </TabsTrigger>
        </TabsList>
      </Tabs>
      {loading ? (
        <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
          <Spinner size="sm" /> Loading…
        </div>
      ) : loadError ? (
        <p className="text-sm text-[var(--c3-style-basic-fg-danger)]">Could not load outreach: {loadError}</p>
      ) : tab === 'templates' ? (
        <div className="flex flex-col gap-3">
          <Button
            variant="outline"
            appearance="accent"
            leadingIcon={<FilePlus2 />}
            onClick={() => startDraft({ ...EMPTY_DRAFT })}
          >
            New message
          </Button>
          {grouped.map((g) => (
            <div key={g.kind} className="flex flex-col gap-1.5">
              <div className="text-c3-bold-label-l3 uppercase tracking-wide text-muted-foreground">{g.kind}</div>
              {g.items.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => startDraft(fromTemplate(t))}
                  className={cn(
                    'flex flex-col rounded-[var(--c3-style-border-radius-6)] border bg-card p-2.5 text-left transition-colors hover:border-[var(--wv-blue-mid)]',
                    draft?.templateId === t.id && !sentId
                      ? 'border-[var(--wv-blue-mid)] bg-[var(--c3-style-basic-bg-selected)]'
                      : 'border-border',
                  )}
                >
                  <span className="text-sm font-medium text-foreground">{t.name}</span>
                  <span className="truncate text-xs text-muted-foreground">{t.subject}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
      ) : messages.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">Nothing sent yet.</p>
      ) : (
        <div className="flex flex-col gap-2">
          {messages.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setSentId(m.id)}
              className={cn(
                'flex flex-col gap-1 rounded-[var(--c3-style-border-radius-6)] border bg-card p-2.5 text-left hover:border-[var(--wv-blue-mid)]',
                sentId === m.id
                  ? 'border-[var(--wv-blue-mid)] bg-[var(--c3-style-basic-bg-selected)]'
                  : 'border-border',
              )}
            >
              <span className="flex items-center justify-between gap-2">
                <Badge
                  size="sm"
                  variant="soft"
                  appearance={m.messageKind === 'Event Cancellation' ? 'danger' : 'accent'}
                >
                  {m.messageKind}
                </Badge>
                <span className="text-xs text-muted-foreground">{formatShortDate(m.sentAt)}</span>
              </span>
              <span className="truncate text-sm font-medium text-foreground">{m.subject}</span>
              <span className="text-xs text-muted-foreground">
                {m.audienceLabel} · {m.recipientCount} sent
                {m.sendEmail ? ` · ${m.emailedCount ?? 0} emailed` : ''}
                {m.emailError ? ' · email failed' : ''}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );

  const sentDetail = sentMessage && (
    <div className="flex flex-col gap-4 c3-page-content-enter">
      <div className="border-b border-border pb-4">
        <Badge size="sm" variant="soft" appearance="accent">
          {sentMessage.messageKind}
        </Badge>
        <h2 className="mt-2 text-xl font-semibold text-[var(--wv-blue)]">{sentMessage.subject}</h2>
        <p className="text-sm text-muted-foreground">
          Sent {formatDate(sentMessage.sentAt)} at {formatTime(sentMessage.sentAt)} to {sentMessage.audienceLabel}
          {sentMessage.event?.name ? ` (${sentMessage.event.name})` : ''}
        </p>
      </div>
      <div className="grid grid-cols-2 gap-2 text-center sm:grid-cols-3">
        <div className="rounded-[var(--c3-style-border-radius-4)] bg-[var(--wv-blue-soft)] p-2">
          <div className="text-xl font-semibold text-[var(--wv-blue)]">{sentMessage.recipientCount ?? 0}</div>
          <div className="text-xs text-muted-foreground">Notified in app</div>
        </div>
        <div className="rounded-[var(--c3-style-border-radius-4)] bg-[var(--wv-blue-soft)] p-2">
          <div className="text-xl font-semibold text-[var(--wv-blue)]">
            {sentMessage.sendEmail ? (sentMessage.emailedCount ?? 0) : '—'}
          </div>
          <div className="text-xs text-muted-foreground">Emailed</div>
        </div>
        <div className="rounded-[var(--c3-style-border-radius-4)] bg-[var(--wv-maize-soft)] p-2">
          <div className="text-sm font-semibold text-[var(--wv-maize-ink)]">
            {sentMessage.sendEmail ? sentMessage.emailDelivery : 'In-app only'}
          </div>
          <div className="text-xs text-muted-foreground">Email mode</div>
        </div>
      </div>
      {sentMessage.emailError && (
        <p className="text-sm text-[var(--c3-style-basic-fg-danger)]">Email problem: {sentMessage.emailError}</p>
      )}
      <section className="flex flex-col gap-2">
        <SectionTitle>Message as written</SectionTitle>
        <p className="whitespace-pre-line rounded-[var(--c3-style-border-radius-6)] border border-border bg-card p-4 text-sm text-foreground">
          {sentMessage.body}
        </p>
      </section>
    </div>
  );

  const composer = draft && (
    <div className="flex flex-col gap-5 c3-page-content-enter">
      <div className="flex flex-col gap-3 border-b border-border pb-4">
        <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row">
          <Field
            id="tm-name"
            label={draft.templateId ? 'Template name' : 'Name (if saved as a template)'}
            className="flex-1"
          >
            <Input id="tm-name" value={draft.name} onChange={(e) => set('name', e.target.value)} />
          </Field>
          <Field id="tm-kind" label="Kind" className="sm:w-60">
            <Combobox
              id="tm-kind"
              options={OUTREACH_KINDS.map((k) => ({ value: k, label: k }))}
              value={draft.kind}
              onValueChange={(v) => {
                const k = (v ?? 'General') as OutreachKind;
                set('kind', k);
                setAudience(defaultAudience(k));
              }}
            />
          </Field>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          {draft.templateId && (
            <Button
              size="sm"
              variant="ghost"
              appearance="danger"
              leadingIcon={<Trash2 />}
              onClick={() => void deleteTemplate()}
            >
              Delete
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            appearance="secondary"
            leadingIcon={<CopyPlus />}
            loading={savingTemplate}
            onClick={() => void saveTemplate(true)}
          >
            Save as new template
          </Button>
          {draft.templateId && (
            <Button
              size="sm"
              variant="solid"
              appearance="accent"
              leadingIcon={<Save />}
              disabled={!templateDirty}
              loading={savingTemplate}
              onClick={() => void saveTemplate(false)}
            >
              Save template
            </Button>
          )}
        </div>
      </div>

      {notice && (
        <Alert variant="soft" appearance="success">
          <AlertIcon>
            <Send />
          </AlertIcon>
          <AlertContent>
            <AlertDescription>{notice}</AlertDescription>
          </AlertContent>
        </Alert>
      )}

      {/* AI writer */}
      <section className="flex flex-col gap-3 rounded-[var(--c3-style-border-radius-6)] border border-[var(--wv-maize)] bg-[var(--wv-maize-soft)] p-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-[var(--wv-maize-ink)]">
          <Sparkles className="size-4" aria-hidden /> Write with AI
        </div>
        <Textarea
          id="ai-prompt"
          aria-label="Instructions for the AI"
          rows={3}
          value={prompt}
          placeholder="Tell the AI exactly what you want, e.g. “Invite them to our coffee chats next week, mention free bubble tea and that no experience is needed. Under 120 words.”"
          onChange={(e) => setPrompt(e.target.value)}
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Tabs variant="boxed" size="sm" value={tone} onValueChange={(v) => setTone(v as OutreachTone)}>
            <TabsList aria-label="Tone">
              {TONES.map((t) => (
                <TabsTrigger key={t} value={t}>
                  {t}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              appearance="secondary"
              leadingIcon={<Wand2 />}
              disabled={generating || !draft.body.trim()}
              onClick={() => void runAi(true)}
            >
              Revise current
            </Button>
            <Button
              size="sm"
              variant="solid"
              appearance="accent"
              leadingIcon={<Sparkles />}
              loading={generating}
              onClick={() => void runAi(false)}
            >
              Write new draft
            </Button>
          </div>
        </div>
        <p className="text-xs text-[var(--wv-maize-ink)] opacity-80">
          AI uses your club profile{selectedEvent ? `, ${selectedEvent.name}` : ''}
          {roundForMessage ? `, and the ${rounds[roundForMessage - 1]?.label} round` : ''}, and writes with placeholders
          so each student gets their own version. Review it before sending.
        </p>
        {aiError && <p className="text-sm text-[var(--c3-style-basic-fg-danger)]">{aiError}</p>}
      </section>

      {/* Message */}
      <section className="flex flex-col gap-3">
        <SectionTitle>Message</SectionTitle>
        <Field id="tm-subject" label="Subject">
          <Input
            id="tm-subject"
            value={draft.subject}
            onChange={(e) => set('subject', e.target.value)}
            onSelect={trackCursor('subject')}
            onFocus={trackCursor('subject')}
          />
        </Field>
        <Field id="tm-body" label="Body">
          <Textarea
            id="tm-body"
            rows={12}
            value={draft.body}
            onChange={(e) => set('body', e.target.value)}
            onSelect={trackCursor('body')}
            onFocus={trackCursor('body')}
          />
        </Field>
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-muted-foreground">
            Insert a placeholder at the cursor. Each student&apos;s copy gets their own values.
          </span>
          <div className="flex flex-wrap gap-1">
            {PLACEHOLDERS.map((p) => (
              <button
                key={p.key}
                type="button"
                onClick={() => insertPlaceholder(p.key)}
                className="rounded-full border border-border bg-card px-2 py-0.5 text-xs text-foreground hover:border-[var(--wv-blue-mid)] hover:bg-[var(--wv-blue-soft)]"
                title={`{${p.key}}`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Send */}
      <section className="flex flex-col gap-4 rounded-[var(--c3-style-border-radius-6)] border border-border bg-card p-4">
        <SectionTitle>Send</SectionTitle>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field id="snd-audience" label="To">
            <Combobox
              id="snd-audience"
              options={AUDIENCES}
              value={audience}
              onValueChange={(v) => setAudience((v ?? 'Interested') as OutreachAudience)}
            />
          </Field>
          <Field id="snd-sender" label="Signed by">
            <Combobox
              id="snd-sender"
              options={[
                { value: '', label: `The ${club.name} team` },
                ...contacts.map((c) => ({
                  value: c.id,
                  label: c.contactKind === 'General' ? (c.contactRole ?? c.name) : c.name,
                  subLabel: c.email,
                })),
              ]}
              value={senderId}
              onValueChange={(v) => setSenderId(v ?? '')}
            />
          </Field>
          {(audience === 'Event RSVPs' || /\{event[A-Za-z]*\}/.test(draft.subject + draft.body)) && (
            <Field id="snd-event" label="Event">
              <Combobox
                id="snd-event"
                options={upcomingEvents.map((e) => ({
                  value: e.id,
                  label: e.name,
                  subLabel: `${formatShortDate(e.startTime)} · ${e.rsvpCount ?? 0} RSVPs${isPast(e.startTime) ? ' · past' : ''}`,
                }))}
                value={eventId}
                onValueChange={setEventId}
                placeholder="Pick an event"
              />
            </Field>
          )}
          {audience === 'Pipeline Stage' && (
            <Field id="snd-stage" label="Stage">
              <Combobox
                id="snd-stage"
                options={steps.map((s) => ({
                  value: s.key,
                  label: s.label,
                  subLabel: s.stage === 'Interviewing' ? 'Interview round' : undefined,
                }))}
                value={stageKey}
                onValueChange={(v) => {
                  setStageKey(v ?? 'Applied');
                  setRoundNo(null);
                }}
              />
            </Field>
          )}
          {audience !== 'Pipeline Stage' && uses(draft, 'roundName') && (
            <Field id="snd-round" label="Round">
              <Combobox
                id="snd-round"
                options={rounds.map((r) => ({ value: String(r.interviewRound), label: r.label }))}
                value={roundNo ? String(roundNo) : null}
                onValueChange={(v) => setRoundNo(v ? Number(v) : null)}
                placeholder="Pick a round"
              />
            </Field>
          )}
          {audience === 'Selected Students' && (
            <Field id="snd-students" label="Students" className="sm:col-span-2">
              {pool === null ? (
                <span className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Spinner size="sm" /> Loading students…
                </span>
              ) : (
                <MultiSelect
                  id="snd-students"
                  options={pool.map((v) => ({
                    value: v.student.id,
                    label: v.student.name,
                    subLabel: `${v.matchPercent}% match${v.saved || (v.rsvpCount ?? 0) > 0 ? ' · interested' : ''}`,
                  }))}
                  values={studentIds}
                  onValuesChange={setStudentIds}
                  placeholder="Search students"
                />
              )}
            </Field>
          )}
        </div>
        <div className="flex flex-col gap-2">
          <Checkbox
            checked={sendEmail}
            onCheckedChange={(v) => setSendEmail(v === true)}
            label="Also email students who allow it"
            subText="Email only reaches students who saved your club or RSVP'd to your events and whose settings allow it. Everyone gets it in their notifications."
          />
          {uses(draft, 'matchReasons') && (
            <Checkbox
              checked={aiPersonalize}
              onCheckedChange={(v) => setAiPersonalize(v === true)}
              label="Have AI write each student's “why they match” sentence"
              subText="Otherwise it lists the interests they share with your club."
            />
          )}
          {draft.kind === 'Profile Match' && (
            <p className="text-xs text-muted-foreground">Students still at New in your pipeline move to Contacted.</p>
          )}
        </div>
        {sendError && <p className="text-sm text-[var(--c3-style-basic-fg-danger)]">{sendError}</p>}
        <div className="flex justify-end">
          <Button
            variant="solid"
            appearance="accent"
            leadingIcon={<Mail />}
            loading={previewing}
            onClick={() => void openPreview()}
          >
            Preview and send
          </Button>
        </div>
      </section>
    </div>
  );

  return (
    <>
      <MasterDetail
        list={list}
        detail={
          sentId && sentDetail ? (
            sentDetail
          ) : composer ? (
            composer
          ) : (
            <EmptyPanel
              icon={<MessageSquareText />}
              title={loading ? 'Loading outreach' : 'Pick a template'}
              subtitle="Choose a template on the left or start a new message."
            />
          )
        }
      />
      <OutreachPreviewModal
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        preview={preview}
        emailRequested={sendEmail}
        sending={sending}
        error={sendError}
        onSend={() => void send()}
      />
    </>
  );
}
