/*
 * Display helpers: dates, status appearances, and calendar export (Google Calendar links and .ics files).
 */

import type { BadgeAppearance } from '@/components/ui/badge';
import {
  ApplicationStatus,
  AttendanceStatus,
  CalendarItem,
  Club,
  RecruitingStatus,
  StudentProfile,
} from '@/Interfaces';

const TIME_ZONE = 'America/Detroit';

/** The tags to highlight on a club for this student: their interests plus their U-M schools. */
export const studentMatchTerms = (student?: Pick<StudentProfile, 'interests' | 'schools'> | null): string[] => [
  ...(student?.interests ?? []),
  ...(student?.schools ?? []),
];

/**
 * The club's tags students are warned about: the ones the stored AI review flagged as not matching the description,
 * when it flagged enough to warn. Tags the club has since removed are dropped, and the warning is hidden when fewer
 * than two flagged tags remain (the review reruns shortly after a recruiter saves).
 */
export const flaggedClubTags = (
  club: Pick<Club, 'tagReviewWarn' | 'tagReviewUnrelated' | 'clubTypes' | 'themes' | 'genres'>,
): string[] => {
  if (!club.tagReviewWarn) return [];
  const current = new Set([...(club.clubTypes ?? []), ...(club.themes ?? []), ...(club.genres ?? [])]);
  const flagged = (club.tagReviewUnrelated ?? []).filter((t) => current.has(t));
  return flagged.length >= 2 ? flagged : [];
};

/** Every tag the AI tag review covers (types, themes, genres; school affiliations are left out). */
export const reviewedClubTags = (club: Pick<Club, 'clubTypes' | 'themes' | 'genres'>): string[] =>
  Array.from(new Set([...(club.clubTypes ?? []), ...(club.themes ?? []), ...(club.genres ?? [])]));

export const formatDate = (iso?: string): string =>
  iso
    ? new Date(iso).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        timeZone: TIME_ZONE,
      })
    : '—';

export const formatShortDate = (iso?: string): string =>
  iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: TIME_ZONE }) : '—';

export const formatTime = (iso?: string): string =>
  iso ? new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: TIME_ZONE }) : '';

export const formatWeekday = (iso?: string): string =>
  iso ? new Date(iso).toLocaleDateString('en-US', { weekday: 'short', timeZone: TIME_ZONE }) : '';

export const formatTimeRange = (start?: string, end?: string): string =>
  end ? `${formatTime(start)} – ${formatTime(end)}` : formatTime(start);

/** Whole days from now until `iso` (negative when in the past). */
export const daysUntil = (iso?: string): number | null => {
  if (!iso) return null;
  return Math.ceil((new Date(iso).getTime() - Date.now()) / 86_400_000);
};

export const isPast = (iso?: string): boolean => !!iso && new Date(iso).getTime() < Date.now();

/** "YYYY-MM-DD" key of a date in Ann Arbor time, for grouping calendar items by day. */
export const dayKey = (d: Date | string): string => {
  const date = typeof d === 'string' ? new Date(d) : d;
  return date.toLocaleDateString('en-CA', { timeZone: TIME_ZONE });
};

export const recruitingAppearance = (s?: RecruitingStatus): BadgeAppearance => {
  switch (s) {
    case 'Open':
      return 'success';
    case 'Upcoming':
      return 'warning';
    case 'Rolling':
      return 'info';
    default:
      return 'secondary';
  }
};

export const applicationAppearance = (s?: ApplicationStatus): BadgeAppearance => {
  switch (s) {
    case 'Applied':
      return 'info';
    case 'Interviewing':
      return 'warning';
    case 'Offer':
    case 'Accepted':
      return 'success';
    case 'Rejected':
      return 'danger';
    default:
      return 'accent';
  }
};

export const attendanceAppearance = (s?: AttendanceStatus): BadgeAppearance => {
  switch (s) {
    case 'Attended':
      return 'success';
    case 'Not Attended':
      return 'danger';
    default:
      return 'info';
  }
};

export const initials = (name?: string): string =>
  (name ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join('');

// ---------- Calendar export ----------

/** "20270112T000000Z" — the UTC basic format both Google Calendar and iCalendar accept. */
const utcStamp = (iso: string): string =>
  new Date(iso)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');

const endFor = (item: CalendarItem): string => {
  if (item.endTime) return item.endTime;
  // Deadlines and open-ended events get a 30-minute slot.
  return new Date(new Date(item.startTime).getTime() + 30 * 60_000).toISOString();
};

const describe = (item: CalendarItem): string =>
  [item.clubName, item.description, item.link ? `Link: ${item.link}` : ''].filter(Boolean).join('\n');

/** A link that opens Google Calendar's "add event" page pre-filled with this item. */
export const googleCalendarUrl = (item: CalendarItem): string => {
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: item.itemKind === 'Deadline' ? item.title : `${item.title} — ${item.clubName}`,
    dates: `${utcStamp(item.startTime)}/${utcStamp(endFor(item))}`,
    details: describe(item),
    location: item.location ?? '',
    ctz: TIME_ZONE,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
};

const icsEscape = (s: string): string =>
  s
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/([,;])/g, '\\$1');

/** Builds an iCalendar (.ics) file that Google Calendar, Apple Calendar, and Outlook can import. */
export const buildIcs = (items: CalendarItem[]): string => {
  const now = utcStamp(new Date().toISOString());
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//WolverInvolved//Recruiting Calendar//EN',
    'CALSCALE:GREGORIAN',
  ];
  items.forEach((item) => {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${item.itemId}@wolverinvolved`,
      `DTSTAMP:${now}`,
      `DTSTART:${utcStamp(item.startTime)}`,
      `DTEND:${utcStamp(endFor(item))}`,
      `SUMMARY:${icsEscape(item.itemKind === 'Deadline' ? item.title : `${item.title} — ${item.clubName}`)}`,
      `DESCRIPTION:${icsEscape(describe(item))}`,
    );
    if (item.location) lines.push(`LOCATION:${icsEscape(item.location)}`);
    lines.push('END:VEVENT');
  });
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
};

export const downloadTextFile = (fileName: string, content: string, mimeType: string): void => {
  const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
};
