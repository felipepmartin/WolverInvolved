/*
 * Domain interfaces for WolverInvolved. Each mirrors a C3 type in `<pkg>/src/`.
 */

/** Values of `Club.RecruitingStatus`. */
export type RecruitingStatus = 'Open' | 'Upcoming' | 'Rolling' | 'Closed';

/** Values of `StudentProfile.ClubApplication.Status`. */
export type ApplicationStatus = 'Saved' | 'Applied' | 'Interviewing' | 'Offer' | 'Accepted' | 'Rejected';

/** Values of `StudentProfile.EventAttendance.Status`. */
export type AttendanceStatus = 'Going' | 'Attended' | 'Not Attended';

/** Values of `StudentProfile.ClassYear`. */
export type ClassYear = 'Freshman' | 'Sophomore' | 'Junior' | 'Senior' | 'Graduate';

export const APPLICATION_STATUSES: ApplicationStatus[] = [
  'Saved',
  'Applied',
  'Interviewing',
  'Offer',
  'Accepted',
  'Rejected',
];

export const CLASS_YEARS: ClassYear[] = ['Freshman', 'Sophomore', 'Junior', 'Senior', 'Graduate'];

export interface Ref {
  id: string;
}

/** `Club` entity. */
export interface Club {
  id: string;
  name: string;
  synopsis?: string;
  clubTypes?: string[];
  genres?: string[];
  themes?: string[];
  /** U-M schools/colleges the club is affiliated with, e.g. "Ross", "LSA". Empty when open to every school. */
  schoolAffiliations?: string[];
  recruitingStatus?: RecruitingStatus;
  applicationOpens?: string;
  applicationDeadline?: string;
  applicationLink?: string;
  memberCount?: number;
  meetingInfo?: string;
  websiteUrl?: string;
  instagramUrl?: string;
  linkedinUrl?: string;
  maizePagesUrl?: string;
  /** Interview round names in order; recruiters move candidates through them. */
  interviewRounds?: string[];
  /** Tags an AI review found don't match the saved description (shown to students when `tagReviewWarn`). */
  tagReviewUnrelated?: string[];
  /** True when enough saved tags seem unrelated to the description that students are warned. */
  tagReviewWarn?: boolean;
}

/** `Club.Contact` entity. */
export interface ClubContact {
  id: string;
  name: string;
  club: Ref;
  contactKind: 'General' | 'Person';
  contactRole?: string;
  email: string;
}

/** `Club.RecruitmentEvent` entity. */
export interface ClubEvent {
  id: string;
  name: string;
  club: Ref & { name?: string };
  eventKind?: string;
  startTime: string;
  endTime?: string;
  location?: string;
  description?: string;
  rsvpLink?: string;
  /** RSVP limit; empty means none. */
  capacity?: number;
  /** True when the club cancelled the event. */
  cancelled?: boolean;
  /** How many students RSVP'd (calc field). */
  rsvpCount?: number;
}

/** `Club.TagCatalog` value. */
export interface TagCatalog {
  clubTypes: string[];
  genres: string[];
  themes: string[];
  /** Every standard U-M school/college plus any other affiliation a club uses. */
  schoolAffiliations: string[];
}

/** `Club.Recommendation` value. */
export interface ClubRecommendation {
  club: Club;
  score: number;
  matchPercent: number;
  /** Share of the club's tags matching the student's interests, 0-1. */
  tagScore: number;
  /** AI meaning similarity to the student's interests/major/bio, 0-1 (closest club = 1). */
  meaningScore: number;
  matchedInterests: string[];
  /** The sentence in the club's description closest in meaning to the student's profile. */
  closestPassage?: string;
}

/** `StudentProfile` entity. */
export interface StudentProfile {
  id: string;
  name: string;
  uniqname?: string;
  email?: string;
  major?: string;
  minor?: string;
  /** U-M schools/colleges the student is enrolled in, e.g. ["Ross"]; matched against `Club.schoolAffiliations`. */
  schools?: string[];
  classYear?: ClassYear;
  graduationTerm?: string;
  interests?: string[];
  bio?: string;
  linkedinUrl?: string;
  resumeFileName?: string;
  resumeContentType?: string;
  resumeUploadedAt?: string;
  /** Only clubs the student saved or RSVP'd to can see the profile. */
  hiddenFromRecruiters?: boolean;
  /** Any club that can see the profile may open the resume. */
  resumeVisibleToRecruiters?: boolean;
  /** Which club messages the student also wants by email; empty means All. */
  clubEmailPreference?: ClubEmailPreference;
}

/** `StudentProfile.ClubApplication` entity. */
export interface ClubApplication {
  id: string;
  student: Ref;
  club: Club;
  status: ApplicationStatus;
  notes?: string;
  /** Set when the club pushed this status from its recruiter portal. */
  clubUpdatedAt?: string;
  meta?: { updated?: string };
}

/** `StudentProfile.EventAttendance` entity. */
export interface EventAttendance {
  id: string;
  student: Ref;
  recruitmentEvent: Ref;
  status: AttendanceStatus;
  /** True when the club checked the student in; the student can no longer change it. */
  confirmedByClub?: boolean;
}

/** `StudentProfile.CalendarItem` value. */
export interface CalendarItem {
  itemId: string;
  itemKind: 'Event' | 'Deadline';
  title: string;
  clubId: string;
  clubName: string;
  eventKind?: string;
  startTime: string;
  endTime?: string;
  location?: string;
  description?: string;
  link?: string;
  attendanceStatus?: AttendanceStatus;
  applicationStatus?: ApplicationStatus;
  cancelled?: boolean;
  confirmedByClub?: boolean;
  capacity?: number;
  rsvpCount?: number;
}

// ---------- Recruiter portal ----------

/** Values of `Club.Candidate.Stage` (the club's private pipeline). */
export type CandidateStage = 'New' | 'Contacted' | 'Applied' | 'Interviewing' | 'Offer' | 'Accepted' | 'Rejected';

/** `Club.Candidate` entity: a student in a club's pipeline. */
export interface ClubCandidate {
  id: string;
  club: Ref;
  student: Ref;
  stage: CandidateStage;
  /** 1-based index into `Club.interviewRounds` while `stage` is Interviewing. */
  interviewRound?: number;
  recruiterNotes?: string;
  /** The student-facing status last pushed to the student's tracker. */
  pushedStatus?: ApplicationStatus;
  pushedAt?: string;
}

/** `Club.CandidateView` value: one student as a club recruiter sees them. */
export interface CandidateView {
  student: StudentProfile;
  matchPercent: number;
  tagScore: number;
  meaningScore: number;
  matchedInterests?: string[];
  closestPassage?: string;
  saved?: boolean;
  studentStatus?: ApplicationStatus;
  rsvpCount?: number;
  attendedCount?: number;
  rsvpEvents?: string[];
  candidate?: ClubCandidate;
  hasResume?: boolean;
  resumeVisible?: boolean;
  openToAllClubs?: boolean;
}

/** `Club.TagFitCheck` value: the AI review of a club's tags. */
export interface TagFitCheck {
  tagCount: number;
  unrelatedTags?: string[];
  warn?: boolean;
  checked?: boolean;
  message?: string;
}

export const RECRUITING_STATUSES: RecruitingStatus[] = ['Open', 'Upcoming', 'Rolling', 'Closed'];

/** `MaizyChat` entity: one conversation with Maizy, owned by a student or by a club's recruiters. */
export interface MaizyChat {
  id: string;
  title?: string;
  student?: Ref;
  club?: Ref;
}

/** Values of `MaizyChat.Change.Kind`: what Maizy changed, which decides where the change is visible. */
export type MaizyChangeKind =
  | 'Tracker Updated'
  | 'Tracker Removed'
  | 'Event Attendance'
  | 'Profile Interests'
  | 'Club Profile'
  | 'Club Event'
  | 'Candidate'
  | 'Outreach Draft';

/** `MaizyChat.Change.Outreach` value: a message Maizy drafted for a club (never sent by her). */
export interface MaizyOutreachDraft {
  messageKind: OutreachKind;
  subject: string;
  body: string;
  audience?: OutreachAudience;
  eventId?: string;
  stage?: CandidateStage;
  interviewRound?: number;
  studentIds?: string[];
  recipientCount?: number;
  emailCount?: number;
}

/** `MaizyChat.Change` value: one change Maizy made, with what it touched. */
export interface MaizyChange {
  summary: string;
  kind: MaizyChangeKind;
  clubId?: string;
  eventId?: string;
  studentId?: string;
  outreach?: MaizyOutreachDraft;
}

/** `MaizyChat.Message` entity (only non-internal messages are shown). */
export interface MaizyMessage {
  id: string;
  sequence: number;
  role: 'User' | 'Assistant' | 'Tool';
  content?: string;
  clubIds?: string[];
  studentIds?: string[];
  changes?: MaizyChange[];
}

/** `MaizyChat.Reply` value. */
export interface MaizyReply {
  messages: MaizyMessage[];
  trackerChanged?: boolean;
  profileChanged?: boolean;
  clubChanged?: boolean;
  eventsChanged?: boolean;
  candidatesChanged?: boolean;
}

// ---------- Recruiter calendar, outreach, and student notifications ----------

/** Values of `StudentProfile.ClubEmailPreference`. */
export type ClubEmailPreference = 'All' | 'Updates Only' | 'None';

/** Values of `Club.OutreachMessage.Kind`. */
export type OutreachKind =
  | 'Event Announcement'
  | 'Event Update'
  | 'Event Cancellation'
  | 'Application Announcement'
  | 'Application Round'
  | 'Profile Match'
  | 'General';

/** Kinds a recruiter can pick for a template or a message (updates and cancellations are sent automatically). */
export const OUTREACH_KINDS: OutreachKind[] = [
  'Event Announcement',
  'Application Announcement',
  'Application Round',
  'Profile Match',
  'General',
];

/** Values of `Club.OutreachMessage.Audience`. */
export type OutreachAudience = 'Event RSVPs' | 'Saved' | 'Pipeline Stage' | 'Interested' | 'Selected Students';

/** Values of `Club.EmailConfig.Delivery`. */
export type EmailDelivery = 'Simulate' | 'Test Inbox' | 'Live';

/** Values of `StudentProfile.Notification.EmailStatus`. */
export type EmailStatus =
  | 'Sent'
  | 'Sent to Test Inbox'
  | 'Simulated'
  | 'In-App Only'
  | 'No Interest Shown'
  | 'Student Settings'
  | 'No Email Address'
  | 'Failed';

/** Values of `Club.OutreachDraftSpec.Tone`. */
export type OutreachTone = 'Friendly' | 'Professional' | 'Excited';

/** Values of `Club.RecruitmentEvent.Kind`. */
export const EVENT_KINDS = ['Mass Meeting', 'Info Session', 'Coffee Chat', 'Workshop', 'Social'];

/** `Club.OutreachTemplate` entity. */
export interface OutreachTemplate {
  id: string;
  name: string;
  club?: Ref;
  templateKind: OutreachKind;
  subject: string;
  body: string;
}

/** `Club.OutreachMessage` entity: a message a club sent. */
export interface OutreachMessage {
  id: string;
  club: Ref;
  messageKind: OutreachKind;
  subject: string;
  body: string;
  audience: OutreachAudience;
  audienceLabel?: string;
  event?: Ref & { name?: string };
  sendEmail?: boolean;
  sentAt: string;
  recipientCount?: number;
  emailedCount?: number;
  emailDelivery?: EmailDelivery;
  emailError?: string;
}

/** `Club.OutreachSpec` value: what to send and to whom. */
export interface OutreachSpec {
  messageKind: OutreachKind;
  subject: string;
  body: string;
  audience: OutreachAudience;
  event?: Ref;
  stage?: CandidateStage;
  interviewRound?: number;
  studentIds?: string[];
  sendEmail?: boolean;
  senderContact?: Ref;
  template?: Ref;
  aiPersonalize?: boolean;
  personalLines?: Record<string, string>;
}

/** `Club.OutreachPreview.Recipient` value. */
export interface OutreachRecipient {
  studentId: string;
  studentName: string;
  subject: string;
  body: string;
  emailAllowed?: boolean;
  emailStatus?: EmailStatus;
}

/** `Club.OutreachPreview` value. */
export interface OutreachPreview {
  recipients?: OutreachRecipient[];
  emailCount?: number;
  personalLines?: Record<string, string>;
  emailDelivery?: EmailDelivery;
  testInbox?: string;
}

/** `Club.OutreachDraftSpec` value. */
export interface OutreachDraftSpec {
  messageKind: OutreachKind;
  prompt?: string;
  tone?: OutreachTone;
  event?: Ref;
  roundName?: string;
  currentSubject?: string;
  currentBody?: string;
}

/** `Club.OutreachDraft` value. */
export interface OutreachDraft {
  subject?: string;
  body?: string;
}

/** `Club.RecruitmentEvent.Rsvp` value: one student on an event's RSVP list. */
export interface EventRsvp {
  student: StudentProfile;
  status: AttendanceStatus;
  confirmedByClub?: boolean;
  matchPercent: number;
  candidate?: ClubCandidate;
}

/** `Club.EventSaveResult` value. */
export interface EventSaveResult {
  event: ClubEvent;
  message?: OutreachMessage;
  changeSummary?: string;
}

/** `StudentProfile.Notification` entity. */
export interface StudentNotification {
  id: string;
  student: Ref;
  club: Ref & { name?: string };
  messageKind: OutreachKind;
  title: string;
  body?: string;
  event?: Ref;
  readAt?: string;
  emailStatus?: EmailStatus;
  meta?: { created?: string };
}
