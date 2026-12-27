/*
 * Small shared pieces for club UI: tag chips, status badges, section headings, and link rows.
 */

import React from 'react';
import { ExternalLink, GraduationCap, TriangleAlert } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { ApplicationStatus, AttendanceStatus, Club, RecruitingStatus } from '@/Interfaces';
import { applicationAppearance, attendanceAppearance, recruitingAppearance } from '@/lib/format';
import { cn } from '@/lib/utils';

/** Lets a long tag wrap inside its chip instead of running past the edge of the panel. */
const CHIP_WRAP = 'max-w-full whitespace-normal break-words text-left';

interface ClubTagsProps {
  club: Club;
  /** Interests to highlight in maize (e.g. the student's matches). */
  highlight?: string[];
  /** Cap the number of chips; the rest collapse to "+N". */
  max?: number;
  /** Tags an AI review found don't match the club's description; shown with a dashed warning style. */
  flagged?: string[];
  className?: string;
}

/**
 * Club tag chips: school affiliations first (graduation-cap icon), then types (blue), themes (outlined), and genres
 * (neutral). Tags matching `highlight` glow maize; `flagged` tags get a dashed warning chip instead.
 */
export function ClubTags({ club, highlight = [], max, flagged = [], className }: ClubTagsProps) {
  const lower = new Set(highlight.map((h) => h.toLowerCase()));
  const flaggedSet = new Set(flagged);
  const tags: { label: string; kind: 'school' | 'type' | 'genre' | 'theme' }[] = [
    ...(club.schoolAffiliations ?? []).map((t) => ({ label: t, kind: 'school' as const })),
    ...(club.clubTypes ?? []).map((t) => ({ label: t, kind: 'type' as const })),
    ...(club.themes ?? []).map((t) => ({ label: t, kind: 'theme' as const })),
    ...(club.genres ?? []).map((t) => ({ label: t, kind: 'genre' as const })),
  ];
  const shown = max ? tags.slice(0, max) : tags;
  const hidden = tags.length - shown.length;
  return (
    <div className={cn('flex flex-wrap gap-1', className)}>
      {shown.map((t) => {
        const matched = lower.has(t.label.toLowerCase());
        if (t.kind !== 'school' && flaggedSet.has(t.label)) {
          return (
            <span
              key={`${t.kind}-${t.label}`}
              title="AI thinks this tag may not match the club's description"
              className="inline-flex max-w-full items-center gap-1 break-words rounded-[var(--c3-style-border-radius-4)] border border-dashed border-[var(--c3-style-basic-border-warning)] bg-[var(--c3-style-basic-bg-warning)] px-1.5 py-0.5 text-c3-regular-label-l3 text-[var(--c3-style-basic-fg-warning)] [&_svg]:size-3"
            >
              <TriangleAlert aria-hidden />
              {t.label}
              <span className="sr-only"> (may not match the description)</span>
            </span>
          );
        }
        const icon = t.kind === 'school' ? <GraduationCap aria-hidden /> : undefined;
        const title = t.kind === 'school' ? `Affiliated with ${t.label}` : undefined;
        if (matched) {
          return (
            <span
              key={`${t.kind}-${t.label}`}
              title={title}
              className="inline-flex max-w-full items-center gap-1 break-words rounded-[var(--c3-style-border-radius-4)] border border-[var(--wv-maize)] bg-[var(--wv-maize-soft)] px-1.5 py-0.5 text-c3-regular-label-l3 text-[var(--wv-maize-ink)] [&_svg]:size-3"
            >
              {icon}
              {t.label}
            </span>
          );
        }
        return (
          <Badge
            key={`${t.kind}-${t.label}`}
            size="sm"
            shape="rounded"
            variant={t.kind === 'theme' || t.kind === 'school' ? 'outline' : 'soft'}
            appearance={t.kind === 'type' || t.kind === 'school' ? 'accent' : 'secondary'}
            leadingIcon={icon}
            title={title}
            className={CHIP_WRAP}
          >
            {t.label}
          </Badge>
        );
      })}
      {hidden > 0 && (
        <Badge size="sm" shape="rounded" variant="outline" appearance="secondary">
          +{hidden}
        </Badge>
      )}
    </div>
  );
}

export function RecruitingBadge({ status }: { status?: RecruitingStatus }) {
  if (!status) return null;
  return (
    <Badge size="sm" variant="soft" appearance={recruitingAppearance(status)}>
      {status === 'Rolling' ? 'Rolling recruitment' : `Recruiting: ${status}`}
    </Badge>
  );
}

export function ApplicationBadge({ status }: { status?: ApplicationStatus }) {
  if (!status) return null;
  return (
    <Badge size="sm" variant="solid" appearance={applicationAppearance(status)}>
      {status}
    </Badge>
  );
}

export function AttendanceBadge({ status }: { status?: AttendanceStatus }) {
  if (!status) return null;
  return (
    <Badge size="sm" variant="soft" appearance={attendanceAppearance(status)}>
      {status}
    </Badge>
  );
}

export function SectionTitle({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-c3-bold-label-l2 uppercase tracking-wide text-muted-foreground">{children}</h3>
      {action}
    </div>
  );
}

interface LinkRowProps {
  href?: string;
  icon: React.ReactNode;
  label: string;
}

/** An external link with an icon; renders nothing when `href` is empty. */
export function LinkRow({ href, icon, label }: LinkRowProps) {
  if (!href) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="group flex min-w-0 items-center gap-2 rounded-[var(--c3-style-border-radius-4)] border border-border bg-card px-3 py-2 text-sm text-foreground transition-colors hover:border-[var(--wv-blue-mid)] hover:bg-[var(--wv-blue-soft)]"
    >
      <span className="text-[var(--wv-blue-mid)] [&_svg]:size-4">{icon}</span>
      <span className="truncate">{label}</span>
      <ExternalLink className="ml-auto size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
    </a>
  );
}
