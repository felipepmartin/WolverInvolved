/*
 * Club Search: search + filters and recommendations on the left, the selected club's details on the right.
 */

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Compass, Filter, Sparkles } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { InputSearch } from '@/components/ui/input-search';
import { MultiSelect } from '@/components/ui/multi-select';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useErrorBoundary } from '@/components/ErrorBoundary/ErrorBoundary';
import ClubDetails from '@/components/clubs/ClubDetails';
import ClubListItem from '@/components/clubs/ClubListItem';
import MasterDetail, { EmptyPanel } from '@/components/clubs/MasterDetail';
import { useStudent } from '@/contexts/student-context';
import { Club, ClubRecommendation, RecruitingStatus, TagCatalog } from '@/Interfaces';
import { fetchClubs, fetchRecommendations, fetchTagCatalog } from '@/lib/api';
import { studentMatchTerms } from '@/lib/format';

type ListMode = 'all' | 'recommended';
type StatusFilter = 'all' | RecruitingStatus;

const toOptions = (values: string[]) => values.map((v) => ({ value: v, label: v }));

const matchesQuery = (club: Club, query: string): boolean => {
  if (!query) return true;
  const q = query.toLowerCase();
  return [
    club.name,
    club.synopsis,
    ...(club.clubTypes ?? []),
    ...(club.genres ?? []),
    ...(club.themes ?? []),
    ...(club.schoolAffiliations ?? []),
  ].some((s) => (s ?? '').toLowerCase().includes(q));
};

const anyIn = (values: string[] | undefined, wanted: string[]): boolean =>
  wanted.length === 0 || (values ?? []).some((v) => wanted.includes(v));

export default function ClubSearchPage() {
  const { reportError } = useErrorBoundary();
  const { student, applicationByClub } = useStudent();

  const [clubs, setClubs] = useState<Club[]>([]);
  const [catalog, setCatalog] = useState<TagCatalog>({ clubTypes: [], genres: [], themes: [], schoolAffiliations: [] });
  const [recs, setRecs] = useState<ClubRecommendation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [types, setTypes] = useState<string[]>([]);
  const [genres, setGenres] = useState<string[]>([]);
  const [themes, setThemes] = useState<string[]>([]);
  const [schools, setSchools] = useState<string[]>([]);
  const [status, setStatus] = useState<StatusFilter>('all');
  const [showFilters, setShowFilters] = useState(false);
  const [mode, setMode] = useState<ListMode>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // `?club=<id>` (e.g. a link from Maizy) opens that club with every filter cleared so it's in the list.
  const [searchParams] = useSearchParams();
  const linkedClubId = searchParams.get('club');
  const linkKey = searchParams.toString();
  useEffect(() => {
    if (!linkedClubId) return;
    setMode('all');
    setQuery('');
    setTypes([]);
    setGenres([]);
    setThemes([]);
    setSchools([]);
    setStatus('all');
    setSelectedId(linkedClubId);
    // linkKey changes on every link click, so the same club can be opened twice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkKey]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    Promise.all([fetchClubs(), fetchTagCatalog()])
      .then(([c, t]) => {
        if (cancelled) return;
        setClubs(c);
        setCatalog(t);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
        reportError(err);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reportError]);

  // Recommendations depend on the student's interests, schools, bio, and major.
  const profileKey = [
    (student?.interests ?? []).join('|'),
    (student?.schools ?? []).join('|'),
    student?.bio,
    student?.major,
    student?.minor,
  ].join('§');
  const highlight = useMemo(() => studentMatchTerms(student), [student]);
  useEffect(() => {
    let cancelled = false;
    if (!student) return undefined;
    fetchRecommendations(student.id, 8)
      .then((r) => {
        if (!cancelled) setRecs(r);
      })
      .catch((err: unknown) => {
        if (!cancelled) reportError(err);
      });
    return () => {
      cancelled = true;
    };
    // Re-rank when the student or their profile text changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [student?.id, profileKey, reportError]);

  const recByClub = useMemo(() => new Map(recs.map((r) => [r.club.id, r])), [recs]);
  const clubById = useMemo(() => new Map(clubs.map((c) => [c.id, c])), [clubs]);

  const visible = useMemo(() => {
    const base =
      mode === 'recommended' ? recs.map((r) => clubById.get(r.club.id)).filter((c): c is Club => Boolean(c)) : clubs;
    return base.filter(
      (c) =>
        matchesQuery(c, query) &&
        anyIn(c.clubTypes, types) &&
        anyIn(c.genres, genres) &&
        anyIn(c.themes, themes) &&
        anyIn(c.schoolAffiliations, schools) &&
        (status === 'all' || c.recruitingStatus === status),
    );
  }, [mode, recs, clubById, clubs, query, types, genres, themes, schools, status]);

  useEffect(() => {
    if (visible.length > 0 && !visible.some((c) => c.id === selectedId)) setSelectedId(visible[0].id);
  }, [visible, selectedId]);

  const selected = selectedId ? clubById.get(selectedId) : undefined;
  const activeFilterCount = types.length + genres.length + themes.length + schools.length + (status === 'all' ? 0 : 1);

  const clearFilters = () => {
    setTypes([]);
    setGenres([]);
    setThemes([]);
    setSchools([]);
    setStatus('all');
    setQuery('');
  };

  const list = (
    <div className="flex flex-col gap-3">
      <div>
        <h1 className="text-xl font-semibold text-[var(--wv-blue)]">Discover clubs</h1>
        <p className="text-xs text-muted-foreground">
          {clubs.length} University of Michigan organizations recruiting this term
        </p>
      </div>
      <InputSearch
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onClear={() => setQuery('')}
        placeholder="Search clubs, types, or themes"
        aria-label="Search clubs"
      />
      <div className="flex items-center justify-between gap-2">
        <Tabs value={mode} onValueChange={(v) => setMode(v as ListMode)} size="sm">
          <TabsList>
            <TabsTrigger value="all">All clubs</TabsTrigger>
            <TabsTrigger value="recommended">
              <Sparkles className="size-3.5" aria-hidden />
              For you
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <Button
          size="sm"
          variant={showFilters || activeFilterCount > 0 ? 'soft' : 'ghost'}
          appearance={activeFilterCount > 0 ? 'accent' : 'secondary'}
          leadingIcon={<Filter />}
          onClick={() => setShowFilters((s) => !s)}
          aria-expanded={showFilters}
        >
          Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
        </Button>
      </div>
      {showFilters && (
        <div className="flex flex-col gap-2 rounded-[var(--c3-style-border-radius-6)] border border-border bg-card p-3">
          <Tabs value={status} onValueChange={(v) => setStatus(v as StatusFilter)} size="sm">
            <TabsList className="w-full">
              <TabsTrigger value="all" className="flex-1">
                Any
              </TabsTrigger>
              <TabsTrigger value="Open" className="flex-1">
                Open
              </TabsTrigger>
              <TabsTrigger value="Upcoming" className="flex-1">
                Upcoming
              </TabsTrigger>
              <TabsTrigger value="Rolling" className="flex-1">
                Rolling
              </TabsTrigger>
            </TabsList>
          </Tabs>
          <MultiSelect
            size="sm"
            options={toOptions(catalog.clubTypes)}
            values={types}
            onValuesChange={setTypes}
            placeholder="Club type"
          />
          <MultiSelect
            size="sm"
            options={toOptions(catalog.genres)}
            values={genres}
            onValuesChange={setGenres}
            placeholder="Genre"
          />
          <MultiSelect
            size="sm"
            options={toOptions(catalog.themes)}
            values={themes}
            onValuesChange={setThemes}
            placeholder="Theme"
          />
          <MultiSelect
            size="sm"
            options={toOptions(catalog.schoolAffiliations)}
            values={schools}
            onValuesChange={setSchools}
            placeholder="School affiliation"
          />
          {activeFilterCount > 0 && (
            <Button size="sm" variant="ghost" appearance="secondary" onClick={clearFilters} className="self-start">
              Clear all
            </Button>
          )}
        </div>
      )}
      {mode === 'recommended' && (
        <p className="rounded-[var(--c3-style-border-radius-4)] bg-[var(--wv-maize-soft)] px-3 py-2 text-xs text-[var(--wv-maize-ink)]">
          Ranked by tag overlap plus AI meaning match between each club&apos;s description and your interests, major,
          and bio.
        </p>
      )}
      {loading ? (
        <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
          <Spinner size="sm" /> Loading clubs…
        </div>
      ) : error ? (
        <p className="text-sm text-[var(--c3-style-basic-fg-danger)]">Could not load clubs: {error}</p>
      ) : visible.length === 0 ? (
        <div className="py-6 text-center text-sm text-muted-foreground">
          {mode === 'recommended' && recs.length === 0
            ? 'Add interests or a bio to your profile to get recommendations.'
            : 'No clubs match your search.'}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {visible.map((c) => {
            const rec = recByClub.get(c.id);
            return (
              <ClubListItem
                key={c.id}
                club={c}
                selected={c.id === selectedId}
                onSelect={() => setSelectedId(c.id)}
                applicationStatus={applicationByClub.get(c.id)?.status}
                matchPercent={mode === 'recommended' ? rec?.matchPercent : undefined}
                highlight={highlight}
              />
            );
          })}
        </div>
      )}
    </div>
  );

  return (
    <MasterDetail
      list={list}
      detail={
        selected ? (
          <ClubDetails key={selected.id} club={selected} mode="search" recommendation={recByClub.get(selected.id)} />
        ) : (
          <EmptyPanel icon={<Compass />} title="Pick a club" subtitle="Select a club on the left to see its details." />
        )
      }
    />
  );
}
