/*
 * Student notifications: a bell in the top bar with an unread count, opening a list of messages from clubs
 * (announcements, event updates and cancellations, recruiting outreach). Polls once a minute.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell, CalendarDays, CalendarX2, CheckCheck, Mail, Megaphone, Sparkles, Users } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
import MenuButton from '@/components/MenuButton';
import { useErrorBoundary } from '@/components/ErrorBoundary/ErrorBoundary';
import { useStudent } from '@/contexts/student-context';
import { OutreachKind, StudentNotification } from '@/Interfaces';
import { fetchNotifications, markNotificationsRead } from '@/lib/api';
import { cn } from '@/lib/utils';

const POLL_MS = 60_000;

const KIND_ICON: Record<OutreachKind, typeof Bell> = {
  'Event Announcement': CalendarDays,
  'Event Update': CalendarDays,
  'Event Cancellation': CalendarX2,
  'Application Announcement': Megaphone,
  'Application Round': Users,
  'Profile Match': Sparkles,
  General: Megaphone,
};

const EMAILED = new Set(['Sent', 'Sent to Test Inbox', 'Simulated']);

const timeAgo = (iso?: string): string => {
  if (!iso) return '';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  return days < 7 ? `${days}d ago` : new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

export default function NotificationsBell() {
  const { reportError } = useErrorBoundary();
  const navigate = useNavigate();
  const { student } = useStudent();
  const [items, setItems] = useState<StudentNotification[]>([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const studentId = student?.id;

  const load = useCallback(async () => {
    if (!studentId) return [];
    return fetchNotifications(studentId);
  }, [studentId]);

  useEffect(() => {
    let cancelled = false;
    if (!studentId) {
      setItems([]);
      return undefined;
    }
    setLoading(true);
    const run = () =>
      load()
        .then((rows) => {
          if (!cancelled) setItems(rows);
        })
        .catch((err: unknown) => {
          if (!cancelled) reportError(err);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    void run();
    const timer = window.setInterval(() => void run(), POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [studentId, load, reportError]);

  // Refresh when the panel opens so a message a club just sent shows up.
  useEffect(() => {
    let cancelled = false;
    if (!open) return undefined;
    load()
      .then((rows) => {
        if (!cancelled) setItems(rows);
      })
      .catch((err: unknown) => {
        if (!cancelled) reportError(err);
      });
    return () => {
      cancelled = true;
    };
  }, [open, load, reportError]);

  const unread = useMemo(() => items.filter((n) => !n.readAt).length, [items]);

  const markRead = async (ids: string[]) => {
    if (!studentId) return;
    const now = new Date().toISOString();
    setItems((rows) =>
      rows.map((n) => (ids.length === 0 || ids.includes(n.id) ? { ...n, readAt: n.readAt ?? now } : n)),
    );
    try {
      await markNotificationsRead(studentId, ids);
    } catch (err) {
      reportError(err);
    }
  };

  const toggle = (n: StudentNotification) => {
    setExpandedId((id) => (id === n.id ? null : n.id));
    if (!n.readAt) void markRead([n.id]);
  };

  const openTarget = (n: StudentNotification) => {
    setOpen(false);
    navigate(
      n.event ? `/calendar?event=${encodeURIComponent(n.event.id)}` : `/clubs?club=${encodeURIComponent(n.club.id)}`,
    );
  };

  if (!student) return null;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <MenuButton
          variant="ghost"
          appearance="secondary"
          aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
          className="relative h-10 w-10 justify-center px-0"
        >
          <Bell className="size-5" />
          {unread > 0 && (
            <span className="absolute right-1 top-1 inline-flex min-w-4 items-center justify-center rounded-full bg-[var(--c3-style-basic-bg-danger-inverse)] px-1 text-[10px] font-semibold leading-4 text-[var(--c3-style-basic-fg-inverse)]">
              {unread > 9 ? '9+' : unread}
            </span>
          )}
        </MenuButton>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="flex max-h-[70vh] w-[380px] flex-col overflow-hidden rounded-[var(--c3-style-border-radius-6)] border border-border bg-card p-0 shadow-lg"
      >
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <div>
            <div className="text-sm font-semibold text-foreground">Notifications</div>
            <div className="text-xs text-muted-foreground">Messages from clubs you follow</div>
          </div>
          <Button
            size="sm"
            variant="ghost"
            appearance="secondary"
            leadingIcon={<CheckCheck />}
            disabled={unread === 0}
            onClick={() => void markRead([])}
          >
            Mark all read
          </Button>
        </div>
        <div className="flex-1 overflow-y-auto">
          {loading && items.length === 0 ? (
            <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
              <Spinner size="sm" /> Loading…
            </div>
          ) : items.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">
              No messages yet. Clubs you save or RSVP to can send you announcements here.
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {items.map((n) => {
                const Icon = KIND_ICON[n.messageKind] ?? Megaphone;
                const expanded = expandedId === n.id;
                return (
                  <li key={n.id} className={cn(!n.readAt && 'bg-[var(--wv-blue-soft)]')}>
                    <button type="button" onClick={() => toggle(n)} className="flex w-full gap-3 px-4 py-3 text-left">
                      <span
                        className={cn(
                          'mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full',
                          n.messageKind === 'Event Cancellation'
                            ? 'bg-[var(--c3-style-basic-bg-danger)] text-[var(--c3-style-basic-fg-danger)]'
                            : 'bg-[var(--wv-maize-soft)] text-[var(--wv-maize-ink)]',
                        )}
                      >
                        <Icon className="size-4" aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-start justify-between gap-2">
                          <span className={cn('text-sm text-foreground', !n.readAt && 'font-semibold')}>{n.title}</span>
                          {!n.readAt && (
                            <span
                              className="mt-1.5 size-2 shrink-0 rounded-full bg-[var(--wv-blue)]"
                              aria-label="Unread"
                            />
                          )}
                        </span>
                        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                          {n.club.name} · {timeAgo(n.meta?.created)}
                          {n.emailStatus && EMAILED.has(n.emailStatus) && (
                            <span className="inline-flex items-center gap-0.5" title="Also sent by email">
                              <Mail className="size-3" aria-hidden /> emailed
                            </span>
                          )}
                        </span>
                        {!expanded && n.body && (
                          <span className="mt-1 line-clamp-2 block text-xs text-muted-foreground">{n.body}</span>
                        )}
                      </span>
                    </button>
                    {expanded && (
                      <div className="flex flex-col gap-2 px-4 pb-3 pl-[60px]">
                        <p className="whitespace-pre-line text-sm text-foreground">{n.body}</p>
                        <Button
                          size="sm"
                          variant="outline"
                          appearance="accent"
                          className="self-start"
                          onClick={() => openTarget(n)}
                        >
                          {n.event ? 'View event' : `View ${n.club.name ?? 'club'}`}
                        </Button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
