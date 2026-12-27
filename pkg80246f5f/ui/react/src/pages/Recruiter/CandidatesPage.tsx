/*
 * Recruiter Candidates: students who showed interest in the signed-in club (or every student open to recruiters),
 * ranked by how well they match the club, with the selected student's profile and pipeline on the right.
 */

import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { UsersRound } from 'lucide-react';

import { Combobox } from '@/components/ui/combobox';
import { InputSearch } from '@/components/ui/input-search';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useErrorBoundary } from '@/components/ErrorBoundary/ErrorBoundary';
import MasterDetail, { EmptyPanel } from '@/components/clubs/MasterDetail';
import CandidateDetails from '@/components/recruiter/CandidateDetails';
import CandidateListItem from '@/components/recruiter/CandidateListItem';
import { useRecruiter } from '@/contexts/recruiter-context';
import { CandidateView } from '@/Interfaces';
import { CandidateScope, fetchCandidatePool } from '@/lib/api';
import { currentStep, pipelineSteps } from '@/lib/pipeline';

type InterestFilter = 'any' | 'saved' | 'rsvp';

const ANY_STAGE = '__any';

const matchesQuery = (v: CandidateView, query: string): boolean => {
  if (!query) return true;
  const q = query.toLowerCase();
  const s = v.student;
  return [s.name, s.major, s.minor, s.uniqname, s.classYear, ...(s.schools ?? []), ...(s.interests ?? [])].some((x) =>
    (x ?? '').toLowerCase().includes(q),
  );
};

export default function CandidatesPage() {
  const { reportError } = useErrorBoundary();
  const { club, loading: clubsLoading, candidatesRevision } = useRecruiter();

  const [scope, setScope] = useState<CandidateScope>('interested');
  const [pools, setPools] = useState<Record<string, CandidateView[]>>({});
  // The candidatesRevision each cached pool was loaded at; a pool from an older revision is shown while it reloads.
  const [poolRevisions, setPoolRevisions] = useState<Record<string, number>>({});
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [interest, setInterest] = useState<InterestFilter>('any');
  const [stageKey, setStageKey] = useState<string>(ANY_STAGE);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // `?student=<id>` (e.g. from an event's RSVP list) selects that student, switching to All students if needed.
  const [searchParams] = useSearchParams();
  const linkKey = searchParams.toString();
  const [pendingStudentId, setPendingStudentId] = useState<string | null>(null);
  useEffect(() => {
    const id = searchParams.get('student');
    if (id) setPendingStudentId(id);
    // linkKey changes on every link, so the same student can be opened twice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkKey]);

  const poolKey = club ? `${club.id}:${scope}` : null;
  const pool = poolKey ? pools[poolKey] : undefined;

  // Reset filters when the recruiter switches clubs (stage keys depend on the club's interview rounds).
  useEffect(() => {
    setStageKey(ANY_STAGE);
    setSelectedId(null);
  }, [club?.id]);

  useEffect(() => {
    let cancelled = false;
    if (!club || !poolKey || (pools[poolKey] && poolRevisions[poolKey] === candidatesRevision)) return undefined;
    const revision = candidatesRevision;
    setLoadingKey(poolKey);
    setError(null);
    fetchCandidatePool(club.id, scope)
      .then((rows) => {
        if (cancelled) return;
        setPools((p) => ({ ...p, [poolKey]: rows }));
        setPoolRevisions((r) => ({ ...r, [poolKey]: revision }));
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          reportError(err);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingKey(null);
      });
    return () => {
      cancelled = true;
    };
    // `pools` and `poolRevisions` are read only to skip a fetch that is already cached and current.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [club?.id, scope, poolKey, candidatesRevision, reportError]);

  useEffect(() => {
    if (!pendingStudentId || !pool) return;
    if (pool.some((v) => v.student.id === pendingStudentId)) {
      setInterest('any');
      setStageKey(ANY_STAGE);
      setQuery('');
      setSelectedId(pendingStudentId);
      setPendingStudentId(null);
    } else if (scope === 'interested') {
      setScope('all');
    } else {
      setPendingStudentId(null);
    }
  }, [pendingStudentId, pool, scope]);

  const steps = useMemo(() => pipelineSteps(club?.interviewRounds), [club?.interviewRounds]);

  const visible = useMemo(() => {
    const rows = pool ?? [];
    return rows.filter(
      (v) =>
        matchesQuery(v, query) &&
        (scope === 'all' || interest === 'any' || (interest === 'saved' ? v.saved : (v.rsvpCount ?? 0) > 0)) &&
        (stageKey === ANY_STAGE || currentStep(v.candidate, club?.interviewRounds).key === stageKey),
    );
  }, [pool, query, scope, interest, stageKey, club?.interviewRounds]);

  useEffect(() => {
    if (pendingStudentId) return;
    if (visible.length > 0 && !visible.some((v) => v.student.id === selectedId)) setSelectedId(visible[0].student.id);
  }, [visible, selectedId, pendingStudentId]);

  const selected = pool?.find((v) => v.student.id === selectedId);

  const counts = useMemo(() => {
    const rows = club ? (pools[`${club.id}:interested`] ?? []) : [];
    return {
      any: rows.length,
      saved: rows.filter((v) => v.saved).length,
      rsvp: rows.filter((v) => (v.rsvpCount ?? 0) > 0).length,
    };
  }, [pools, club]);

  /** Replaces a student's row in every cached pool so both tabs reflect a pipeline change. */
  const updateView = (next: CandidateView) => {
    setPools((p) => {
      const out: Record<string, CandidateView[]> = {};
      Object.entries(p).forEach(([k, rows]) => {
        out[k] = rows.map((v) => (v.student.id === next.student.id ? next : v));
      });
      return out;
    });
  };

  if (clubsLoading) return <div className="p-6 text-sm text-muted-foreground">Loading clubs…</div>;
  if (!club) return <div className="p-6 text-sm text-muted-foreground">No clubs found.</div>;

  const loading = loadingKey === poolKey && !pool;

  const list = (
    <div className="flex flex-col gap-3">
      <div>
        <h1 className="text-xl font-semibold text-[var(--wv-blue)]">Candidates</h1>
        <p className="text-xs text-muted-foreground">
          {scope === 'interested'
            ? `Students who saved ${club.name} or RSVP'd to its events, best match first`
            : 'Every student open to recruiters, best match first'}
        </p>
      </div>
      <Tabs variant="boxed" value={scope} onValueChange={(v) => setScope(v as CandidateScope)}>
        <TabsList className="w-full">
          <TabsTrigger value="interested" className="flex-1">
            Interested{pools[`${club.id}:interested`] ? ` (${counts.any})` : ''}
          </TabsTrigger>
          <TabsTrigger value="all" className="flex-1">
            All students
          </TabsTrigger>
        </TabsList>
      </Tabs>
      {scope === 'interested' && (
        <Tabs variant="boxed" size="sm" value={interest} onValueChange={(v) => setInterest(v as InterestFilter)}>
          <TabsList aria-label="How they showed interest">
            <TabsTrigger value="any">Saved or RSVP&apos;d</TabsTrigger>
            <TabsTrigger value="saved">Saved ({counts.saved})</TabsTrigger>
            <TabsTrigger value="rsvp">RSVP&apos;d ({counts.rsvp})</TabsTrigger>
          </TabsList>
        </Tabs>
      )}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
        <InputSearch
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onClear={() => setQuery('')}
          placeholder="Search name, major, interest"
          aria-label="Search candidates"
        />
        <Combobox
          id="cand-stage"
          options={[{ value: ANY_STAGE, label: 'Any stage' }, ...steps.map((s) => ({ value: s.key, label: s.label }))]}
          value={stageKey}
          onValueChange={(v) => setStageKey(v ?? ANY_STAGE)}
          placeholder="Any stage"
        />
      </div>
      {loading ? (
        <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
          <Spinner size="sm" /> Ranking students by match…
        </div>
      ) : error ? (
        <p className="py-6 text-sm text-[var(--c3-style-basic-fg-danger)]">Could not load candidates: {error}</p>
      ) : visible.length === 0 ? (
        <div className="py-6 text-center text-sm text-muted-foreground">
          {(pool ?? []).length === 0
            ? scope === 'interested'
              ? 'No students have saved your club or RSVP’d to your events yet.'
              : 'No students are open to recruiters yet.'
            : 'No candidates match these filters.'}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <span className="text-xs text-muted-foreground">
            {visible.length} student{visible.length === 1 ? '' : 's'}
          </span>
          {visible.map((v) => (
            <CandidateListItem
              key={v.student.id}
              view={v}
              rounds={club.interviewRounds}
              selected={v.student.id === selectedId}
              onSelect={() => setSelectedId(v.student.id)}
            />
          ))}
        </div>
      )}
    </div>
  );

  return (
    <MasterDetail
      list={list}
      detail={
        selected ? (
          <CandidateDetails
            key={`${club.id}-${selected.student.id}`}
            view={selected}
            club={club}
            onChange={updateView}
          />
        ) : (
          <EmptyPanel
            icon={<UsersRound />}
            title={loading ? 'Finding your candidates' : 'No candidate selected'}
            subtitle={
              loading
                ? 'Scoring every student against your club profile. This takes a few seconds.'
                : 'Pick a student on the left to see their profile, why they match, and your pipeline.'
            }
          />
        )
      }
    />
  );
}
