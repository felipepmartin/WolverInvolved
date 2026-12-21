/*
 * One row in the left-hand club list on the Search and Tracker pages.
 */

import { Bookmark, CalendarClock, Sparkles, TriangleAlert } from 'lucide-react';

import { ApplicationStatus, Club } from '@/Interfaces';
import { daysUntil, flaggedClubTags, formatShortDate } from '@/lib/format';
import { cn } from '@/lib/utils';
import { ApplicationBadge, ClubTags, RecruitingBadge } from './ClubBits';

interface ClubListItemProps {
  club: Club;
  selected: boolean;
  onSelect: () => void;
  /** The student's tracker status; shown as a badge on the Tracker page, a bookmark on Search. */
  applicationStatus?: ApplicationStatus;
  showApplicationStatus?: boolean;
  /** Recommendation match, 0-100. */
  matchPercent?: number;
  highlight?: string[];
}

export default function ClubListItem({
  club,
  selected,
  onSelect,
  applicationStatus,
  showApplicationStatus = false,
  matchPercent,
  highlight,
}: ClubListItemProps) {
  const days = daysUntil(club.applicationDeadline);
  const deadlineSoon = days !== null && days >= 0 && days <= 14;
  const flaggedTags = flaggedClubTags(club);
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
        <div className="min-w-0">
          <div className="break-words text-sm font-semibold text-foreground">{club.name}</div>
          <div className="break-words text-xs text-muted-foreground">
            {(club.clubTypes ?? []).join(' · ')}
            {club.memberCount ? ` · ${club.memberCount} members` : ''}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {flaggedTags.length > 0 && (
            <span
              className="inline-flex text-[var(--c3-style-basic-fg-warning)]"
              title={`Some tags may not match this club's description: ${flaggedTags.join(', ')}`}
            >
              <TriangleAlert className="size-4" aria-hidden />
              <span className="sr-only">Some tags may not match this club&apos;s description</span>
            </span>
          )}
          {matchPercent !== undefined && (
            <span className="inline-flex items-center gap-1 rounded-[var(--c3-style-border-radius-4)] bg-[var(--wv-maize-soft)] px-1.5 py-0.5 text-c3-bold-label-l3 text-[var(--wv-maize-ink)]">
              <Sparkles className="size-3" aria-hidden />
              {matchPercent}%
            </span>
          )}
          {showApplicationStatus ? (
            <ApplicationBadge status={applicationStatus} />
          ) : (
            applicationStatus && (
              <Bookmark
                className="size-4 fill-[var(--wv-maize)] text-[var(--wv-maize-ink)]"
                aria-label="Saved to tracker"
              />
            )
          )}
        </div>
      </div>
      <ClubTags club={club} highlight={highlight} max={4} flagged={flaggedTags} />
      <div className="flex flex-wrap items-center gap-2">
        <RecruitingBadge status={club.recruitingStatus} />
        {club.applicationDeadline && (
          <span
            className={cn(
              'inline-flex items-center gap-1 text-xs',
              deadlineSoon ? 'font-medium text-[var(--c3-style-basic-fg-warning)]' : 'text-muted-foreground',
            )}
          >
            <CalendarClock className="size-3.5" aria-hidden />
            Due {formatShortDate(club.applicationDeadline)}
            {days !== null && days >= 0 && ` (${days}d)`}
          </span>
        )}
      </div>
    </button>
  );
}
