/*
 * One row in the recruiter's candidate list: who the student is, how well they match, how they showed interest,
 * and their stage in the club's pipeline.
 */

import { Bookmark, CalendarCheck, Sparkles } from 'lucide-react';

import { Avatar } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { CandidateView } from '@/Interfaces';
import { initials } from '@/lib/format';
import { currentStep, stageAppearance } from '@/lib/pipeline';
import { cn } from '@/lib/utils';

interface CandidateListItemProps {
  view: CandidateView;
  rounds?: string[];
  selected: boolean;
  onSelect: () => void;
}

export default function CandidateListItem({ view, rounds, selected, onSelect }: CandidateListItemProps) {
  const { student } = view;
  const step = currentStep(view.candidate, rounds);
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={selected ? 'true' : undefined}
      className={cn(
        'relative flex w-full flex-col gap-2 rounded-[var(--c3-style-border-radius-6)] border bg-card p-3 text-left transition-colors',
        'hover:border-[var(--wv-blue-mid)] focus-visible:outline-none focus-visible:shadow-[0_0_0_2px_var(--c3-style-shadow-ring-accent)]',
        selected
          ? 'border-[var(--wv-blue-mid)] bg-[var(--c3-style-basic-bg-selected)] before:absolute before:inset-y-2 before:left-0 before:w-1 before:rounded-r-sm before:bg-[var(--wv-maize)]'
          : 'border-border',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Avatar type="initials" shape="circle" initials={initials(student.name)} className="size-8 shrink-0" />
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold text-foreground">{student.name}</div>
            <div className="truncate text-xs text-muted-foreground">
              {[student.classYear, student.major, (student.schools ?? []).join(' & ')].filter(Boolean).join(' · ')}
            </div>
          </div>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-[var(--c3-style-border-radius-4)] bg-[var(--wv-maize-soft)] px-1.5 py-0.5 text-c3-bold-label-l3 text-[var(--wv-maize-ink)]">
          <Sparkles className="size-3" aria-hidden />
          {view.matchPercent}%
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge size="sm" variant={step.stage === 'New' ? 'outline' : 'solid'} appearance={stageAppearance(step.stage)}>
          {step.label}
        </Badge>
        {view.saved && (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            <Bookmark className="size-3.5 fill-[var(--wv-maize)] text-[var(--wv-maize-ink)]" aria-hidden />
            Saved
          </span>
        )}
        {(view.rsvpCount ?? 0) > 0 && (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
            <CalendarCheck className="size-3.5 text-[var(--wv-blue-mid)]" aria-hidden />
            {view.rsvpCount} RSVP{view.rsvpCount === 1 ? '' : 's'}
          </span>
        )}
      </div>
    </button>
  );
}
