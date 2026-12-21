/*
 * RSVP + attendance confirmation for one recruiting event.
 *  - Upcoming: RSVP → Going (and cancel). Full or cancelled events take no new RSVPs.
 *  - Past and RSVP'd: "Did you go?" → Attended / Not Attended.
 *  - Past and confirmed: shows the result with a menu to change it, unless the club checked the student in.
 */

import { useState } from 'react';
import { BadgeCheck, Ban, Check, ChevronDown, X } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import MenuButton from '@/components/MenuButton';
import { useErrorBoundary } from '@/components/ErrorBoundary/ErrorBoundary';
import { AttendanceStatus } from '@/Interfaces';
import { isPast } from '@/lib/format';
import { Badge } from '@/components/ui/badge';
import { AttendanceBadge } from './ClubBits';

interface AttendanceControlProps {
  startTime: string;
  status?: AttendanceStatus;
  onChange: (status: AttendanceStatus | null) => Promise<void>;
  /** The club cancelled the event. */
  cancelled?: boolean;
  /** The event reached its RSVP limit. */
  full?: boolean;
  /** The club checked the student in; attendance can no longer be changed. */
  confirmedByClub?: boolean;
}

export default function AttendanceControl({
  startTime,
  status,
  onChange,
  cancelled = false,
  full = false,
  confirmedByClub = false,
}: AttendanceControlProps) {
  const { reportError } = useErrorBoundary();
  const [busy, setBusy] = useState<AttendanceStatus | 'clear' | null>(null);
  const past = isPast(startTime);

  const apply = async (next: AttendanceStatus | null) => {
    setBusy(next ?? 'clear');
    try {
      await onChange(next);
    } catch (err) {
      reportError(err);
    } finally {
      setBusy(null);
    }
  };

  if (cancelled) {
    return (
      <Badge size="sm" variant="soft" appearance="danger" leadingIcon={<Ban />}>
        Cancelled
      </Badge>
    );
  }

  if (confirmedByClub && status) {
    return (
      <span className="inline-flex items-center gap-1" title="The club confirmed this at check-in">
        <AttendanceBadge status={status} />
        <span className="inline-flex items-center gap-0.5 text-xs text-muted-foreground">
          <BadgeCheck className="size-3.5" aria-hidden /> Confirmed by club
        </span>
      </span>
    );
  }

  if (!past) {
    if (status !== 'Going' && full) {
      return (
        <Badge size="sm" variant="outline" appearance="secondary">
          Full
        </Badge>
      );
    }
    return status === 'Going' ? (
      <div className="flex items-center gap-1">
        <AttendanceBadge status="Going" />
        <Button size="sm" variant="ghost" appearance="secondary" loading={busy === 'clear'} onClick={() => apply(null)}>
          Cancel RSVP
        </Button>
      </div>
    ) : (
      <Button size="sm" variant="outline" appearance="accent" loading={busy === 'Going'} onClick={() => apply('Going')}>
        RSVP
      </Button>
    );
  }

  if (status === 'Attended' || status === 'Not Attended') {
    return (
      <DropdownMenu align="end">
        <DropdownMenuTrigger>
          <MenuButton
            size="sm"
            variant="ghost"
            appearance="secondary"
            trailingIcon={<ChevronDown />}
            aria-label="Change attendance"
          >
            <AttendanceBadge status={status} />
          </MenuButton>
        </DropdownMenuTrigger>
        <DropdownMenuItem label="Attended" leftIcon={<Check />} onSelect={() => apply('Attended')} />
        <DropdownMenuItem label="Not attended" leftIcon={<X />} onSelect={() => apply('Not Attended')} />
        <DropdownMenuItem label="Clear" onSelect={() => apply(null)} />
      </DropdownMenu>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-1">
      {status === 'Going' && (
        <span className="text-xs font-medium text-[var(--c3-style-basic-fg-warning)]">Did you go?</span>
      )}
      <Button
        size="sm"
        variant="outline"
        appearance="success"
        leadingIcon={<Check />}
        loading={busy === 'Attended'}
        onClick={() => apply('Attended')}
      >
        Attended
      </Button>
      {status === 'Going' && (
        <Button
          size="sm"
          variant="ghost"
          appearance="danger"
          leadingIcon={<X />}
          loading={busy === 'Not Attended'}
          onClick={() => apply('Not Attended')}
        >
          Didn&apos;t go
        </Button>
      )}
    </div>
  );
}
