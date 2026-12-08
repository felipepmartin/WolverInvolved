/*
 * Recruiter Club Profile: edit what students see about the club (description, recruiting dates, links), the
 * interview rounds used in the pipeline, the tags that drive matching (with an AI check that warns when many tags
 * don't fit the description), and the club's recruitment contacts.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowDown, ArrowUp, Check, Eye, Plus, RefreshCw, Save, Sparkles, Trash2, TriangleAlert } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

import { Alert, AlertContent, AlertDescription, AlertIcon, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker';
import { Input } from '@/components/ui/input';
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
import { useRecruiter } from '@/contexts/recruiter-context';
import { ClubContact, RECRUITING_STATUSES, RecruitingStatus, TagCatalog, TagFitCheck } from '@/Interfaces';
import {
  ClubProfileFields,
  ContactDraft,
  checkTagFit,
  fetchClubContacts,
  fetchTagCatalog,
  refreshTagReviews,
  saveClubContacts,
  saveClubProfile,
} from '@/lib/api';
import { cn } from '@/lib/utils';

type TagField = 'clubTypes' | 'themes' | 'genres' | 'schoolAffiliations';

const TAG_GROUPS: { field: TagField; title: string; description: string }[] = [
  {
    field: 'clubTypes',
    title: 'Club types',
    description: 'What kind of organization you are',
  },
  {
    field: 'themes',
    title: 'Themes',
    description: 'Topics your club focuses on',
  },
  { field: 'genres', title: 'Genres', description: 'Broad areas' },
  {
    field: 'schoolAffiliations',
    title: 'School affiliations',
    description:
      'Optional. U-M schools or colleges your club is affiliated with. Leave empty if you recruit from every school. AI does not review these.',
  },
];

/** Wait this long after the last tag change before asking AI to review the tags. */
const TAG_CHECK_DEBOUNCE_MS = 1200;

/** The tags AI reviews against the description. School affiliations are left out: descriptions rarely name them. */
const allTags = (d: ClubProfileFields): string[] => [...(d.clubTypes ?? []), ...(d.themes ?? []), ...(d.genres ?? [])];

const tagKey = (synopsis: string | undefined, tags: string[]): string => `${synopsis ?? ''}§${tags.join('|')}`;

interface FieldProps {
  id: string;
  label: string;
  children: ReactNode;
  className?: string;
  hint?: string;
}

function Field({ id, label, children, className, hint }: FieldProps) {
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      {children}
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </div>
  );
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4 rounded-[var(--c3-style-border-radius-6)] border border-border bg-card p-5">
      <SectionTitle action={action}>{title}</SectionTitle>
      {children}
    </section>
  );
}

interface TagGroupProps {
  field: TagField;
  title: string;
  description: string;
  options: string[];
  selected: string[];
  flagged: Set<string>;
  onToggle: (value: string) => void;
  onAdd: (value: string) => void;
}

function TagGroup({ field, title, description, options, selected, flagged, onToggle, onAdd }: TagGroupProps) {
  const [newTag, setNewTag] = useState('');
  const chosen = new Set(selected);
  const add = () => {
    const v = newTag.trim();
    if (!v) return;
    onAdd(v);
    setNewTag('');
  };
  return (
    <div className="flex flex-col gap-2">
      <div>
        <div className="text-sm font-semibold text-foreground">{title}</div>
        <div className="text-xs text-muted-foreground">{description}</div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {options.map((o) => {
          const on = chosen.has(o);
          const warn = on && flagged.has(o);
          return (
            <button
              key={o}
              type="button"
              aria-pressed={on}
              title={warn ? 'AI thinks this tag may not fit your description' : undefined}
              onClick={() => onToggle(o)}
              className={cn(
                'inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs transition-colors',
                warn
                  ? 'border-dashed border-[var(--c3-style-basic-border-warning)] bg-[var(--c3-style-basic-bg-warning)] font-medium text-[var(--c3-style-basic-fg-warning)]'
                  : on
                    ? 'border-[var(--wv-blue)] bg-[var(--wv-blue)] font-medium text-[var(--c3-style-basic-fg-inverse)]'
                    : 'border-border bg-card text-foreground hover:border-[var(--wv-blue-mid)]',
              )}
            >
              {warn ? <TriangleAlert className="size-3" aria-hidden /> : on && <Check className="size-3" aria-hidden />}
              {o}
            </button>
          );
        })}
      </div>
      <div className="flex max-w-sm gap-2">
        <Input
          id={`new-tag-${field}`}
          size="sm"
          value={newTag}
          placeholder={`Add a ${title.toLowerCase().replace(/s$/, '')}`}
          aria-label={`Add a tag to ${title}`}
          onChange={(e) => setNewTag(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            }
          }}
        />
        <Button
          size="sm"
          variant="outline"
          appearance="secondary"
          leadingIcon={<Plus />}
          disabled={!newTag.trim()}
          onClick={add}
        >
          Add
        </Button>
      </div>
    </div>
  );
}

const toDraft = (c: ClubProfileFields): ClubProfileFields => ({
  name: c.name,
  synopsis: c.synopsis ?? '',
  clubTypes: c.clubTypes ?? [],
  genres: c.genres ?? [],
  themes: c.themes ?? [],
  schoolAffiliations: c.schoolAffiliations ?? [],
  recruitingStatus: c.recruitingStatus,
  applicationOpens: c.applicationOpens,
  applicationDeadline: c.applicationDeadline,
  applicationLink: c.applicationLink ?? '',
  memberCount: c.memberCount,
  meetingInfo: c.meetingInfo ?? '',
  websiteUrl: c.websiteUrl ?? '',
  instagramUrl: c.instagramUrl ?? '',
  linkedinUrl: c.linkedinUrl ?? '',
  maizePagesUrl: c.maizePagesUrl ?? '',
  interviewRounds: c.interviewRounds ?? [],
});

const toContactDrafts = (rows: ClubContact[]): ContactDraft[] =>
  rows.map((c) => ({
    id: c.id,
    name: c.name,
    contactKind: c.contactKind,
    contactRole: c.contactRole ?? '',
    email: c.email,
  }));

export default function ClubProfilePage() {
  const { reportError } = useErrorBoundary();
  const navigate = useNavigate();
  const { club, refreshClubs, loading } = useRecruiter();

  const original = useMemo(() => (club ? toDraft(club) : null), [club]);
  const [draft, setDraft] = useState<ClubProfileFields | null>(original);
  const [contacts, setContacts] = useState<ClubContact[]>([]);
  const [contactDrafts, setContactDrafts] = useState<ContactDraft[]>([]);
  const [contactsError, setContactsError] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<TagCatalog>({
    clubTypes: [],
    genres: [],
    themes: [],
    schoolAffiliations: [],
  });

  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const [fit, setFit] = useState<TagFitCheck | null>(null);
  const [fitKey, setFitKey] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const checkSeq = useRef(0);

  useEffect(() => {
    setDraft(original);
    setSavedAt(null);
    setSaveError(null);
  }, [original]);

  useEffect(() => {
    let cancelled = false;
    if (!club) return undefined;
    setContactsError(null);
    fetchClubContacts(club.id)
      .then((rows) => {
        if (cancelled) return;
        setContacts(rows);
        setContactDrafts(toContactDrafts(rows));
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setContactsError(err instanceof Error ? err.message : String(err));
        reportError(err);
      });
    return () => {
      cancelled = true;
    };
  }, [club, reportError]);

  useEffect(() => {
    let cancelled = false;
    fetchTagCatalog()
      .then((c) => {
        if (!cancelled) setCatalog(c);
      })
      .catch((err: unknown) => {
        if (!cancelled) reportError(err);
      });
    return () => {
      cancelled = true;
    };
  }, [reportError]);

  const runTagCheck = useCallback(
    async (synopsis: string | undefined, tags: string[]): Promise<TagFitCheck | null> => {
      if (!club) return null;
      const seq = ++checkSeq.current;
      setChecking(true);
      try {
        const res = await checkTagFit(club.id, synopsis ?? '', tags);
        if (seq === checkSeq.current) {
          setFit(res);
          setFitKey(tagKey(synopsis, tags));
        }
        return res;
      } catch (err) {
        reportError(err);
        return null;
      } finally {
        if (seq === checkSeq.current) setChecking(false);
      }
    },
    [club, reportError],
  );

  // Review the tags with AI when they change (debounced). Description edits are picked up by "Re-check" or on save.
  const tagsJoined = draft ? allTags(draft).join('|') : '';
  const synopsisRef = useRef(draft?.synopsis);
  synopsisRef.current = draft?.synopsis;
  useEffect(() => {
    if (!draft) return undefined;
    const tags = tagsJoined ? tagsJoined.split('|') : [];
    const timer = window.setTimeout(() => {
      void runTagCheck(synopsisRef.current, tags);
    }, TAG_CHECK_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
    // Only tag changes (and switching clubs) trigger an automatic review.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tagsJoined, club?.id, runTagCheck]);

  const contactsDirty = useMemo(
    () => JSON.stringify(contactDrafts) !== JSON.stringify(toContactDrafts(contacts)),
    [contactDrafts, contacts],
  );
  const profileDirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(original), [draft, original]);
  const dirty = profileDirty || contactsDirty;

  if (loading) return <div className="p-6 text-sm text-muted-foreground">Loading club…</div>;
  if (!club || !draft) return <div className="p-6 text-sm text-muted-foreground">No club found.</div>;

  const set = <K extends keyof ClubProfileFields>(key: K, value: ClubProfileFields[K]) =>
    setDraft((d) => (d ? { ...d, [key]: value } : d));

  const toggleTag = (field: TagField, value: string) => {
    const current = draft[field] ?? [];
    set(field, current.includes(value) ? current.filter((t) => t !== value) : [...current, value]);
  };
  const addTag = (field: TagField, value: string) => {
    const current = draft[field] ?? [];
    if (!current.some((t) => t.toLowerCase() === value.toLowerCase())) set(field, [...current, value]);
  };

  const tagOptions = (field: TagField): string[] =>
    Array.from(new Set([...(catalog[field] ?? []), ...(draft[field] ?? [])])).sort((a, b) => a.localeCompare(b));

  const rounds = draft.interviewRounds ?? [];
  const setRounds = (next: string[]) => set('interviewRounds', next);
  const moveRound = (i: number, delta: number) => {
    const j = i + delta;
    if (j < 0 || j >= rounds.length) return;
    const next = rounds.slice();
    [next[i], next[j]] = [next[j], next[i]];
    setRounds(next);
  };

  const setContact = (i: number, patch: Partial<ContactDraft>) =>
    setContactDrafts((rows) => rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));

  const contactsInvalid = contactDrafts.some((c) => !c.name.trim() || !c.email.trim());
  const nameInvalid = !draft.name?.trim();

  const currentTags = allTags(draft);
  const fitIsCurrent = fitKey === tagKey(draft.synopsis, currentTags);
  const flagged = new Set(fitIsCurrent ? (fit?.unrelatedTags ?? []) : []);

  const doSave = async () => {
    setConfirmOpen(false);
    setSaving(true);
    setSaveError(null);
    try {
      const cleaned: ClubProfileFields = {
        ...draft,
        name: draft.name.trim(),
        interviewRounds: rounds.map((r) => r.trim()).filter(Boolean),
      };
      if (profileDirty) await saveClubProfile(club.id, cleaned);
      if (contactsDirty) {
        await saveClubContacts(
          club.id,
          contacts,
          contactDrafts.map((c) => ({
            ...c,
            name: c.name.trim(),
            email: c.email.trim(),
          })),
        );
        const rows = await fetchClubContacts(club.id);
        setContacts(rows);
        setContactDrafts(toContactDrafts(rows));
      }
      if (profileDirty) await refreshClubs();
      setSavedAt(Date.now());
      if (profileDirty) {
        // Update the tag review students see. It takes a few seconds, so it runs after the save completes. This page
        // doesn't show the stored review, so the clubs aren't reloaded (that would reset any edits made meanwhile).
        void refreshTagReviews([club.id]).catch((err: unknown) => reportError(err));
      }
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
      reportError(err);
    } finally {
      setSaving(false);
    }
  };

  /** Saves, but first makes sure the tag review matches what is being saved and asks to confirm when it warns. */
  const save = async () => {
    let check = fitIsCurrent ? fit : null;
    if (!check) check = await runTagCheck(draft.synopsis, currentTags);
    if (check?.warn) {
      setConfirmOpen(true);
      return;
    }
    await doSave();
  };

  const fitPanel = (() => {
    if (checking && !fitIsCurrent) {
      return (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <Spinner size="sm" /> AI is reviewing your tags…
        </div>
      );
    }
    if (!fit || !fitIsCurrent) return null;
    if (fit.warn) {
      return (
        <Alert variant="soft" appearance="warning">
          <AlertIcon>
            <TriangleAlert />
          </AlertIcon>
          <AlertContent>
            <AlertTitle>Some tags may hurt your recruiting results</AlertTitle>
            <AlertDescription>
              {fit.message} Tags AI flagged: <strong>{(fit.unrelatedTags ?? []).join(', ')}</strong>. Remove them, or
              update your description if they really describe your club.
            </AlertDescription>
          </AlertContent>
        </Alert>
      );
    }
    return (
      <p
        className={cn(
          'inline-flex items-center gap-1.5 text-xs',
          fit.checked ? 'text-muted-foreground' : 'text-[var(--c3-style-basic-fg-warning)]',
        )}
      >
        <Sparkles className="size-3.5 text-[var(--wv-maize-ink)]" aria-hidden />
        {fit.message}
      </p>
    );
  })();

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6 p-6 c3-page-content-enter">
      {/* Header */}
      <div className="flex flex-col gap-4 rounded-[var(--c3-style-border-radius-6)] border border-border bg-card p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold text-[var(--wv-blue)]">{draft.name || 'Club name'}</h1>
          <p className="text-sm text-muted-foreground">
            This is what students see in Discover Clubs. Description and tags also drive who you&apos;re matched with.
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button variant="outline" appearance="secondary" leadingIcon={<Eye />} onClick={() => navigate('/clubs')}>
            View as student
          </Button>
          <Button
            variant="solid"
            appearance="accent"
            leadingIcon={savedAt && !dirty ? <Check /> : <Save />}
            loading={saving}
            disabled={!dirty || contactsInvalid || nameInvalid}
            onClick={save}
          >
            {savedAt && !dirty ? 'Saved' : 'Save changes'}
          </Button>
        </div>
      </div>
      {saveError && <p className="-mt-3 text-sm text-[var(--c3-style-basic-fg-danger)]">Could not save: {saveError}</p>}

      <Section title="About">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field id="cp-name" label="Club name" className="sm:col-span-2">
            <Input id="cp-name" value={draft.name ?? ''} onChange={(e) => set('name', e.target.value)} />
          </Field>
          <Field
            id="cp-synopsis"
            label="Description"
            className="sm:col-span-2"
            hint="What you do, who fits, the time commitment, and how recruiting works. Separate paragraphs with a blank line."
          >
            <Textarea
              id="cp-synopsis"
              rows={8}
              value={draft.synopsis ?? ''}
              onChange={(e) => set('synopsis', e.target.value)}
            />
          </Field>
          <Field id="cp-meeting" label="Meetings">
            <Input
              id="cp-meeting"
              value={draft.meetingInfo ?? ''}
              placeholder="e.g. Tuesdays 7pm, Ross R1240"
              onChange={(e) => set('meetingInfo', e.target.value)}
            />
          </Field>
          <Field id="cp-members" label="Active members">
            <Input
              id="cp-members"
              type="number"
              min={0}
              value={draft.memberCount ?? ''}
              onChange={(e) =>
                set('memberCount', e.target.value === '' ? undefined : Math.max(0, Number(e.target.value)))
              }
            />
          </Field>
        </div>
      </Section>

      <Section title="Recruiting">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field id="cp-status" label="Recruiting status">
            <Combobox
              id="cp-status"
              options={RECRUITING_STATUSES.map((s) => ({ value: s, label: s }))}
              value={draft.recruitingStatus ?? null}
              onValueChange={(v) => set('recruitingStatus', (v ?? undefined) as RecruitingStatus | undefined)}
              placeholder="Select status"
            />
          </Field>
          <Field id="cp-link" label="Application link">
            <Input
              id="cp-link"
              value={draft.applicationLink ?? ''}
              placeholder="https://…"
              onChange={(e) => set('applicationLink', e.target.value)}
            />
          </Field>
          <Field id="cp-opens" label="Applications open">
            <DatePicker
              value={draft.applicationOpens ? new Date(draft.applicationOpens) : undefined}
              onChange={(d) => set('applicationOpens', d ? d.toISOString() : undefined)}
              placeholder="Pick a date"
            />
          </Field>
          <Field id="cp-deadline" label="Application deadline">
            <DatePicker
              value={draft.applicationDeadline ? new Date(draft.applicationDeadline) : undefined}
              onChange={(d) => set('applicationDeadline', d ? d.toISOString() : undefined)}
              placeholder="Pick a date"
            />
          </Field>
        </div>
      </Section>

      <Section
        title="Interview rounds"
        action={
          <Button
            size="sm"
            variant="outline"
            appearance="secondary"
            leadingIcon={<Plus />}
            onClick={() => setRounds([...rounds, `Round ${rounds.length + 1}`])}
          >
            Add round
          </Button>
        }
      >
        <p className="-mt-2 text-xs text-muted-foreground">
          Your Candidates pipeline has a step for each round. Students only see &ldquo;Interviewing&rdquo; for all of
          them. Candidates stay on the same round number if you reorder or rename rounds.
        </p>
        {rounds.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No rounds yet. Your pipeline shows a single &ldquo;Interview&rdquo; step.
          </p>
        ) : (
          <ol className="flex flex-col gap-2">
            {rounds.map((r, i) => (
              // Rounds are positional: candidates store a round number, so the index is the identity.
              <li key={i} className="flex items-center gap-2">
                <span className="w-6 shrink-0 text-right text-sm font-semibold text-muted-foreground">{i + 1}.</span>
                <Input
                  id={`cp-round-${i}`}
                  aria-label={`Round ${i + 1} name`}
                  value={r}
                  onChange={(e) => setRounds(rounds.map((x, idx) => (idx === i ? e.target.value : x)))}
                />
                <Button
                  size="icon-sm"
                  variant="ghost"
                  appearance="secondary"
                  aria-label="Move up"
                  disabled={i === 0}
                  onClick={() => moveRound(i, -1)}
                >
                  <ArrowUp />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  appearance="secondary"
                  aria-label="Move down"
                  disabled={i === rounds.length - 1}
                  onClick={() => moveRound(i, 1)}
                >
                  <ArrowDown />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  appearance="secondary"
                  aria-label="Remove round"
                  onClick={() => setRounds(rounds.filter((_, idx) => idx !== i))}
                >
                  <Trash2 />
                </Button>
              </li>
            ))}
          </ol>
        )}
      </Section>

      <Section
        title="Tags"
        action={
          <Button
            size="sm"
            variant="ghost"
            appearance="secondary"
            leadingIcon={<RefreshCw />}
            loading={checking}
            onClick={() => void runTagCheck(draft.synopsis, currentTags)}
          >
            Re-check with AI
          </Button>
        }
      >
        <p className="-mt-2 text-xs text-muted-foreground">
          Students are matched to you by these tags and your description. Pick only tags that describe your club; AI
          flags ones that don&apos;t seem to fit.
        </p>
        {fitPanel}
        {TAG_GROUPS.map((g) => (
          <TagGroup
            key={g.field}
            field={g.field}
            title={g.title}
            description={g.description}
            options={tagOptions(g.field)}
            selected={draft[g.field] ?? []}
            flagged={flagged}
            onToggle={(v) => toggleTag(g.field, v)}
            onAdd={(v) => addTag(g.field, v)}
          />
        ))}
      </Section>

      <Section title="Links">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field id="cp-web" label="Website">
            <Input id="cp-web" value={draft.websiteUrl ?? ''} onChange={(e) => set('websiteUrl', e.target.value)} />
          </Field>
          <Field id="cp-maize" label="Maize Pages">
            <Input
              id="cp-maize"
              value={draft.maizePagesUrl ?? ''}
              onChange={(e) => set('maizePagesUrl', e.target.value)}
            />
          </Field>
          <Field id="cp-ig" label="Instagram">
            <Input id="cp-ig" value={draft.instagramUrl ?? ''} onChange={(e) => set('instagramUrl', e.target.value)} />
          </Field>
          <Field id="cp-li" label="LinkedIn">
            <Input id="cp-li" value={draft.linkedinUrl ?? ''} onChange={(e) => set('linkedinUrl', e.target.value)} />
          </Field>
        </div>
      </Section>

      <Section
        title="Recruitment contacts"
        action={
          <Button
            size="sm"
            variant="outline"
            appearance="secondary"
            leadingIcon={<Plus />}
            onClick={() =>
              setContactDrafts((rows) => [...rows, { name: '', contactKind: 'Person', contactRole: '', email: '' }])
            }
          >
            Add contact
          </Button>
        }
      >
        {contactsError && (
          <p className="text-sm text-[var(--c3-style-basic-fg-danger)]">Could not load contacts: {contactsError}</p>
        )}
        {contactDrafts.length === 0 ? (
          <p className="text-sm text-muted-foreground">No contacts yet. Students use these to ask about recruiting.</p>
        ) : (
          <div className="flex flex-col gap-3">
            {contactDrafts.map((c, i) => (
              <div
                // New contacts have no id until saved; position is their identity until then.
                key={c.id ?? `new-${i}`}
                className="grid grid-cols-1 gap-2 rounded-[var(--c3-style-border-radius-4)] border border-border p-3 sm:grid-cols-[9rem_1fr_1fr_1fr_auto] sm:items-end"
              >
                <Field id={`ct-kind-${i}`} label="Kind">
                  <Combobox
                    id={`ct-kind-${i}`}
                    options={[
                      { value: 'Person', label: 'Person' },
                      { value: 'General', label: 'Shared inbox' },
                    ]}
                    value={c.contactKind}
                    onValueChange={(v) =>
                      setContact(i, {
                        contactKind: (v ?? 'Person') as ContactDraft['contactKind'],
                      })
                    }
                  />
                </Field>
                <Field id={`ct-name-${i}`} label={c.contactKind === 'General' ? 'Inbox name' : 'Name'}>
                  <Input id={`ct-name-${i}`} value={c.name} onChange={(e) => setContact(i, { name: e.target.value })} />
                </Field>
                <Field id={`ct-role-${i}`} label={c.contactKind === 'General' ? 'Purpose' : 'Role'}>
                  <Input
                    id={`ct-role-${i}`}
                    value={c.contactRole ?? ''}
                    placeholder={c.contactKind === 'General' ? 'Recruitment Inbox' : 'VP of Recruitment'}
                    onChange={(e) => setContact(i, { contactRole: e.target.value })}
                  />
                </Field>
                <Field id={`ct-email-${i}`} label="Email">
                  <Input
                    id={`ct-email-${i}`}
                    type="email"
                    value={c.email}
                    onChange={(e) => setContact(i, { email: e.target.value })}
                  />
                </Field>
                <Button
                  size="icon-md"
                  variant="ghost"
                  appearance="secondary"
                  aria-label="Remove contact"
                  onClick={() => setContactDrafts((rows) => rows.filter((_, idx) => idx !== i))}
                >
                  <Trash2 />
                </Button>
              </div>
            ))}
          </div>
        )}
        {contactsInvalid && (
          <p className="text-xs text-[var(--c3-style-basic-fg-danger)]">Every contact needs a name and an email.</p>
        )}
      </Section>

      <Modal open={confirmOpen} onOpenChange={setConfirmOpen}>
        <ModalContent contentWidth="contained">
          <ModalHeader>
            <ModalTitle>Save with these tags?</ModalTitle>
            <ModalSubtitle>Inaccurate tags can hurt your recruiting results</ModalSubtitle>
          </ModalHeader>
          <ModalBody>
            <p className="text-sm text-foreground">{fit?.message}</p>
            <p className="mt-2 text-sm text-foreground">
              Tags that don&apos;t seem to fit: <strong>{(fit?.unrelatedTags ?? []).join(', ')}</strong>
            </p>
          </ModalBody>
          <ModalFooter>
            <ModalFooterActions className="gap-2">
              <Button variant="outline" appearance="secondary" onClick={() => setConfirmOpen(false)}>
                Review tags
              </Button>
              <Button variant="solid" appearance="accent" onClick={() => void doSave()}>
                Save anyway
              </Button>
            </ModalFooterActions>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </div>
  );
}
