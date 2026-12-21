/*
 * Typed wrappers over c3Call for every backend call the UI makes.
 */

import axios from 'axios';

import { c3Call as rawC3Call } from '@/c3Action';
import {
  ApplicationStatus,
  AttendanceStatus,
  CalendarItem,
  CandidateStage,
  CandidateView,
  Club,
  ClubApplication,
  ClubCandidate,
  ClubContact,
  ClubEvent,
  ClubRecommendation,
  EventAttendance,
  StudentProfile,
  TagCatalog,
  TagFitCheck,
  EventRsvp,
  EventSaveResult,
  OutreachDraft,
  OutreachDraftSpec,
  OutreachMessage,
  OutreachPreview,
  OutreachSpec,
  OutreachTemplate,
  StudentNotification,
  MaizyChat,
  MaizyMessage,
  MaizyReply,
} from '@/Interfaces';

interface FetchResult<T> {
  objs?: T[];
  count?: number;
}

/**
 * Actions that are not safe to send twice: a retry could create a duplicate record, re-upload a file, push a status
 * again, or make Maizy answer the same message twice. Every other action the app uses is a read or an idempotent
 * merge/remove by a known id.
 */
const NOT_RETRYABLE = new Set([
  'create',
  'sendMessage',
  'uploadResume',
  'pushToStudent',
  'sendOutreach',
  'saveEvent',
  'cancel',
]);
const RETRY_DELAYS_MS = [800, 2000];

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/** Thrown when a request got no response at all, after any retries. */
export class ConnectionLostError extends Error {
  /** True when the action was sent once and not retried, so the server may still have carried it out. */
  readonly mayHaveSent: boolean;

  constructor(message: string, mayHaveSent: boolean) {
    super(message);
    this.name = 'ConnectionLostError';
    this.mayHaveSent = mayHaveSent;
  }
}

/** True when the request got no HTTP response at all (dropped connection, dev server reloading, offline). */
const isConnectionError = (err: unknown): boolean => axios.isAxiosError(err) && !err.response;

/**
 * `c3Call` that survives brief connection drops: safe actions are retried, and a final connection failure is
 * reported with an actionable message instead of axios's bare "Network Error".
 */
async function c3Call(...args: Parameters<typeof rawC3Call>): ReturnType<typeof rawC3Call> {
  const action = args[1];
  const retries = NOT_RETRYABLE.has(action) ? [] : RETRY_DELAYS_MS;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await rawC3Call(...args);
    } catch (err) {
      if (!isConnectionError(err)) throw err;
      if (attempt < retries.length) {
        await sleep(retries[attempt]);
        continue;
      }
      const wasSent = NOT_RETRYABLE.has(action);
      throw new ConnectionLostError(
        wasSent
          ? 'Lost the connection to WolverInvolved before it answered, so this may or may not have gone through. Check, then try again.'
          : "Couldn't reach WolverInvolved. Check your connection and try again; if it keeps happening, reload the page.",
        wasSent,
      );
    }
  }
}

/** Upper bound for list fetches. The directory is a few dozen clubs; this keeps every read bounded. */
const MAX_CLUBS = 200;
const MAX_ROWS = 500;

const CLUB_FIELDS =
  'id, name, synopsis, clubTypes, genres, themes, schoolAffiliations, recruitingStatus, applicationOpens, ' +
  'applicationDeadline, applicationLink, memberCount, meetingInfo, websiteUrl, instagramUrl, linkedinUrl, ' +
  'maizePagesUrl, interviewRounds, tagReviewUnrelated, tagReviewWarn';

const STUDENT_FIELDS =
  'id, name, uniqname, email, major, minor, schools, classYear, graduationTerm, interests, bio, linkedinUrl, ' +
  'resumeFileName, resumeContentType, resumeUploadedAt, hiddenFromRecruiters, resumeVisibleToRecruiters, ' +
  'clubEmailPreference';

/** Quotes a value for a C3 filter string. */
const q = (v: string): string => JSON.stringify(v);

async function fetchObjs<T>(typeName: string, spec: Record<string, unknown>): Promise<T[]> {
  const res = (await c3Call(typeName, 'fetch', null, [spec])) as FetchResult<T> | null;
  return res?.objs ?? [];
}

// ---------- Clubs ----------

export const fetchClubs = (): Promise<Club[]> =>
  fetchObjs<Club>('Club', {
    include: CLUB_FIELDS,
    order: 'ascending(name)',
    limit: MAX_CLUBS,
    offset: 0,
  });

export const fetchTagCatalog = async (): Promise<TagCatalog> => {
  const res = (await c3Call('Club', 'tagCatalog', null, [])) as Partial<TagCatalog> | null;
  return {
    clubTypes: res?.clubTypes ?? [],
    genres: res?.genres ?? [],
    themes: res?.themes ?? [],
    schoolAffiliations: res?.schoolAffiliations ?? [],
  };
};

export const fetchClubContacts = (clubId: string): Promise<ClubContact[]> =>
  fetchObjs<ClubContact>('Club.Contact', {
    filter: `club.id == ${q(clubId)}`,
    include: 'id, name, contactKind, contactRole, email, club.id',
    order: 'ascending(contactKind), ascending(name)',
    limit: 50,
    offset: 0,
  });

const EVENT_FIELDS =
  'id, name, eventKind, startTime, endTime, location, description, rsvpLink, capacity, cancelled, rsvpCount, ' +
  'club.id, club.name';

export const fetchClubEvents = (clubId: string): Promise<ClubEvent[]> =>
  fetchObjs<ClubEvent>('Club.RecruitmentEvent', {
    filter: `club.id == ${q(clubId)}`,
    include: EVENT_FIELDS,
    order: 'ascending(startTime)',
    limit: 200,
    offset: 0,
  });

// ---------- Students ----------

export const fetchStudents = (): Promise<StudentProfile[]> =>
  fetchObjs<StudentProfile>('StudentProfile', {
    include: STUDENT_FIELDS,
    order: 'ascending(name)',
    limit: 100,
    offset: 0,
  });

export const saveStudent = async (student: Partial<StudentProfile> & { id: string }): Promise<void> => {
  const {
    id,
    name,
    uniqname,
    email,
    major,
    minor,
    schools,
    classYear,
    graduationTerm,
    interests,
    bio,
    linkedinUrl,
    hiddenFromRecruiters,
    resumeVisibleToRecruiters,
    clubEmailPreference,
  } = student;
  await c3Call(
    'StudentProfile',
    'merge',
    {
      id,
      name,
      uniqname,
      email,
      major,
      minor,
      schools: schools ?? [],
      classYear,
      graduationTerm,
      interests: interests ?? [],
      bio,
      linkedinUrl,
      hiddenFromRecruiters: Boolean(hiddenFromRecruiters),
      resumeVisibleToRecruiters: Boolean(resumeVisibleToRecruiters),
      clubEmailPreference: clubEmailPreference ?? 'All',
    },
    [
      {
        include:
          'name, uniqname, email, major, minor, schools, classYear, graduationTerm, interests, bio, linkedinUrl, ' +
          'hiddenFromRecruiters, resumeVisibleToRecruiters, clubEmailPreference',
      },
    ],
  );
};

export const createStudent = async (name: string): Promise<StudentProfile> => {
  const res = (await c3Call('StudentProfile', 'create', { name, interests: [], schools: [] }, [
    { returnInclude: 'id, name' },
  ])) as StudentProfile | null;
  if (!res?.id) throw new Error('Could not create the student profile.');
  return res;
};

export const fetchRecommendations = async (studentId: string, limit = 8): Promise<ClubRecommendation[]> => {
  const res = (await c3Call('StudentProfile', 'recommendedClubs', { id: studentId }, [limit])) as
    ClubRecommendation[] | null;
  return res ?? [];
};

export const uploadResume = async (studentId: string, file: File): Promise<StudentProfile> => {
  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      resolve(result.slice(result.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file.'));
    reader.readAsDataURL(file);
  });
  return (await c3Call('StudentProfile', 'uploadResume', { id: studentId }, [
    file.name,
    base64,
    file.type || 'application/octet-stream',
  ])) as StudentProfile;
};

export const fetchResumeDownloadUrl = async (studentId: string): Promise<string | null> =>
  ((await c3Call('StudentProfile', 'resumeDownloadUrl', { id: studentId }, [])) as string | null) ?? null;

export const fetchCalendarItems = async (
  studentId: string,
  rangeStart: Date,
  rangeEnd: Date,
  includeAllClubs: boolean,
): Promise<CalendarItem[]> => {
  const res = (await c3Call('StudentProfile', 'calendarItems', { id: studentId }, [
    rangeStart.toISOString(),
    rangeEnd.toISOString(),
    includeAllClubs,
  ])) as CalendarItem[] | null;
  return res ?? [];
};

// ---------- Applications (tracker) ----------

export const applicationId = (studentId: string, clubId: string): string => `app_${studentId}_${clubId}`;

export const fetchApplications = (studentId: string): Promise<ClubApplication[]> =>
  fetchObjs<ClubApplication>('StudentProfile.ClubApplication', {
    filter: `student.id == ${q(studentId)}`,
    include: `id, status, notes, clubUpdatedAt, meta.updated, student.id, ${CLUB_FIELDS.split(', ')
      .map((f) => `club.${f}`)
      .join(', ')}`,
    limit: MAX_ROWS,
    offset: 0,
  });

export const saveClubToTracker = async (studentId: string, clubId: string): Promise<void> => {
  await c3Call('StudentProfile.ClubApplication', 'merge', {
    id: applicationId(studentId, clubId),
    student: { id: studentId },
    club: { id: clubId },
    status: 'Saved',
  });
};

export const removeFromTracker = async (application: { id: string }): Promise<void> => {
  await c3Call('StudentProfile.ClubApplication', 'remove', {
    id: application.id,
  });
};

export const updateApplication = async (
  applicationIdValue: string,
  fields: { status?: ApplicationStatus; notes?: string },
): Promise<void> => {
  await c3Call('StudentProfile.ClubApplication', 'merge', { id: applicationIdValue, ...fields }, [
    { include: Object.keys(fields).join(', ') },
  ]);
};

// ---------- Attendance ----------

export const attendanceId = (studentId: string, eventId: string): string => `att_${studentId}_${eventId}`;

export const fetchAttendance = (studentId: string): Promise<EventAttendance[]> =>
  fetchObjs<EventAttendance>('StudentProfile.EventAttendance', {
    filter: `student.id == ${q(studentId)}`,
    include: 'id, status, confirmedByClub, student.id, recruitmentEvent.id',
    limit: MAX_ROWS,
    offset: 0,
  });

export const setAttendance = async (
  studentId: string,
  eventId: string,
  status: AttendanceStatus | null,
): Promise<void> => {
  const id = attendanceId(studentId, eventId);
  if (status === null) {
    await c3Call('StudentProfile.EventAttendance', 'remove', { id });
    return;
  }
  await c3Call('StudentProfile.EventAttendance', 'merge', {
    id,
    student: { id: studentId },
    recruitmentEvent: { id: eventId },
    status,
  });
};

// ---------- Recruiter portal ----------

/** Who a recruiter is looking at: students who showed interest in the club, or every student open to recruiters. */
export type CandidateScope = 'interested' | 'all';

export const candidateId = (clubId: string, studentId: string): string => `cand_${clubId}_${studentId}`;

const CANDIDATE_FIELDS = 'id, stage, interviewRound, recruiterNotes, pushedStatus, pushedAt, club.id, student.id';

export const fetchCandidatePool = async (clubId: string, scope: CandidateScope): Promise<CandidateView[]> => {
  const res = (await c3Call('Club', 'candidatePool', { id: clubId }, [scope])) as unknown;
  if (res == null) return [];
  if (!Array.isArray(res)) throw new Error('Unexpected response from Club.candidatePool.');
  return res as CandidateView[];
};

/** Creates or updates the club's pipeline record for a student and returns it. */
export const saveCandidate = async (
  clubId: string,
  studentId: string,
  fields: {
    stage: CandidateStage;
    interviewRound?: number;
    recruiterNotes?: string;
  },
): Promise<ClubCandidate> => {
  const id = candidateId(clubId, studentId);
  await c3Call('Club.Candidate', 'merge', { id, club: { id: clubId }, student: { id: studentId }, ...fields }, [
    { include: ['club', 'student', ...Object.keys(fields)].join(', ') },
  ]);
  return (await c3Call('Club.Candidate', 'get', { id }, [CANDIDATE_FIELDS])) as ClubCandidate;
};

export const pushCandidateToStudent = async (candidate: { id: string }): Promise<ClubCandidate> =>
  (await c3Call('Club.Candidate', 'pushToStudent', { id: candidate.id }, [])) as ClubCandidate;

export const fetchCandidateResumeUrl = async (clubId: string, studentId: string): Promise<string | null> =>
  ((await c3Call('Club', 'candidateResumeUrl', { id: clubId }, [{ id: studentId }])) as string | null) ?? null;

export const checkTagFit = async (clubId: string, synopsis: string, tags: string[]): Promise<TagFitCheck> =>
  (await c3Call('Club', 'tagFitCheck', { id: clubId }, [synopsis, tags])) as TagFitCheck;

/** Re-runs the stored AI tag review students see for these clubs (only clubs whose description or tags changed). */
export const refreshTagReviews = async (clubIds: string[]): Promise<number> =>
  ((await c3Call('Club', 'refreshTagReviews', null, [false, clubIds])) as number | null) ?? 0;

/** Club profile fields a recruiter edits. */
export type ClubProfileFields = Pick<
  Club,
  | 'name'
  | 'synopsis'
  | 'clubTypes'
  | 'genres'
  | 'themes'
  | 'schoolAffiliations'
  | 'recruitingStatus'
  | 'applicationOpens'
  | 'applicationDeadline'
  | 'applicationLink'
  | 'memberCount'
  | 'meetingInfo'
  | 'websiteUrl'
  | 'instagramUrl'
  | 'linkedinUrl'
  | 'maizePagesUrl'
  | 'interviewRounds'
>;

const CLUB_PROFILE_KEYS: (keyof ClubProfileFields)[] = [
  'name',
  'synopsis',
  'clubTypes',
  'genres',
  'themes',
  'schoolAffiliations',
  'recruitingStatus',
  'applicationOpens',
  'applicationDeadline',
  'applicationLink',
  'memberCount',
  'meetingInfo',
  'websiteUrl',
  'instagramUrl',
  'linkedinUrl',
  'maizePagesUrl',
  'interviewRounds',
];

export const saveClubProfile = async (clubId: string, fields: ClubProfileFields): Promise<void> => {
  const obj: Record<string, unknown> = { id: clubId };
  CLUB_PROFILE_KEYS.forEach((k) => {
    const v = fields[k];
    obj[k] = v === '' ? null : (v ?? null);
  });
  await c3Call('Club', 'merge', obj, [{ include: CLUB_PROFILE_KEYS.join(', ') }]);
};

export type ContactDraft = Omit<ClubContact, 'id' | 'club'> & { id?: string };

/** Writes the club's contact list: creates new rows, updates edited ones, and removes the ones that were deleted. */
export const saveClubContacts = async (
  clubId: string,
  original: ClubContact[],
  drafts: ContactDraft[],
): Promise<void> => {
  const keep = new Set(drafts.map((d) => d.id).filter(Boolean));
  const removed = original.filter((c) => !keep.has(c.id));
  await Promise.all(removed.map((c) => c3Call('Club.Contact', 'remove', { id: c.id })));
  await Promise.all(
    drafts.map((d) => {
      const body = {
        club: { id: clubId },
        name: d.name,
        contactKind: d.contactKind,
        contactRole: d.contactRole || null,
        email: d.email,
      };
      if (!d.id) return c3Call('Club.Contact', 'create', body);
      const before = original.find((c) => c.id === d.id);
      const changed =
        !before ||
        before.name !== d.name ||
        before.contactKind !== d.contactKind ||
        (before.contactRole ?? '') !== (d.contactRole ?? '') ||
        before.email !== d.email;
      return changed
        ? c3Call('Club.Contact', 'merge', { id: d.id, ...body }, [{ include: 'name, contactKind, contactRole, email' }])
        : Promise.resolve(null);
    }),
  );
};

// ---------- Maizy (AI guide) ----------

const MAIZY_MESSAGE_FIELDS = 'id, sequence, role, content, clubIds, studentIds, changes';

/** Who a Maizy chat belongs to: a student (student portal) or a club's recruiters (recruiter portal). */
export type MaizyOwner = { studentId: string } | { clubId: string };

const ownerFilter = (owner: MaizyOwner): string =>
  'studentId' in owner ? `student.id == ${q(owner.studentId)}` : `club.id == ${q(owner.clubId)}`;

/** The owner's most recent chat with Maizy, or null when they haven't talked to her yet. */
export const fetchLatestMaizyChat = async (owner: MaizyOwner): Promise<MaizyChat | null> => {
  const rows = await fetchObjs<MaizyChat>('MaizyChat', {
    filter: ownerFilter(owner),
    include: 'id, title, student.id, club.id',
    order: 'descending(meta.created)',
    limit: 1,
    offset: 0,
  });
  return rows[0] ?? null;
};

export const createMaizyChat = async (owner: MaizyOwner): Promise<MaizyChat> => {
  const obj = 'studentId' in owner ? { student: { id: owner.studentId } } : { club: { id: owner.clubId } };
  const res = (await c3Call('MaizyChat', 'create', obj)) as MaizyChat | null;
  if (!res?.id) throw new Error('Could not start a chat with Maizy.');
  return res;
};

/** Names of the students with these ids (for the candidate links under recruiter Maizy's replies). */
export const fetchStudentNames = async (ids: string[]): Promise<Map<string, string>> => {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (unique.length === 0) return new Map();
  const rows = await fetchObjs<Pick<StudentProfile, 'id' | 'name'>>('StudentProfile', {
    filter: `intersects(id, [${unique.map(q).join(', ')}])`,
    include: 'id, name',
    limit: unique.length,
    offset: 0,
  });
  return new Map(rows.map((s) => [s.id, s.name]));
};

/** The chat's visible messages (student and Maizy), oldest first. */
export const fetchMaizyMessages = (chatId: string): Promise<MaizyMessage[]> =>
  fetchObjs<MaizyMessage>('MaizyChat.Message', {
    filter: `chat.id == ${q(chatId)} && internal != true`,
    include: MAIZY_MESSAGE_FIELDS,
    order: 'ascending(sequence)',
    limit: 200,
    offset: 0,
  });

export const sendMaizyMessage = async (chatId: string, text: string): Promise<MaizyReply> => {
  const res = (await c3Call('MaizyChat', 'sendMessage', { id: chatId }, [text])) as MaizyReply | null;
  if (!res) throw new Error('Maizy did not reply.');
  return { ...res, messages: res.messages ?? [] };
};

// ---------- Recruiter calendar ----------

/** Fields a recruiter edits on an event. `id` is empty for a new event. */
export type EventDraft = Pick<
  ClubEvent,
  'name' | 'eventKind' | 'startTime' | 'endTime' | 'location' | 'description' | 'rsvpLink' | 'capacity'
> & { id?: string };

export const saveClubEvent = async (
  clubId: string,
  event: EventDraft,
  notifyStudents: boolean,
  sendEmail: boolean,
): Promise<EventSaveResult> =>
  (await c3Call('Club', 'saveEvent', { id: clubId }, [event, notifyStudents, sendEmail])) as EventSaveResult;

export const cancelClubEvent = async (
  eventId: string,
  note: string,
  sendEmail: boolean,
): Promise<OutreachMessage | null> =>
  ((await c3Call('Club.RecruitmentEvent', 'cancel', { id: eventId }, [note, sendEmail])) as OutreachMessage | null) ??
  null;

export const fetchEventRsvps = async (clubId: string, eventId: string): Promise<EventRsvp[]> => {
  const res = (await c3Call('Club', 'eventRsvps', { id: clubId }, [{ id: eventId }])) as EventRsvp[] | null;
  return Array.isArray(res) ? res : [];
};

export const checkInStudent = async (
  clubId: string,
  eventId: string,
  studentId: string,
  status: AttendanceStatus,
): Promise<EventAttendance> =>
  (await c3Call('Club', 'checkIn', { id: clubId }, [{ id: eventId }, { id: studentId }, status])) as EventAttendance;

// ---------- Outreach ----------

export const fetchOutreachTemplates = async (clubId: string): Promise<OutreachTemplate[]> => {
  const res = (await c3Call('Club', 'outreachTemplates', { id: clubId }, [])) as OutreachTemplate[] | null;
  return Array.isArray(res) ? res : [];
};

/** Creates a template (no id) or updates one, and returns its id. */
export const saveOutreachTemplate = async (
  clubId: string,
  template: Omit<OutreachTemplate, 'id' | 'club'> & { id?: string },
): Promise<string> => {
  const body = {
    club: { id: clubId },
    name: template.name,
    templateKind: template.templateKind,
    subject: template.subject,
    body: template.body,
  };
  if (template.id) {
    await c3Call('Club.OutreachTemplate', 'merge', { id: template.id, ...body }, [
      { include: 'name, templateKind, subject, body' },
    ]);
    return template.id;
  }
  const res = (await c3Call('Club.OutreachTemplate', 'create', body, [{ returnInclude: 'id' }])) as {
    id?: string;
  } | null;
  if (!res?.id) throw new Error('Could not save the template.');
  return res.id;
};

export const removeOutreachTemplate = async (templateId: string): Promise<void> => {
  await c3Call('Club.OutreachTemplate', 'remove', { id: templateId });
};

export const draftOutreach = async (clubId: string, spec: OutreachDraftSpec): Promise<OutreachDraft> =>
  (await c3Call('Club', 'draftOutreach', { id: clubId }, [spec])) as OutreachDraft;

export const previewOutreach = async (clubId: string, spec: OutreachSpec): Promise<OutreachPreview> =>
  (await c3Call('Club', 'previewOutreach', { id: clubId }, [spec])) as OutreachPreview;

export const sendOutreach = async (clubId: string, spec: OutreachSpec): Promise<OutreachMessage> =>
  (await c3Call('Club', 'sendOutreach', { id: clubId }, [spec])) as OutreachMessage;

export const fetchOutreachMessages = (clubId: string): Promise<OutreachMessage[]> =>
  fetchObjs<OutreachMessage>('Club.OutreachMessage', {
    filter: `club.id == ${q(clubId)}`,
    include:
      'id, messageKind, subject, body, audience, audienceLabel, event.id, event.name, sendEmail, sentAt, ' +
      'recipientCount, emailedCount, emailDelivery, emailError, club.id',
    order: 'descending(sentAt)',
    limit: 100,
    offset: 0,
  });

// ---------- Student notifications ----------

export const fetchNotifications = (studentId: string): Promise<StudentNotification[]> =>
  fetchObjs<StudentNotification>('StudentProfile.Notification', {
    filter: `student.id == ${q(studentId)}`,
    include:
      'id, messageKind, title, body, readAt, emailStatus, meta.created, club.id, club.name, event.id, student.id',
    order: 'descending(meta.created)',
    limit: 50,
    offset: 0,
  });

/** Marks the given notifications read (every unread one when `ids` is empty). */
export const markNotificationsRead = async (studentId: string, ids: string[]): Promise<number> =>
  ((await c3Call('StudentProfile', 'markNotificationsRead', { id: studentId }, [ids])) as number | null) ?? 0;
