/*
 * Profile: recruiting info (name, major, year, ...), interests setup that drives recommendations, and resume upload.
 */

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { ChangeEvent, ReactNode } from 'react';
import { Check, Download, FileText, Save, UserPlus } from 'lucide-react';

import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { Input } from '@/components/ui/input';
import { InputFile } from '@/components/ui/input-file';
import { MultiSelect } from '@/components/ui/multi-select';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useErrorBoundary } from '@/components/ErrorBoundary/ErrorBoundary';
import { SectionTitle } from '@/components/clubs/ClubBits';
import { useStudent } from '@/contexts/student-context';
import { CLASS_YEARS, ClassYear, ClubEmailPreference, StudentProfile, TagCatalog } from '@/Interfaces';
import { createStudent, fetchResumeDownloadUrl, fetchTagCatalog, saveStudent, uploadResume } from '@/lib/api';
import { formatDate, initials } from '@/lib/format';
import { cn } from '@/lib/utils';

const MAX_RESUME_BYTES = 5 * 1024 * 1024;

interface FieldProps {
  id: string;
  label: string;
  children: ReactNode;
  className?: string;
}

function Field({ id, label, children, className }: FieldProps) {
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      {children}
    </div>
  );
}

interface InterestGroupProps {
  title: string;
  description: string;
  options: string[];
  selected: Set<string>;
  onToggle: (value: string) => void;
}

function InterestGroup({ title, description, options, selected, onToggle }: InterestGroupProps) {
  return (
    <div className="flex flex-col gap-2">
      <div>
        <div className="text-sm font-semibold text-foreground">{title}</div>
        <div className="text-xs text-muted-foreground">{description}</div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {options.map((o) => {
          const on = selected.has(o);
          return (
            <button
              key={o}
              type="button"
              aria-pressed={on}
              onClick={() => onToggle(o)}
              className={cn(
                'inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs transition-colors',
                on
                  ? 'border-[var(--wv-maize)] bg-[var(--wv-maize-soft)] font-medium text-[var(--wv-maize-ink)]'
                  : 'border-border bg-card text-foreground hover:border-[var(--wv-blue-mid)]',
              )}
            >
              {on && <Check className="size-3" aria-hidden />}
              {o}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default function ProfilePage() {
  const { reportError } = useErrorBoundary();
  const { student, refreshStudents, setStudentId, loading } = useStudent();
  const [draft, setDraft] = useState<StudentProfile | null>(student);
  const [catalog, setCatalog] = useState<TagCatalog>({
    clubTypes: [],
    genres: [],
    themes: [],
    schoolAffiliations: [],
  });
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // `?section=interests` (e.g. a link from Maizy) scrolls to the interests section and highlights it briefly.
  const [searchParams] = useSearchParams();
  const linkedSection = searchParams.get('section');
  const linkKey = searchParams.toString();
  const [highlightInterests, setHighlightInterests] = useState(false);
  useEffect(() => {
    if (linkedSection !== 'interests' || loading) return undefined;
    document.getElementById('profile-interests')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setHighlightInterests(true);
    const timer = window.setTimeout(() => setHighlightInterests(false), 2500);
    return () => window.clearTimeout(timer);
    // linkKey changes on every link click, so the same link can be opened twice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkKey, loading]);

  useEffect(() => {
    setDraft(student);
    setSavedAt(null);
    setUploadError(null);
  }, [student]);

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

  const interests = useMemo(() => new Set(draft?.interests ?? []), [draft?.interests]);
  // The standard U-M schools plus anything already on the profile, so a saved value never disappears from the list.
  const schoolOptions = useMemo(
    () =>
      Array.from(new Set([...catalog.schoolAffiliations, ...(draft?.schools ?? [])]))
        .sort((a, b) => a.localeCompare(b))
        .map((s) => ({ value: s, label: s })),
    [catalog.schoolAffiliations, draft?.schools],
  );
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(student), [draft, student]);

  if (loading) return <div className="p-6 text-sm text-muted-foreground">Loading profile…</div>;
  if (!draft || !student) return <div className="p-6 text-sm text-muted-foreground">No student profile found.</div>;

  const set = <K extends keyof StudentProfile>(key: K, value: StudentProfile[K]) =>
    setDraft((d) => (d ? { ...d, [key]: value } : d));

  const toggleInterest = (value: string) => {
    const next = new Set(interests);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    set('interests', Array.from(next));
  };

  const save = async () => {
    setSaving(true);
    try {
      await saveStudent(draft);
      await refreshStudents();
      setSavedAt(Date.now());
    } catch (err) {
      reportError(err);
    } finally {
      setSaving(false);
    }
  };

  const onResumeChosen = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_RESUME_BYTES) {
      setUploadError('Resumes must be 5 MB or smaller.');
      return;
    }
    setUploading(true);
    setUploadError(null);
    try {
      await uploadResume(student.id, file);
      await refreshStudents();
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : String(err));
      reportError(err);
    } finally {
      setUploading(false);
    }
  };

  const downloadResume = async () => {
    try {
      const url = await fetchResumeDownloadUrl(student.id);
      if (url) window.open(url, '_blank', 'noopener');
    } catch (err) {
      reportError(err);
    }
  };

  const addStudent = async () => {
    setCreating(true);
    try {
      const created = await createStudent('New Student');
      await refreshStudents();
      setStudentId(created.id);
    } catch (err) {
      reportError(err);
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6 p-6 c3-page-content-enter">
      <div className="flex flex-col gap-4 rounded-[var(--c3-style-border-radius-6)] border border-border bg-card p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-4">
          <Avatar type="initials" shape="circle" initials={initials(draft.name)} className="size-14 text-lg" />
          <div>
            <h1 className="text-2xl font-semibold text-[var(--wv-blue)]">{draft.name || 'Your name'}</h1>
            <p className="text-sm text-muted-foreground">
              {[
                draft.classYear,
                draft.major,
                (draft.schools ?? []).join(' & '),
                draft.graduationTerm && `Class of ${draft.graduationTerm}`,
              ]
                .filter(Boolean)
                .join(' · ') || 'Tell clubs a bit about yourself'}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            appearance="secondary"
            leadingIcon={<UserPlus />}
            loading={creating}
            onClick={addStudent}
          >
            New demo student
          </Button>
          <Button
            variant="solid"
            appearance="accent"
            leadingIcon={savedAt && !dirty ? <Check /> : <Save />}
            loading={saving}
            disabled={!dirty}
            onClick={save}
          >
            {savedAt && !dirty ? 'Saved' : 'Save profile'}
          </Button>
        </div>
      </div>

      <section className="flex flex-col gap-4 rounded-[var(--c3-style-border-radius-6)] border border-border bg-card p-5">
        <SectionTitle>Recruiting info</SectionTitle>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field id="p-name" label="Full name">
            <Input id="p-name" value={draft.name ?? ''} onChange={(e) => set('name', e.target.value)} />
          </Field>
          <Field id="p-uniq" label="Uniqname">
            <Input id="p-uniq" value={draft.uniqname ?? ''} onChange={(e) => set('uniqname', e.target.value)} />
          </Field>
          <Field id="p-email" label="Email">
            <Input id="p-email" type="email" value={draft.email ?? ''} onChange={(e) => set('email', e.target.value)} />
          </Field>
          <Field id="p-linkedin" label="LinkedIn">
            <Input
              id="p-linkedin"
              value={draft.linkedinUrl ?? ''}
              placeholder="https://www.linkedin.com/in/…"
              onChange={(e) => set('linkedinUrl', e.target.value)}
            />
          </Field>
          <Field id="p-major" label="Major">
            <Input id="p-major" value={draft.major ?? ''} onChange={(e) => set('major', e.target.value)} />
          </Field>
          <Field id="p-minor" label="Minor">
            <Input id="p-minor" value={draft.minor ?? ''} onChange={(e) => set('minor', e.target.value)} />
          </Field>
          <Field id="p-schools" label="School / college">
            <MultiSelect
              id="p-schools"
              options={schoolOptions}
              values={draft.schools ?? []}
              onValuesChange={(v) => set('schools', v)}
              placeholder="e.g. LSA, Ross, College of Engineering"
            />
          </Field>
          <Field id="p-year" label="Year">
            <Combobox
              id="p-year"
              options={CLASS_YEARS.map((y) => ({ value: y, label: y }))}
              value={draft.classYear ?? null}
              onValueChange={(v) => set('classYear', (v ?? undefined) as ClassYear | undefined)}
              placeholder="Select year"
            />
          </Field>
          <Field id="p-grad" label="Expected graduation">
            <Input
              id="p-grad"
              value={draft.graduationTerm ?? ''}
              placeholder="e.g. Winter 2029"
              onChange={(e) => set('graduationTerm', e.target.value)}
            />
          </Field>
          <Field id="p-bio" label="About me" className="sm:col-span-2">
            <Textarea
              id="p-bio"
              rows={3}
              value={draft.bio ?? ''}
              placeholder="What you enjoy and what you want from a club. This also powers your recommendations."
              onChange={(e) => set('bio', e.target.value)}
            />
          </Field>
        </div>
      </section>

      <section
        id="profile-interests"
        className={cn(
          'flex scroll-mt-4 flex-col gap-4 rounded-[var(--c3-style-border-radius-6)] border bg-card p-5 transition-shadow duration-500',
          highlightInterests ? 'border-[var(--wv-maize)] shadow-[0_0_0_3px_var(--wv-maize-soft)]' : 'border-border',
        )}
      >
        <SectionTitle action={<span className="text-xs text-muted-foreground">{interests.size} selected</span>}>
          Interests setup
        </SectionTitle>
        <p className="-mt-2 text-xs text-muted-foreground">
          Pick what you&apos;re looking for. Club Search recommends clubs whose tags match these (or your school) and
          whose descriptions are close in meaning to these, your major, and your bio. Matching tags are highlighted in
          maize.
        </p>
        <InterestGroup
          title="Club types"
          description="What kind of organization you want to join"
          options={catalog.clubTypes}
          selected={interests}
          onToggle={toggleInterest}
        />
        <InterestGroup
          title="Themes"
          description="Topics you care about"
          options={catalog.themes}
          selected={interests}
          onToggle={toggleInterest}
        />
        <InterestGroup
          title="Genres"
          description="Broad areas"
          options={catalog.genres}
          selected={interests}
          onToggle={toggleInterest}
        />
      </section>

      <section className="flex flex-col gap-4 rounded-[var(--c3-style-border-radius-6)] border border-border bg-card p-5">
        <SectionTitle>Visibility to club recruiters</SectionTitle>
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-3">
            <Switch
              id="p-visible"
              checked={!draft.hiddenFromRecruiters}
              onCheckedChange={(on) => set('hiddenFromRecruiters', !on)}
            />
            <label htmlFor="p-visible" className="text-sm font-medium text-foreground">
              Let any club&apos;s recruiters find my profile
            </label>
          </div>
          <p className="pl-[52px] text-xs text-muted-foreground">
            Recruiters see your profile and how well you match their club. Clubs you save or RSVP to can always see you;
            turn this off to hide from every other club.
          </p>
        </div>
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-3">
            <Switch
              id="p-resume-visible"
              checked={Boolean(draft.resumeVisibleToRecruiters)}
              onCheckedChange={(on) => set('resumeVisibleToRecruiters', on)}
            />
            <label htmlFor="p-resume-visible" className="text-sm font-medium text-foreground">
              Share my resume with every club that can see my profile
            </label>
          </div>
          <p className="pl-[52px] text-xs text-muted-foreground">
            When off, only clubs you&apos;ve applied to can open your resume.
          </p>
        </div>
        <div className="flex flex-col gap-2 border-t border-border pt-4">
          <div>
            <div className="text-sm font-medium text-foreground">Email from clubs</div>
            <p className="text-xs text-muted-foreground">
              Every club message shows in your notifications (the bell at the top). Only clubs you&apos;ve saved or
              RSVP&apos;d to can also email you.
            </p>
          </div>
          <Tabs
            variant="boxed"
            size="sm"
            value={draft.clubEmailPreference ?? 'All'}
            onValueChange={(v) => set('clubEmailPreference', v as ClubEmailPreference)}
          >
            <TabsList aria-label="Email from clubs">
              <TabsTrigger value="All">Updates and outreach</TabsTrigger>
              <TabsTrigger value="Updates Only">Event and application updates only</TabsTrigger>
              <TabsTrigger value="None">No email</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
        <p className="text-xs text-muted-foreground">Save your profile to apply these settings.</p>
      </section>

      <section className="flex flex-col gap-3 rounded-[var(--c3-style-border-radius-6)] border border-border bg-card p-5">
        <SectionTitle>Resume</SectionTitle>
        {student.resumeFileName ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--c3-style-border-radius-4)] border border-border bg-[var(--wv-blue-soft)] p-3">
            <div className="flex min-w-0 items-center gap-3">
              <FileText className="size-6 shrink-0 text-[var(--wv-blue-mid)]" aria-hidden />
              <div className="min-w-0">
                <div className="truncate text-sm font-medium text-foreground">{student.resumeFileName}</div>
                <div className="text-xs text-muted-foreground">Uploaded {formatDate(student.resumeUploadedAt)}</div>
              </div>
            </div>
            <Button size="sm" variant="outline" appearance="accent" leadingIcon={<Download />} onClick={downloadResume}>
              Download
            </Button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            No resume uploaded yet. Many clubs ask for one with your application.
          </p>
        )}
        <div className="flex flex-col gap-1">
          <InputFile
            key={student.resumeUploadedAt ?? 'none'}
            accept=".pdf,.doc,.docx"
            buttonLabel={uploading ? 'Uploading…' : student.resumeFileName ? 'Replace' : 'Upload'}
            placeholderText="PDF or Word, up to 5 MB"
            disabled={uploading}
            onChange={onResumeChosen}
            aria-label="Upload resume"
          />
          {uploadError && <span className="text-xs text-[var(--c3-style-basic-fg-danger)]">{uploadError}</span>}
        </div>
      </section>
    </div>
  );
}
