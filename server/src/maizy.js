/*
 * Maizy, WolverInvolved's AI guide: a tool-calling chat loop over Claude. Ported from pkg80246f5f/src/MaizyChat.py.
 *
 * A student chat's tools act on the chat's own student and a recruiter chat's tools act on the chat's own club, never
 * on a student or club named by the model. In recruiter chats, changes that need the recruiter's approval are only
 * proposed (stored on MaizyChat.pendingActions) and carried out by confirm_actions in a later turn.
 */

import crypto from 'node:crypto';

import { chatTurn, describeAiError, textOf } from './ai.js';
import * as D from './domain.js';
import { localText, niceDate, parseLocal, todayText, ts } from './time.js';

let store;
export function initMaizy(s) {
  store = s;
}

const MAX_TOOL_ROUNDS = 6;
const list = (v) => (Array.isArray(v) ? v : []);
const newMsgId = () => `maizy_msg_${crypto.randomUUID().replace(/-/g, '')}`;
const fail = (m) => {
  throw new Error(m);
};

function fn(name, description, properties = {}, required = []) {
  return { name, description, input_schema: { type: 'object', properties, required } };
}

// =====================================================================================================================
// Student Maizy
// =====================================================================================================================

const PERSONA = `You are Maizy, the AI guide inside WolverInvolved, the University of Michigan club recruiting app. You're a \
junior at Michigan who is involved in a few clubs on campus, so you talk like a friendly, upbeat older student who \
knows how club recruiting works. Light Michigan flavor is welcome (an occasional "Go Blue!", mentions of the Diag, the \
Union, Festifall), but don't overdo it. Never use emojis.

How you help:
- Get to know what the student is looking for (interests, goals, how much time they have, what they want to learn). \
Ask one short question at a time when you need more to go on.
- Find clubs with your tools. Use recommend_clubs for "what fits me", and search_clubs for anything specific the \
student describes. Look up details with get_club_details before going deep on one club.
- Walk through matches clearly: for each club give its name in bold, one line on what it does, and why it fits THIS \
student, grounded in their interests, major, bio, or what they said in the chat. Mention the recruiting status and \
deadline when it matters. Suggest at most 3-4 clubs at once.
- End every reply with a clear next step or question (save a club, RSVP to an event, look at another option).

Tracker and RSVPs:
- When the student directly asks you to do something ("save Hack Blue", "mark it as applied", "RSVP me"), do it with \
your tools, then tell them what you changed.
- When the change is your own suggestion, or it removes something (remove_from_tracker, or changing a status to \
Rejected), ask first ("Want me to save it to your tracker?") and wait for a yes.
- Never change the student's profile interests without asking first.

Rules:
- Only talk about clubs, events, dates, links, and contacts that your tools returned. Never invent clubs, people, \
links, or deadlines. If something isn't in WolverInvolved, say so.
- Stay on clubs, recruiting, and campus involvement. If asked about something unrelated, kindly steer back.
- Keep replies short: a few sentences or a short bulleted list. Use Markdown (bold, bullets). No headings or tables.
- Write dashes as a real dash (—) or a colon, never as two hyphens.
- Use club ids only when calling tools; never show ids to the student.
- Dates are in Ann Arbor time. Today is {today}.`;

const clubSummary = (c) => ({
  club_id: c.id,
  name: c.name,
  types: list(c.clubTypes),
  themes: list(c.themes),
  genres: list(c.genres),
  school_affiliations: list(c.schoolAffiliations),
  recruiting_status: c.recruitingStatus,
  application_deadline: localText(c.applicationDeadline),
  members: c.memberCount,
});

class StudentSession {
  constructor(studentId) {
    this.studentId = studentId;
    this.changes = [];
    this.trackerChanged = false;
    this.profileChanged = false;
    this.clubsSeen = new Map();
  }

  changed(kind, summary, clubId = null, eventId = null) {
    this.changes.push({ summary, kind, clubId, eventId });
  }

  saw(c) {
    if (c?.id) this.clubsSeen.set(c.id, c.name);
  }

  resolveClub(ref) {
    ref = String(ref || '').trim();
    if (!ref) fail('Say which club.');
    let c = store.raw('Club', ref);
    if (!c) {
      const lower = ref.toLowerCase();
      const clubs = store.all('Club');
      const exact = clubs.filter((x) => (x.name || '').toLowerCase() === lower);
      const partial = clubs.filter((x) => (x.name || '').toLowerCase().includes(lower));
      const matches = exact.length ? exact : partial;
      if (matches.length > 1) fail(`Several clubs match "${ref}": ${matches.slice(0, 5).map((x) => x.name).join(', ')}.`);
      c = matches[0];
    }
    if (!c) fail(`No club in WolverInvolved matches "${ref}".`);
    this.saw(c);
    return c;
  }

  application(clubId) {
    return store.raw('StudentProfile.ClubApplication', `app_${this.studentId}_${clubId}`);
  }
}

const STUDENT_TOOLS = {
  get_my_profile_and_tracker(s) {
    const st = store.raw('StudentProfile', s.studentId);
    const tracker = store
      .where('StudentProfile.ClubApplication', (a) => a.student?.id === s.studentId)
      .map((a) => {
        const c = store.raw('Club', a.club.id) || {};
        s.saw(c);
        return {
          club_id: c.id, club: c.name, my_status: a.status, notes: a.notes,
          club_recruiting_status: c.recruitingStatus, deadline: localText(c.applicationDeadline),
        };
      });
    const rsvps = store
      .where('StudentProfile.EventAttendance', (a) => a.student?.id === s.studentId)
      .map((a) => {
        const e = store.raw('Club.RecruitmentEvent', a.recruitmentEvent.id) || {};
        return { event_id: e.id, event: e.name, club: store.raw('Club', e.club?.id)?.name, start: localText(e.startTime), status: a.status };
      });
    return {
      name: st.name, class_year: st.classYear, schools: list(st.schools), major: st.major, minor: st.minor,
      graduation: st.graduationTerm, interests: list(st.interests), bio: st.bio, has_resume: !!st.resumeFileName,
      tracker, event_rsvps: rsvps,
    };
  },

  recommend_clubs(s, args) {
    const limit = Math.max(1, Math.min(Number(args.limit) || 6, 10));
    const out = D.recommendedClubs(s.studentId, limit).map((r) => {
      s.saw(r.club);
      return {
        ...clubSummary(r.club), match_percent: r.matchPercent, shared_interests: list(r.matchedInterests),
        closest_description_sentence: r.closestPassage, in_my_tracker: s.application(r.club.id)?.status ?? null,
      };
    });
    return { recommendations: out, note: "Ranked by tag overlap with the student's interests plus meaning match between their profile and each club description." };
  },

  search_clubs(s, args) {
    const query = String(args.query || '').trim();
    if (!query) fail('A search query is required.');
    const out = [];
    for (const h of D.semanticSearch(query, 12)) {
      if (args.recruiting_status && h.club.recruitingStatus !== args.recruiting_status) continue;
      s.saw(h.club);
      out.push({
        ...clubSummary(h.club), similarity: Math.round(h.similarity * 1000) / 1000,
        closest_description_sentence: h.closestPassage, in_my_tracker: s.application(h.club.id)?.status ?? null,
      });
    }
    const limit = Math.max(1, Math.min(Number(args.limit) || 5, 10));
    return { results: out.slice(0, limit), note: 'Ordered by meaning similarity to the query, best first. Compare the results with each other: a club far below the top result is a weak match.' };
  },

  get_club_details(s, args) {
    const c = s.resolveClub(args.club);
    const contacts = store
      .where('Club.Contact', (k) => k.club?.id === c.id)
      .map((k) => ({ name: k.name, kind: k.contactKind, role: k.contactRole, email: k.email }));
    const events = store
      .where('Club.RecruitmentEvent', (e) => e.club?.id === c.id)
      .sort((a, b) => ts(a.startTime) - ts(b.startTime))
      .map((e) => ({
        event_id: e.id, name: e.name, kind: e.eventKind, start: localText(e.startTime), end: localText(e.endTime),
        location: e.location, description: e.description, cancelled: !!e.cancelled,
        my_rsvp: store.raw('StudentProfile.EventAttendance', `att_${s.studentId}_${e.id}`)?.status ?? null,
      }));
    const app = s.application(c.id);
    return {
      ...clubSummary(c), description: c.synopsis, meeting_info: c.meetingInfo, applications_open: localText(c.applicationOpens),
      application_link: c.applicationLink, website: c.websiteUrl, instagram: c.instagramUrl, linkedin: c.linkedinUrl,
      maize_pages: c.maizePagesUrl, recruitment_contacts: contacts, events,
      my_tracker_status: app?.status ?? null, my_notes: app?.notes ?? null,
    };
  },

  list_events(s, args) {
    const when = args.when || 'upcoming';
    const now = Date.now();
    let rows = store.all('Club.RecruitmentEvent').filter((e) => (when === 'upcoming' ? ts(e.startTime) >= now : ts(e.startTime) < now));
    if (when === 'upcoming' && args.days_ahead) rows = rows.filter((e) => ts(e.startTime) <= now + Number(args.days_ahead) * 86400_000);
    if (args.club) {
      const c = s.resolveClub(args.club);
      rows = rows.filter((e) => e.club?.id === c.id);
    } else if ((args.scope || 'my_clubs') === 'my_clubs') {
      const ids = new Set(store.where('StudentProfile.ClubApplication', (a) => a.student?.id === s.studentId).map((a) => a.club.id));
      if (!ids.size) return { events: [], note: 'The student has no saved clubs yet.' };
      rows = rows.filter((e) => ids.has(e.club?.id));
    }
    rows.sort((a, b) => (when === 'upcoming' ? ts(a.startTime) - ts(b.startTime) : ts(b.startTime) - ts(a.startTime)));
    return {
      events: rows.slice(0, 15).map((e) => {
        const c = store.raw('Club', e.club.id) || {};
        s.saw(c);
        const ev = store.get('Club.RecruitmentEvent', e.id);
        return {
          event_id: e.id, name: e.name, club: c.name, kind: e.eventKind, start: localText(e.startTime), end: localText(e.endTime),
          location: e.location, my_rsvp: store.raw('StudentProfile.EventAttendance', `att_${s.studentId}_${e.id}`)?.status ?? null,
          cancelled: !!e.cancelled, full: !!(e.capacity && ev.rsvpCount >= e.capacity),
        };
      }),
    };
  },

  save_club(s, args) {
    const c = s.resolveClub(args.club);
    if (s.application(c.id)) return { ok: true, note: `${c.name} is already in the tracker.` };
    store.create('StudentProfile.ClubApplication', { id: `app_${s.studentId}_${c.id}`, student: { id: s.studentId }, club: { id: c.id }, status: 'Saved' });
    s.trackerChanged = true;
    s.changed('Tracker Updated', `Saved ${c.name} to your tracker`, c.id);
    return { ok: true, status: 'Saved' };
  },

  set_application_status(s, args) {
    const c = s.resolveClub(args.club);
    const status = args.status;
    if (!['Saved', 'Applied', 'Interviewing', 'Offer', 'Accepted', 'Rejected'].includes(status)) fail(`Unknown status ${status}.`);
    const app = s.application(c.id);
    if (!app) store.create('StudentProfile.ClubApplication', { id: `app_${s.studentId}_${c.id}`, student: { id: s.studentId }, club: { id: c.id }, status });
    else store.merge('StudentProfile.ClubApplication', { id: app.id, status });
    s.trackerChanged = true;
    s.changed('Tracker Updated', `Moved ${c.name} to ${status}`, c.id);
    return { ok: true, status };
  },

  add_note(s, args) {
    const c = s.resolveClub(args.club);
    const note = String(args.note || '').trim();
    if (!note) fail('The note is empty.');
    const app = s.application(c.id);
    if (!app) fail(`${c.name} is not in the tracker yet. Save it first.`);
    const notes = app.notes ? `${app.notes}\n${note}` : note;
    store.merge('StudentProfile.ClubApplication', { id: app.id, notes });
    s.trackerChanged = true;
    s.changed('Tracker Updated', `Added a note to ${c.name}`, c.id);
    return { ok: true, notes };
  },

  remove_from_tracker(s, args) {
    const c = s.resolveClub(args.club);
    const app = s.application(c.id);
    if (!app) return { ok: true, note: `${c.name} was not in the tracker.` };
    store.remove('StudentProfile.ClubApplication', app.id);
    s.trackerChanged = true;
    s.changed('Tracker Removed', `Removed ${c.name} from your tracker`, c.id);
    return { ok: true };
  },

  set_event_attendance(s, args) {
    const e = store.get('Club.RecruitmentEvent', args.event_id || '');
    if (!e) fail('No event with that id. Look it up with get_club_details or list_events.');
    const c = store.raw('Club', e.club.id) || {};
    s.saw(c);
    const status = args.status;
    const attId = `att_${s.studentId}_${e.id}`;
    const existing = store.raw('StudentProfile.EventAttendance', attId);
    if (existing?.confirmedByClub) fail(`${c.name} already confirmed this attendance at check-in, so it can no longer be changed.`);
    if (e.cancelled && status === 'Going') fail(`${c.name} cancelled this event, so it no longer takes RSVPs.`);
    if (status === 'Going' && !existing && e.capacity && e.rsvpCount >= e.capacity) fail(`This event is full (${e.capacity} RSVPs).`);
    if (!status || status === 'None') {
      if (existing) store.remove('StudentProfile.EventAttendance', attId);
      s.changed('Event Attendance', `Cleared your RSVP for ${e.name} (${c.name})`, c.id, e.id);
    } else {
      store.merge('StudentProfile.EventAttendance', { id: attId, student: { id: s.studentId }, recruitmentEvent: { id: e.id }, status });
      const label = { Going: "RSVP'd to", Attended: 'Marked you attended at', 'Not Attended': 'Marked you not attended at' }[status] || 'Updated';
      s.changed('Event Attendance', `${label} ${e.name} (${c.name})`, c.id, e.id);
    }
    s.trackerChanged = true;
    return { ok: true, status: status && status !== 'None' ? status : null };
  },

  add_interests(s, args) {
    const add = list(args.interests).map((i) => String(i).trim()).filter(Boolean);
    if (!add.length) fail('No interests given.');
    const current = list(store.raw('StudentProfile', s.studentId).interests);
    const lower = new Set(current.map((i) => i.toLowerCase()));
    const fresh = add.filter((i) => !lower.has(i.toLowerCase()));
    if (fresh.length) {
      store.merge('StudentProfile', { id: s.studentId, interests: [...current, ...fresh] });
      s.profileChanged = true;
      s.changed('Profile Interests', `Added ${fresh.join(', ')} to your interests`);
    }
    return { ok: true, interests: [...current, ...fresh] };
  },
};

const CLUB_ARG = { type: 'string', description: 'Club id from a previous tool result (preferred) or the club name.' };
const STATUSES = ['Saved', 'Applied', 'Interviewing', 'Offer', 'Accepted', 'Rejected'];

const STUDENT_TOOL_SPECS = [
  fn('get_my_profile_and_tracker', "The student's profile (major, year, interests, bio), the clubs in their tracker with their status and notes, and their event RSVPs."),
  fn('recommend_clubs', 'Clubs ranked by fit for this student, from their profile interests and bio.', {
    limit: { type: 'integer', description: 'How many clubs, 1-10. Default 6.' },
  }),
  fn(
    'search_clubs',
    'Find clubs by meaning from a free-text description of what the student wants, e.g. "hands-on engineering with a sustainability angle" or "low time commitment, music".',
    {
      query: { type: 'string' },
      recruiting_status: { type: 'string', enum: ['Open', 'Upcoming', 'Rolling', 'Closed'], description: 'Only clubs with this recruiting status.' },
      limit: { type: 'integer', description: '1-10, default 5.' },
    },
    ['query'],
  ),
  fn('get_club_details', "Everything about one club: description, recruiting dates, application link, links, recruitment contacts, events (with the student's RSVP), and the student's tracker status.", { club: CLUB_ARG }, ['club']),
  fn("list_events", "Recruiting events with the student's RSVP status. Defaults to upcoming events for the clubs in their tracker.", {
    club: CLUB_ARG,
    scope: { type: 'string', enum: ['my_clubs', 'all'], description: 'Ignored when club is set.' },
    when: { type: 'string', enum: ['upcoming', 'past'] },
    days_ahead: { type: 'integer', description: 'Only upcoming events within this many days.' },
  }),
  fn('save_club', "Save a club to the student's tracker with status Saved.", { club: CLUB_ARG }, ['club']),
  fn('set_application_status', "Set the student's status for a club in their tracker (saves it first if needed). Ask before setting Rejected.", { club: CLUB_ARG, status: { type: 'string', enum: STATUSES } }, ['club', 'status']),
  fn('add_note', "Append a note to a club in the student's tracker.", { club: CLUB_ARG, note: { type: 'string' } }, ['club', 'note']),
  fn('remove_from_tracker', "Remove a club from the student's tracker. Always ask the student first.", { club: CLUB_ARG }, ['club']),
  fn(
    'set_event_attendance',
    'RSVP the student to an event (Going), confirm attendance after it happened (Attended / Not Attended), or clear the RSVP (None).',
    {
      event_id: { type: 'string', description: 'Event id from get_club_details or list_events.' },
      status: { type: 'string', enum: ['Going', 'Attended', 'Not Attended', 'None'] },
    },
    ['event_id', 'status'],
  ),
  fn('add_interests', "Add interests to the student's profile. Only after the student agreed.", { interests: { type: 'array', items: { type: 'string' } } }, ['interests']),
];

function studentSystemPrompt(st) {
  const tracker = store.where('StudentProfile.ClubApplication', (a) => a.student?.id === st.id).length;
  const schools = list(st.schools).length ? `, ${st.schools.join(' and ')}` : '';
  const about =
    `You are talking with ${st.name} (${st.classYear || ''} ${st.major || 'undeclared'}${schools}). Interests on their ` +
    `profile: ${list(st.interests).join(', ') || 'none yet'}. They have ${tracker} club(s) in their tracker. Call ` +
    'get_my_profile_and_tracker for details.';
  return `${PERSONA.replace('{today}', todayText())}\n\n${about}`;
}

// =====================================================================================================================
// Recruiter Maizy
// =====================================================================================================================

const PENDING_LIMIT = 10;
const STAGES = ['New', 'Contacted', 'Applied', 'Interviewing', 'Offer', 'Accepted', 'Rejected'];
const STUDENT_VISIBLE_STAGES = ['Applied', 'Interviewing', 'Offer', 'Accepted', 'Rejected'];
const EVENT_KINDS = ['Mass Meeting', 'Info Session', 'Coffee Chat', 'Workshop', 'Social'];
const OUTREACH_KINDS = ['Event Announcement', 'Event Update', 'Event Cancellation', 'Application Announcement', 'Application Round', 'Profile Match', 'General'];
const AUDIENCES = ['Interested', 'Saved', 'Event RSVPs', 'Pipeline Stage', 'Selected Students'];
const PLACEHOLDERS = ['studentFirstName', 'studentName', 'clubName', 'eventName', 'eventTime', 'eventLocation', 'eventDescription', 'applicationDeadline', 'applicationLink', 'roundName', 'matchReasons', 'senderName', 'senderEmail'];
const PROFILE_FIELDS = [
  ['name', 'name'], ['synopsis', 'description'], ['clubTypes', 'club types'], ['genres', 'genres'], ['themes', 'themes'],
  ['schoolAffiliations', 'school affiliations'], ['recruitingStatus', 'recruiting status'],
  ['applicationOpens', 'application open date'], ['applicationDeadline', 'application deadline'],
  ['applicationLink', 'application link'], ['memberCount', 'member count'], ['meetingInfo', 'meeting info'],
  ['websiteUrl', 'website'], ['instagramUrl', 'Instagram'], ['linkedinUrl', 'LinkedIn'],
  ['maizePagesUrl', 'Maize Pages link'], ['interviewRounds', 'interview rounds'],
];
const PROFILE_LABELS = Object.fromEntries(PROFILE_FIELDS);
const LIST_FIELDS = ['clubTypes', 'genres', 'themes', 'schoolAffiliations', 'interviewRounds'];
const DATE_FIELDS = ['applicationOpens', 'applicationDeadline'];
const TAG_FIELDS = ['clubTypes', 'genres', 'themes'];
const RECRUITING_STATUSES = ['Open', 'Upcoming', 'Rolling', 'Closed'];

function cleanList(values) {
  const out = [];
  const seen = new Set();
  for (const v of values || []) {
    const t = String(v).trim();
    if (t && !seen.has(t.toLowerCase())) {
      seen.add(t.toLowerCase());
      out.push(t);
    }
  }
  return out;
}

function stepLabel(stage, round, rounds) {
  if (stage === 'Interviewing') {
    const names = rounds.length ? rounds : ['Interview'];
    return names[Math.min(Math.max((round || 1) - 1, 0), names.length - 1)];
  }
  return stage || 'New';
}

const placeholdersIn = (text) => new Set([...String(text || '').matchAll(/\{([A-Za-z]+)\}/g)].map((m) => m[1]));

class RecruiterSession {
  constructor(clubId, clubName, turn, pending) {
    this.clubId = clubId;
    this.clubName = clubName;
    this.turn = turn;
    this.pending = pending;
    this.pendingDirty = false;
    this.changes = [];
    this.clubChanged = false;
    this.eventsChanged = false;
    this.candidatesChanged = false;
    this.studentsSeen = new Map();
    this._pool = null;
  }

  changed(kind, summary, eventId = null, studentId = null, outreach = null) {
    this.changes.push({ summary, kind, clubId: this.clubId, eventId, studentId, outreach });
  }

  club() {
    return store.raw('Club', this.clubId);
  }

  rounds() {
    return list(this.club().interviewRounds).filter((r) => r && r.trim());
  }

  pool() {
    if (!this._pool) this._pool = D.candidatePool(this.clubId, 'all');
    return this._pool;
  }

  resetPool() {
    this._pool = null;
  }

  resolveStudent(ref) {
    ref = String(ref || '').trim();
    if (!ref) fail('Say which student.');
    const pool = this.pool();
    let hit = pool.filter((v) => v.student.id === ref);
    if (!hit.length) {
      const lower = ref.toLowerCase();
      const exact = pool.filter((v) => (v.student.name || '').toLowerCase() === lower);
      hit = exact.length ? exact : pool.filter((v) => (v.student.name || '').toLowerCase().includes(lower) || lower === (v.student.uniqname || '').toLowerCase());
    }
    if (hit.length > 1) fail(`Several students match "${ref}": ${hit.slice(0, 5).map((v) => v.student.name).join(', ')}.`);
    if (!hit.length) fail(`No student ${this.clubName} can see matches "${ref}".`);
    this.studentsSeen.set(hit[0].student.id, hit[0].student.name);
    return hit[0];
  }

  resolveEvent(ref) {
    ref = String(ref || '').trim();
    if (!ref) fail('Say which event.');
    const rows = store.where('Club.RecruitmentEvent', (e) => e.club?.id === this.clubId).map((e) => store.get('Club.RecruitmentEvent', e.id));
    let hit = rows.filter((e) => e.id === ref);
    if (!hit.length) {
      const lower = ref.toLowerCase();
      const exact = rows.filter((e) => (e.name || '').toLowerCase() === lower);
      hit = exact.length ? exact : rows.filter((e) => (e.name || '').toLowerCase().includes(lower));
      const live = hit.filter((e) => !e.cancelled);
      if (hit.length > 1 && live.length === 1) hit = live;
    }
    if (hit.length > 1) {
      fail(`Several events match "${ref}": ${hit.slice(0, 5).map((e) => `${e.name} (${niceDate(e.startTime)})`).join(', ')}. Use list_club_events and pass the event id.`);
    }
    if (!hit.length) fail(`${this.clubName} has no event matching "${ref}".`);
    return hit[0];
  }

  propose(tool, args, summary) {
    const actionId = `act_${crypto.randomBytes(4).toString('hex')}`;
    const order = Math.max(0, ...Object.values(this.pending).map((a) => a.order || 0)) + 1;
    this.pending[actionId] = { tool, args, summary, turn: this.turn, order };
    const ids = Object.keys(this.pending).sort((a, b) => this.pending[a].order - this.pending[b].order);
    for (const old of ids.slice(0, Math.max(0, ids.length - PENDING_LIMIT))) delete this.pending[old];
    this.pendingDirty = true;
    return {
      needs_confirmation: true,
      action_id: actionId,
      will_do: summary,
      note: 'Nothing is saved yet. Show the recruiter what will change, ask for a yes, and end your reply. Call confirm_actions with this id after they agree in their next message.',
    };
  }
}

function candidateRow(s, v, detailed = false) {
  const st = v.student;
  const cand = v.candidate;
  s.studentsSeen.set(st.id, st.name);
  const row = {
    student_id: st.id, name: st.name, class_year: st.classYear, major: st.major, minor: st.minor, schools: list(st.schools),
    match_percent: v.matchPercent, shared_interests: list(v.matchedInterests), saved_club: !!v.saved,
    their_tracker_status: v.studentStatus ?? null, rsvps: list(v.rsvpEvents), attended_count: v.attendedCount || 0,
    pipeline_step: stepLabel(cand ? cand.stage : 'New', cand?.interviewRound, s.rounds()),
    has_resume: !!v.hasResume, resume_visible_to_club: !!v.resumeVisible,
  };
  if (detailed) {
    Object.assign(row, {
      email: st.email, uniqname: st.uniqname, graduation: st.graduationTerm, interests: list(st.interests), bio: st.bio,
      linkedin: st.linkedinUrl, closest_description_sentence: v.closestPassage,
      tag_score: Math.round((v.tagScore || 0) * 100) / 100, meaning_score: Math.round((v.meaningScore || 0) * 100) / 100,
      private_notes: cand?.recruiterNotes ?? null, status_pushed_to_student: cand?.pushedStatus ?? null,
      pushed_at: cand ? localText(cand.pushedAt) : null, open_to_all_clubs: !!v.openToAllClubs,
      pipeline_steps: ['New', 'Contacted', 'Applied', ...(s.rounds().length ? s.rounds() : ['Interview']), 'Offer', 'Accepted', 'Rejected'],
    });
  }
  return row;
}

function stageFrom(s, stage, round) {
  const text = String(stage || '').trim();
  const rounds = s.rounds();
  const ri = rounds.findIndex((r) => r.toLowerCase() === text.toLowerCase());
  if (ri >= 0) return ['Interviewing', ri + 1];
  const match = STAGES.find((x) => x.toLowerCase() === text.toLowerCase());
  if (!match) {
    fail(`Unknown stage "${text}". Use one of: ${['New', 'Contacted', 'Applied', ...(rounds.length ? rounds : ['Interviewing']), 'Offer', 'Accepted', 'Rejected'].join(', ')}.`);
  }
  if (match === 'Interviewing') {
    const n = Number(round || 1);
    if (rounds.length && !(n >= 1 && n <= rounds.length)) fail(`${s.clubName} has ${rounds.length} interview round(s).`);
    return ['Interviewing', n];
  }
  return [match, null];
}

function writeCandidate(clubId, studentId, fields) {
  const id = `cand_${clubId}_${studentId}`;
  if (!store.raw('Club.Candidate', id)) {
    store.create('Club.Candidate', { id, club: { id: clubId }, student: { id: studentId }, stage: 'New', ...fields });
  } else {
    store.merge('Club.Candidate', { id, ...fields }, Object.keys(fields));
  }
  return id;
}

async function audienceCounts(clubId, kind, audience, sendEmail, { eventId = null, stage = null, interviewRound = null, studentIds = null, subject = 'x', body = 'x' } = {}) {
  const preview = await D.previewOutreach(clubId, {
    messageKind: kind, subject: subject || 'x', body: body || 'x', audience, sendEmail: !!sendEmail,
    event: eventId ? { id: eventId } : null, stage, interviewRound, studentIds, aiPersonalize: false,
  });
  return [preview.recipients.length, preview.emailCount];
}

// ---------- Recruiter tool helpers ----------

function profileValue(field, value) {
  if (LIST_FIELDS.includes(field)) return cleanList(typeof value === 'string' ? value.split(',') : value);
  if (DATE_FIELDS.includes(field)) {
    const d = parseLocal(value, PROFILE_LABELS[field], field === 'applicationDeadline');
    return d ? d.toISOString() : null;
  }
  if (field === 'memberCount') {
    if (value === null || value === undefined || value === '') return null;
    const n = parseInt(value, 10);
    if (Number.isNaN(n) || n < 0) fail('Member count must be a number, 0 or more.');
    return n;
  }
  if (field === 'recruitingStatus') {
    const m = RECRUITING_STATUSES.find((x) => x.toLowerCase() === String(value || '').trim().toLowerCase());
    if (!m) fail(`Recruiting status must be one of ${RECRUITING_STATUSES.join(', ')}.`);
    return m;
  }
  const text = value !== null && value !== undefined ? String(value).trim() : '';
  if (field === 'name' && !text) fail('The club needs a name.');
  return text || null;
}

function same(field, a, b) {
  if (DATE_FIELDS.includes(field)) return ts(a) === ts(b);
  if (LIST_FIELDS.includes(field)) return JSON.stringify(list(a)) === JSON.stringify(list(b));
  return (a || null) === (b || null);
}

function shown(field, value) {
  if (DATE_FIELDS.includes(field)) return localText(value) || '(empty)';
  if (LIST_FIELDS.includes(field)) return list(value).join(', ') || '(empty)';
  return value !== null && value !== undefined && value !== '' ? value : '(empty)';
}

function eventFields(args, stored = null) {
  const pick = (key, field) => (key in args ? args[key] : stored ? stored[field] : null);
  const name = String(pick('name', 'name') || '').trim();
  if (!name) fail('Give the event a name.');
  const kind = pick('event_kind', 'eventKind');
  if (kind && !EVENT_KINDS.includes(kind)) fail(`Event kind must be one of ${EVENT_KINDS.join(', ')}.`);
  const start = 'start' in args ? parseLocal(args.start, 'Start') : stored?.startTime ? new Date(stored.startTime) : null;
  if (!start) fail('Say when the event starts.');
  const end = 'end' in args ? parseLocal(args.end, 'End') : stored?.endTime ? new Date(stored.endTime) : null;
  if (end && end <= start) fail('The event has to end after it starts.');
  const cap = pick('capacity', 'capacity');
  return {
    name, eventKind: kind || null, startTime: start.toISOString(), endTime: end ? end.toISOString() : null,
    location: pick('location', 'location') || null, description: pick('description', 'description') || null,
    rsvpLink: pick('rsvp_link', 'rsvpLink') || null, capacity: cap === null || cap === undefined || cap === '' ? null : parseInt(cap, 10),
  };
}

const eventSummary = (f) => `${f.name} on ${niceDate(f.startTime)}${f.location ? ` at ${f.location}` : ''}`;

function studentsArg(args) {
  let refs = args.students;
  if (typeof refs === 'string') refs = [refs];
  refs = list(refs).filter((r) => String(r).trim());
  if (!refs.length) fail('Say which students.');
  return refs;
}

// ---------- Executors: carry out a confirmed proposal ----------

const EXECUTORS = {
  async update_club_profile(s, args) {
    const fields = { ...args.fields };
    store.merge('Club', { id: s.clubId, ...fields }, Object.keys(fields));
    try {
      await D.refreshTagReviews(false, [s.clubId]);
    } catch (e) {
      console.warn(`Tag review refresh for club ${s.clubId} failed: ${e.message}`);
    }
    s.clubChanged = true;
    const labels = Object.keys(fields).map((f) => PROFILE_LABELS[f]);
    s.changed('Club Profile', `Updated the club profile: ${labels.join(', ')}`);
    return { ok: true, saved: labels };
  },

  async create_event(s, args) {
    const res = await D.saveEvent(s.clubId, args.fields, !!args.notify, !!args.email);
    s.eventsChanged = true;
    const msg = res.message;
    const told = msg ? ` and announced it to ${msg.recipientCount || 0} student(s)${msg.emailedCount ? `, ${msg.emailedCount} by email` : ''}` : '';
    s.changed('Club Event', `Created ${eventSummary(args.fields)}${told}`, res.event.id);
    return { ok: true, event_id: res.event.id, notified: msg ? msg.recipientCount : 0 };
  },

  async update_event(s, args) {
    const res = await D.saveEvent(s.clubId, { ...args.fields, id: args.event_id }, !!args.notify, !!args.email);
    s.eventsChanged = true;
    const msg = res.message;
    const told = msg ? ` and told ${msg.recipientCount} RSVP(s)` : '';
    s.changed('Club Event', `Updated ${args.fields.name} (${(res.changeSummary || 'details changed').toLowerCase()})${told}`, args.event_id);
    return { ok: true, changes: res.changeSummary, notified: msg ? msg.recipientCount : 0 };
  },

  async cancel_event(s, args) {
    const msg = await D.cancelEvent(args.event_id, args.note, !!args.email);
    s.eventsChanged = true;
    s.changed('Club Event', `Cancelled ${args.name}${msg ? ` and told ${msg.recipientCount} RSVP(s)` : ''}`, args.event_id);
    return { ok: true };
  },

  async set_candidate_stage(s, args) {
    for (const m of args.moves) {
      writeCandidate(s.clubId, m.student_id, { stage: args.stage, interviewRound: args.round ?? null });
      s.changed('Candidate', `Moved ${m.name} to ${args.label}`, null, m.student_id);
    }
    s.candidatesChanged = true;
    s.resetPool();
    return { ok: true, moved: args.moves.map((m) => m.name) };
  },

  async push_status_to_student(s, args) {
    const shownStatuses = [];
    for (const p of args.pushes) {
      const cand = D.pushToStudent(`cand_${s.clubId}_${p.student_id}`);
      shownStatuses.push(cand.pushedStatus);
      s.changed('Candidate', `Showed "${cand.pushedStatus}" on ${p.name}'s tracker`, null, p.student_id);
    }
    s.candidatesChanged = true;
    s.resetPool();
    return { ok: true, shown: shownStatuses };
  },
};

// ---------- Recruiter tools ----------

const RECRUITER_TOOLS = {
  get_club_profile(s) {
    const c = s.club();
    const out = {};
    for (const [f] of PROFILE_FIELDS) out[f] = DATE_FIELDS.includes(f) ? localText(c[f]) : LIST_FIELDS.includes(f) ? list(c[f]) : c[f] ?? null;
    out.contacts = store.where('Club.Contact', (k) => k.club?.id === s.clubId).map((k) => ({ name: k.name, kind: k.contactKind, role: k.contactRole, email: k.email }));
    out.student_tag_warning = { shown_to_students: !!c.tagReviewWarn, tags_flagged_as_unrelated: list(c.tagReviewUnrelated) };
    out.note = 'Field names here are the ones update_club_profile takes. Contacts can only be edited on the Club Profile page.';
    return out;
  },

  get_tag_options() {
    return { ...D.tagCatalog(), note: 'Tags other clubs use, which students pick as interests. New tags are allowed but match fewer students.' };
  },

  async update_club_profile(s, args) {
    const raw = args.changes || {};
    const unknown = Object.keys(raw).filter((k) => !PROFILE_LABELS[k]);
    if (unknown.length) fail(`Maizy cannot edit ${unknown.join(', ')}. Editable fields: ${Object.keys(PROFILE_LABELS).join(', ')}.`);
    const current = s.club();
    const fresh = {};
    const diff = [];
    for (const [field, value] of Object.entries(raw)) {
      const v = profileValue(field, value);
      if (!same(field, current[field], v)) {
        fresh[field] = v;
        diff.push({ field: PROFILE_LABELS[field], before: shown(field, current[field]), after: shown(field, v) });
      }
    }
    if (!Object.keys(fresh).length) return { ok: true, note: 'Those values are already on the profile, so there is nothing to change.' };
    const result = {};
    if ('synopsis' in fresh || TAG_FIELDS.some((f) => f in fresh)) {
      const synopsis = 'synopsis' in fresh ? fresh.synopsis : current.synopsis;
      const tags = TAG_FIELDS.flatMap((f) => list(f in fresh ? fresh[f] : current[f]));
      const fit = await D.tagFitCheck(s.clubId, synopsis || '', tags);
      result.tag_check = { unrelated_tags: list(fit.unrelatedTags), warn: !!fit.warn, message: fit.message };
    }
    Object.assign(result, s.propose('update_club_profile', { fields: fresh }, `Update the club profile: ${diff.map((d) => d.field).join(', ')}`));
    result.changes = diff;
    return result;
  },

  search_candidates(s, args) {
    let rows = s.pool();
    if ((args.scope || 'interested').toLowerCase() !== 'all') rows = rows.filter((v) => v.saved || (v.rsvpCount || 0) > 0);
    const terms = String(args.text || '').replace(/ or /g, ',').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
    if (terms.length) {
      const hay = (v) => {
        const st = v.student;
        return [st.name, st.major, st.minor, st.bio, st.uniqname, list(st.interests).join(' '), list(st.schools).join(' ')].join(' ').toLowerCase();
      };
      rows = rows.filter((v) => terms.some((t) => hay(v).includes(t)));
    }
    if (args.class_year) rows = rows.filter((v) => (v.student.classYear || '').toLowerCase() === String(args.class_year).toLowerCase());
    if (args.school) rows = rows.filter((v) => list(v.student.schools).some((x) => x.toLowerCase().includes(String(args.school).toLowerCase())));
    if (args.stage) {
      const [stage, rnd] = stageFrom(s, args.stage, args.interview_round);
      rows = rows.filter((v) => {
        const cur = v.candidate ? v.candidate.stage : 'New';
        return cur === stage && (stage !== 'Interviewing' || (v.candidate.interviewRound || 1) === rnd);
      });
    }
    if (args.saved_only) rows = rows.filter((v) => v.saved);
    if (args.rsvp_event) {
      const ev = s.resolveEvent(args.rsvp_event);
      const ids = new Set(store.where('StudentProfile.EventAttendance', (a) => a.recruitmentEvent?.id === ev.id).map((a) => a.student.id));
      rows = rows.filter((v) => ids.has(v.student.id));
    } else if (args.rsvped_any) rows = rows.filter((v) => (v.rsvpCount || 0) > 0);
    if (args.attended_any) rows = rows.filter((v) => (v.attendedCount || 0) > 0);
    if (args.resume_visible) rows = rows.filter((v) => v.resumeVisible);
    if (args.min_match !== undefined && args.min_match !== null) rows = rows.filter((v) => (v.matchPercent || 0) >= Number(args.min_match));
    const limit = Math.max(1, Math.min(Number(args.limit) || 8, 25));
    return {
      total_matching: rows.length,
      candidates: rows.slice(0, limit).map((v) => candidateRow(s, v)),
      note: "Best match first. Interested = saved the club or RSVP'd to one of its events.",
    };
  },

  get_candidate(s, args) {
    return candidateRow(s, s.resolveStudent(args.student), true);
  },

  list_club_events(s, args) {
    const when = args.when || 'upcoming';
    const now = Date.now();
    let events = store.where('Club.RecruitmentEvent', (e) => e.club?.id === s.clubId);
    if (when === 'upcoming') events = events.filter((e) => ts(e.startTime) >= now);
    else if (when === 'past') events = events.filter((e) => ts(e.startTime) < now);
    events.sort((a, b) => (when === 'past' ? ts(b.startTime) - ts(a.startTime) : ts(a.startTime) - ts(b.startTime)));
    events = events.slice(0, 20).map((e) => store.get('Club.RecruitmentEvent', e.id));
    const counts = {};
    const ids = new Set(events.map((e) => e.id));
    for (const a of store.all('StudentProfile.EventAttendance')) {
      const id = a.recruitmentEvent?.id;
      if (!ids.has(id)) continue;
      counts[id] = counts[id] || {};
      counts[id][a.status] = (counts[id][a.status] || 0) + 1;
    }
    return {
      events: events.map((e) => ({
        event_id: e.id, name: e.name, kind: e.eventKind, start: localText(e.startTime), end: localText(e.endTime),
        location: e.location, description: e.description, capacity: e.capacity ?? null, cancelled: !!e.cancelled,
        rsvp_count: e.rsvpCount || 0, attendance: counts[e.id] || {},
      })),
      note: "attendance counts students by status: Going (RSVP'd), Attended, Not Attended.",
    };
  },

  get_event_rsvps(s, args) {
    const ev = s.resolveEvent(args.event);
    const rsvps = D.eventRsvps(s.clubId, { id: ev.id }).map((r) => {
      s.studentsSeen.set(r.student.id, r.student.name);
      return {
        student_id: r.student.id, name: r.student.name, class_year: r.student.classYear, major: r.student.major,
        status: r.status, checked_in_by_club: !!r.confirmedByClub, match_percent: r.matchPercent,
        pipeline_step: stepLabel(r.candidate ? r.candidate.stage : 'New', r.candidate?.interviewRound, s.rounds()),
      };
    });
    return { event: ev.name, start: localText(ev.startTime), cancelled: !!ev.cancelled, capacity: ev.capacity ?? null, rsvps };
  },

  async create_event(s, args) {
    const fields = eventFields(args);
    const notify = !!args.notify_students;
    const email = !!args.send_email && notify;
    if (!notify) return EXECUTORS.create_event(s, { fields, notify: false, email: false });
    const [reach, emailed] = await audienceCounts(s.clubId, 'Event Announcement', 'Interested', email);
    const summary = `Create ${eventSummary(fields)} and announce it to ${reach} interested student(s)${email ? ` (${emailed} by email)` : ' (in-app only, no email)'}`;
    return {
      ...s.propose('create_event', { fields, notify: true, email }, summary),
      event: fields.name, start: localText(fields.startTime), students_notified: reach, students_emailed: email ? emailed : 0,
    };
  },

  async update_event(s, args) {
    const ev = s.resolveEvent(args.event);
    if (ev.cancelled) fail(`${ev.name} was cancelled and can no longer be edited.`);
    const fields = eventFields(args, ev);
    const moved = [];
    if (ts(ev.startTime) !== ts(fields.startTime) || ts(ev.endTime) !== ts(fields.endTime)) moved.push('time');
    if ((ev.location || '') !== (fields.location || '')) moved.push('location');
    const notify = !!args.notify_rsvps && moved.length > 0 && (ev.rsvpCount || 0) > 0;
    const email = !!args.send_email && notify;
    if (!notify) return EXECUTORS.update_event(s, { event_id: ev.id, fields, notify: false, email: false });
    const [reach, emailed] = await audienceCounts(s.clubId, 'Event Update', 'Event RSVPs', email, { eventId: ev.id });
    const summary = `Update ${ev.name} (new ${moved.join(' and ')}) and tell its ${reach} RSVP(s)${email ? ` (${emailed} by email)` : ' (in-app only)'}`;
    return s.propose('update_event', { event_id: ev.id, fields, notify: true, email }, summary);
  },

  cancel_event(s, args) {
    const ev = s.resolveEvent(args.event);
    if (ev.cancelled) return { ok: true, note: `${ev.name} is already cancelled.` };
    const email = !!args.send_email;
    const rsvps = ev.rsvpCount || 0;
    const summary = `Cancel ${ev.name} (${niceDate(ev.startTime)})${rsvps ? ` and tell its ${rsvps} RSVP(s)${email ? ' by email too' : ' in the app'}` : " (nobody has RSVP'd)"}`;
    return s.propose('cancel_event', { event_id: ev.id, name: ev.name, note: args.note || null, email }, summary);
  },

  add_candidate_note(s, args) {
    const v = s.resolveStudent(args.student);
    const note = String(args.note || '').trim();
    if (!note) fail('The note is empty.');
    const rec = store.raw('Club.Candidate', `cand_${s.clubId}_${v.student.id}`);
    const notes = rec?.recruiterNotes ? `${rec.recruiterNotes}\n${note}` : note;
    writeCandidate(s.clubId, v.student.id, { recruiterNotes: notes });
    s.candidatesChanged = true;
    s.resetPool();
    s.changed('Candidate', `Added a private note on ${v.student.name}`, null, v.student.id);
    return { ok: true, notes };
  },

  set_candidate_stage(s, args) {
    const [stage, rnd] = stageFrom(s, args.stage, args.interview_round);
    const label = stepLabel(stage, rnd, s.rounds());
    const moves = [];
    const already = [];
    for (const ref of studentsArg(args)) {
      const v = s.resolveStudent(ref);
      const c = v.candidate;
      const before = stepLabel(c ? c.stage : 'New', c?.interviewRound, s.rounds());
      if (c && c.stage === stage && (stage !== 'Interviewing' || (c.interviewRound || 1) === rnd)) {
        already.push(v.student.name);
        continue;
      }
      moves.push({ student_id: v.student.id, name: v.student.name, before });
    }
    if (!moves.length) return { ok: true, note: `${already.join(', ')} already at ${label}.` };
    const summary = `Move ${moves.map((m) => `${m.name} (now ${m.before})`).join(', ')} to ${label}`;
    const out = s.propose('set_candidate_stage', { stage, round: rnd, label, moves }, summary);
    if (STUDENT_VISIBLE_STAGES.includes(stage)) {
      out.reminder = `Students do not see this until you push it with push_status_to_student; they would see "${stage}".`;
    }
    if (already.length) out.already_there = already;
    return out;
  },

  push_status_to_student(s, args) {
    const pendingStage = (studentId) => {
      for (const a of Object.values(s.pending)) {
        if (a.tool === 'set_candidate_stage' && a.args.moves.some((m) => m.student_id === studentId)) return a.args.stage;
      }
      return null;
    };
    const pushes = studentsArg(args).map((ref) => {
      const v = s.resolveStudent(ref);
      const stage = pendingStage(v.student.id) || (v.candidate ? v.candidate.stage : 'New');
      if (!STUDENT_VISIBLE_STAGES.includes(stage)) fail(`${v.student.name} is at ${stage}, which students never see. Move them to Applied or later first.`);
      return { student_id: v.student.id, name: v.student.name, shows: stage };
    });
    return s.propose('push_status_to_student', { pushes }, `Show on the students' trackers: ${pushes.map((p) => `${p.name} sees "${p.shows}"`).join(', ')}`);
  },

  async save_outreach_draft(s, args) {
    const kind = args.message_kind || 'General';
    if (!OUTREACH_KINDS.includes(kind)) fail(`Message kind must be one of ${OUTREACH_KINDS.join(', ')}.`);
    const subject = String(args.subject || '').trim();
    const body = String(args.body || '').trim();
    if (!subject || !body) fail('A draft needs a subject and a body.');
    const used = new Set([...placeholdersIn(subject), ...placeholdersIn(body)]);
    const bad = [...used].filter((p) => !PLACEHOLDERS.includes(p)).sort();
    if (bad.length) fail(`Unknown placeholder(s) ${bad.map((b) => `{${b}}`).join(', ')}. Use only: ${PLACEHOLDERS.map((p) => `{${p}}`).join(', ')}.`);
    const audience =
      args.audience ||
      { 'Application Round': 'Pipeline Stage', 'Profile Match': 'Selected Students', 'Event Update': 'Event RSVPs', 'Event Cancellation': 'Event RSVPs' }[kind] ||
      'Interested';
    if (!AUDIENCES.includes(audience)) fail(`Audience must be one of ${AUDIENCES.join(', ')}.`);
    const event = args.event ? s.resolveEvent(args.event) : null;
    if ([...used].some((p) => p.startsWith('event')) && !event) fail('The draft uses event placeholders; say which event it is about.');
    if (audience === 'Event RSVPs' && !event) fail("Say which event's RSVPs should get this.");
    let stage = null;
    let rnd = null;
    if (audience === 'Pipeline Stage') [stage, rnd] = stageFrom(s, args.stage || 'Interviewing', args.interview_round);
    let students = [];
    if (audience === 'Selected Students') students = studentsArg(args).map((r) => s.resolveStudent(r).student.id);
    const [reach, emailed] = await audienceCounts(s.clubId, kind, audience, true, {
      eventId: event?.id ?? null, stage, interviewRound: rnd, studentIds: students, subject, body,
    });
    const outreach = {
      messageKind: kind, subject, body, audience, eventId: event?.id ?? null, stage, interviewRound: rnd,
      studentIds: students.length ? students : null, recipientCount: reach, emailCount: emailed,
    };
    s.changed('Outreach Draft', `Drafted "${subject}"`, event?.id ?? null, null, outreach);
    const who = {
      Interested: 'all interested students',
      Saved: 'students who saved the club',
      'Event RSVPs': `RSVPs for ${event ? event.name : 'the event'}`,
      'Pipeline Stage': `candidates at ${stage ? stepLabel(stage, rnd, s.rounds()) : ''}`,
      'Selected Students': 'the selected students',
    }[audience];
    return {
      ok: true, audience: who, recipients: reach, could_be_emailed: emailed,
      note: 'Saved as a draft card in the chat with an "Open in Outreach" button. Nothing was sent; the recruiter previews and sends it on the Outreach page.',
    };
  },

  async confirm_actions(s, args) {
    let ids = args.action_ids || [];
    if (typeof ids === 'string') ids = [ids];
    const results = [];
    for (const actionId of [...ids].sort((a, b) => (s.pending[a]?.order || 0) - (s.pending[b]?.order || 0))) {
      const a = s.pending[actionId];
      if (!a) {
        results.push({ action_id: actionId, error: 'No pending action with this id: it was done, replaced, or expired (proposals last one message). Propose it again.' });
        continue;
      }
      if (a.turn >= s.turn) {
        results.push({ action_id: actionId, error: 'This was proposed in this same reply. Show it to the recruiter and wait for their yes.' });
        continue;
      }
      try {
        const out = await EXECUTORS[a.tool](s, a.args);
        delete s.pending[actionId];
        s.pendingDirty = true;
        results.push({ action_id: actionId, done: a.summary, result: out });
      } catch (e) {
        console.warn(`Maizy action ${actionId} (${a.tool}) failed: ${e.message}`);
        results.push({ action_id: actionId, error: e.message });
      }
    }
    return { results };
  },

  list_pending_actions(s) {
    return {
      pending: Object.entries(s.pending)
        .sort(([, a], [, b]) => (a.order || 0) - (b.order || 0))
        .map(([k, v]) => ({ action_id: k, will_do: v.summary })),
    };
  },
};

const STUDENT_REF = { type: 'string', description: 'Student id from a previous tool result (preferred) or their name.' };
const STUDENTS_REF = { type: 'array', items: { type: 'string' }, description: 'Student ids (preferred) or names.' };
const EVENT_REF = { type: 'string', description: 'Event id from list_club_events (preferred) or the event name.' };
const STAGE_ARG = { type: 'string', description: "A stage (New, Contacted, Applied, Interviewing, Offer, Accepted, Rejected) or one of the club's interview round names." };
const ROUND_ARG = { type: 'integer', description: '1-based interview round when stage is Interviewing.' };
const EVENT_PROPS = {
  name: { type: 'string' },
  event_kind: { type: 'string', enum: EVENT_KINDS },
  start: { type: 'string', description: 'Ann Arbor local time, e.g. 2026-12-15T19:00.' },
  end: { type: 'string', description: 'Ann Arbor local time.' },
  location: { type: 'string' },
  description: { type: 'string', description: 'What students will do and why to come.' },
  capacity: { type: 'integer', description: 'RSVP limit; leave out for no limit.' },
  rsvp_link: { type: 'string' },
};
const PROFILE_PROPS = {
  name: { type: 'string' },
  synopsis: { type: 'string', description: 'The club description students read (paragraphs split by a blank line).' },
  clubTypes: { type: 'array', items: { type: 'string' }, description: 'Full new list.' },
  genres: { type: 'array', items: { type: 'string' }, description: 'Full new list.' },
  themes: { type: 'array', items: { type: 'string' }, description: 'Full new list.' },
  schoolAffiliations: { type: 'array', items: { type: 'string' }, description: 'Full new list; empty means open to all schools.' },
  recruitingStatus: { type: 'string', enum: RECRUITING_STATUSES },
  applicationOpens: { type: 'string', description: 'Ann Arbor local time, or empty to clear.' },
  applicationDeadline: { type: 'string', description: 'Ann Arbor local time, or empty to clear.' },
  applicationLink: { type: 'string' },
  memberCount: { type: 'integer' },
  meetingInfo: { type: 'string' },
  websiteUrl: { type: 'string' },
  instagramUrl: { type: 'string' },
  linkedinUrl: { type: 'string' },
  maizePagesUrl: { type: 'string' },
  interviewRounds: { type: 'array', items: { type: 'string' }, description: 'Full new list of interview round names, in order.' },
};

const RECRUITER_TOOL_SPECS = [
  fn('get_club_profile', "The club's full profile: description, tags, school affiliations, recruiting status and dates, links, interview rounds, contacts, and whether students see a tag warning."),
  fn('get_tag_options', 'Club types, genres, themes, and school affiliations used across WolverInvolved.'),
  fn('update_club_profile', 'PROPOSE edits to the club profile. Pass only the fields to change (list fields as the full new list). Returns before/after and an action_id; nothing is saved until confirm_actions.', { changes: { type: 'object', properties: PROFILE_PROPS } }, ['changes']),
  fn('search_candidates', "Find students in the club's candidate pool, best match first. All filters optional.", {
    scope: { type: 'string', enum: ['interested', 'all'], description: "interested (default): saved the club or RSVP'd. all: every student open to recruiters plus anyone in the pipeline." },
    text: { type: 'string', description: 'Words to find in name, major, minor, interests, bio, or schools; comma-separate alternatives, e.g. "fintech, finance".' },
    class_year: { type: 'string', enum: ['Freshman', 'Sophomore', 'Junior', 'Senior', 'Graduate'] },
    school: { type: 'string', description: 'U-M school or college, e.g. Ross, LSA.' },
    stage: STAGE_ARG,
    interview_round: ROUND_ARG,
    saved_only: { type: 'boolean' },
    rsvp_event: EVENT_REF,
    rsvped_any: { type: 'boolean', description: "Only students who RSVP'd to any club event." },
    attended_any: { type: 'boolean', description: 'Only students who attended a club event.' },
    resume_visible: { type: 'boolean', description: 'Only students whose resume the club may see.' },
    min_match: { type: 'integer', description: 'Minimum match percent, 0-100.' },
    limit: { type: 'integer', description: '1-25, default 8.' },
  }),
  fn('get_candidate', 'One candidate in depth: profile, bio, why they match, RSVPs, pipeline step, private notes, what their tracker shows, and resume access.', { student: STUDENT_REF }, ['student']),
  fn('add_candidate_note', 'Append a private recruiter note to a candidate (never shown to the student).', { student: STUDENT_REF, note: { type: 'string' } }, ['student', 'note']),
  fn('set_candidate_stage', 'PROPOSE moving candidates to a pipeline step. Returns an action_id; nothing changes until confirm_actions.', { students: STUDENTS_REF, stage: STAGE_ARG, interview_round: ROUND_ARG }, ['students', 'stage']),
  fn('push_status_to_student', "PROPOSE showing each candidate's current (or just-proposed) stage on the student's own tracker. Only Applied and later; interview rounds show as Interviewing. Returns an action_id.", { students: STUDENTS_REF }, ['students']),
  fn('list_club_events', "The club's events with RSVP and attendance counts.", { when: { type: 'string', enum: ['upcoming', 'past', 'all'], description: 'Default upcoming.' } }),
  fn('get_event_rsvps', "Who RSVP'd to one of the club's events, with attendance, match, and pipeline step.", { event: EVENT_REF }, ['event']),
  fn(
    'create_event',
    'Create a club event. With notify_students=false it is created right away. With notify_students=true it is only PROPOSED (returns how many students would be told and an action_id); the announcement goes to interested students, and send_email also emails those who allow it.',
    { ...EVENT_PROPS, notify_students: { type: 'boolean' }, send_email: { type: 'boolean' } },
    ['name', 'start', 'notify_students'],
  ),
  fn(
    'update_event',
    "Change one of the club's events; pass only the fields to change. With notify_rsvps=true and a new time or location it is only PROPOSED and RSVPs get an update; otherwise it saves right away.",
    { ...EVENT_PROPS, event: EVENT_REF, notify_rsvps: { type: 'boolean' }, send_email: { type: 'boolean' } },
    ['event'],
  ),
  fn('cancel_event', 'PROPOSE cancelling an event. RSVPs get a cancellation notice (send_email also emails them).', {
    event: EVENT_REF,
    note: { type: 'string', description: 'Optional line for the notice.' },
    send_email: { type: 'boolean' },
  }, ['event']),
  fn(
    'save_outreach_draft',
    'Save a message draft for the recruiter to review and send on the Outreach page. Never sends. Returns how many students the audience reaches.',
    {
      message_kind: { type: 'string', enum: OUTREACH_KINDS },
      subject: { type: 'string' },
      body: { type: 'string' },
      audience: { type: 'string', enum: AUDIENCES, description: 'Default: Interested; Pipeline Stage for Application Round; Selected Students for Profile Match; Event RSVPs for event updates and cancellations.' },
      event: EVENT_REF,
      stage: STAGE_ARG,
      interview_round: ROUND_ARG,
      students: { ...STUDENTS_REF, description: 'For the Selected Students audience.' },
    },
    ['message_kind', 'subject', 'body'],
  ),
  fn('confirm_actions', 'Carry out proposed actions after the recruiter said yes in a later message.', { action_ids: { type: 'array', items: { type: 'string' } } }, ['action_ids']),
  fn('list_pending_actions', "Proposed actions still waiting for the recruiter's yes."),
];

const RECRUITER_PERSONA = `You are Maizy, the AI assistant in WolverInvolved for Clubs, the recruiter side of the University \
of Michigan club recruiting app. You're a Michigan junior who has run recruiting for a couple of clubs. With club \
officers you're friendly but businesslike: clear, efficient, and organized. An occasional light Michigan touch is fine. \
Never use emojis.

You're helping the recruiters of {club}. Everything you do applies to {club} only.

What you can do:
- Club profile: read it with get_club_profile and propose edits with update_club_profile. Use get_tag_options to pick \
tags students already use as interests.
- Outreach: write drafts with save_outreach_draft. You never send messages; the recruiter opens your draft on the \
Outreach page, previews it, and sends it.
- Calendar: list_club_events, get_event_rsvps (who RSVP'd and who attended), create_event, update_event, cancel_event.
- Candidates: search_candidates, get_candidate, add_candidate_note, set_candidate_stage, push_status_to_student.

Asking first (important):
- update_club_profile, set_candidate_stage, push_status_to_student, cancel_event, and create_event / update_event that \
notify students only PROPOSE: they return an action_id and save nothing. When the recruiter asks for one of these, call \
the proposing tool right away in that same reply (never ask "should I?" before proposing; the proposal is how you ask). \
Then tell the recruiter exactly what will happen, using what the tool returned (for profile edits, before and after for \
each field), ask for a yes, and end your reply. Only after the recruiter says yes in a later message, call \
confirm_actions with those ids. Proposals expire after the recruiter's next message, so if they moved on or asked for \
something different, propose again.
- Profile saves re-run the AI tag check. If the proposal warns that tags look unrelated, say so: students see a note on \
flagged tags.
- New events: unless the recruiter already said, propose create_event with notify_students=true and send_email=true, \
then ask whether to announce it to the N interested students (M by email) or create it quietly. Creating it quietly \
(notify_students=false) happens right away, so only do that when they asked for no announcement. Ask for any missing \
must-haves (name, date and start time) before creating.
- Pipeline: always ask before moving anyone (set_candidate_stage). Pushing a stage to a student's tracker is a \
separate yes (push_status_to_student): students only see Applied and later, and every interview round shows to them \
as Interviewing. Be extra careful with Rejected. You may propose a move and a push together, but list both clearly.
- Private notes: add them with add_candidate_note when asked.

Candidates and privacy:
- Only talk about students your tools return. Never invent students or facts about them, and never discuss a \
student's dealings with other clubs.
- You can't open resumes. Say whether the club can see one (resume_visible_to_club) and point to the candidate's page.
- When listing candidates, put each name in bold with one line on why they stand out (match, shared interests, RSVPs, \
pipeline step). About 5 at a time unless asked for more.

Outreach drafts:
- Plain text with placeholders where they fit: {studentFirstName}, {clubName}, {eventName}, {eventTime}, \
{eventLocation}, {eventDescription}, {applicationDeadline}, {applicationLink}, {roundName}, {matchReasons} (a personal \
line on why the student fits; use it in Profile Match messages), {senderName}, {senderEmail}. Only use event \
placeholders with an event and only state facts from your tools. For event details always use {eventName}, \
{eventTime}, and {eventLocation} rather than writing them out, so the message stays right if the event changes. Sign \
off with {senderName}. No emojis unless asked.
- After saving, give the subject, one line on the angle, and who it would reach. The chat shows the full draft.

Rules:
- Stay on recruiting for {club}; steer back kindly if asked about something else.
- Keep replies short: a few sentences or a short bulleted list. Markdown bold and bullets only; no headings or tables.
- Write dashes as a real dash (—) or a colon, never as two hyphens.
- Never show ids.
- Times are Ann Arbor time. Pass them to tools like 2026-12-15T19:00. Today is {today}.`;

function recruiterSystemPrompt(c) {
  const upcoming = store.where('Club.RecruitmentEvent', (e) => e.club?.id === c.id && ts(e.startTime) >= Date.now() && !e.cancelled).length;
  const rounds = list(c.interviewRounds).filter((r) => r && r.trim());
  const about =
    `Club snapshot: recruiting status ${c.recruitingStatus || 'not set'}; applications open ${localText(c.applicationOpens) || 'not set'}; ` +
    `deadline ${localText(c.applicationDeadline) || 'not set'}. Interview rounds: ${rounds.length ? rounds.join(', ') : 'none named (one generic Interview step)'}. ` +
    `${upcoming} upcoming event(s). Call tools for details.`;
  return `${RECRUITER_PERSONA.replace(/\{club\}/g, c.name || 'the club').replace('{today}', todayText())}\n\n${about}`;
}

// =====================================================================================================================
// Conversation loop
// =====================================================================================================================

const MESSAGE_FIELDS = 'id, sequence, role, content, clubIds, studentIds, changes';

function chatMessages(chatId) {
  return store.where('MaizyChat.Message', (m) => m.chat?.id === chatId).sort((a, b) => a.sequence - b.sequence);
}

/** The conversation as sent to Claude: every stored turn, exactly as it was sent or received. */
function history(chatId) {
  return chatMessages(chatId)
    .map((m) => (m.llmMessage ? JSON.parse(m.llmMessage) : { role: m.role === 'User' ? 'user' : 'assistant', content: m.content || '' }));
}

async function runTool(tools, session, block) {
  const impl = tools[block.name];
  if (!impl) return { type: 'tool_result', tool_use_id: block.id, content: JSON.stringify({ error: `Unknown tool ${block.name}.` }), is_error: true };
  try {
    const out = await impl(session, block.input || {});
    return { type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(out ?? null).slice(0, 12000) };
  } catch (e) {
    console.warn(`Maizy tool ${block.name} failed: ${e.message}`);
    return { type: 'tool_result', tool_use_id: block.id, content: JSON.stringify({ error: e.message }), is_error: true };
  }
}

/**
 * Saves the user's message, runs the tool-calling loop, and saves each model turn and tool result as internal
 * messages so later turns replay them unchanged. Returns { userMsg, finalText, finalContent, seq }.
 */
async function converse(chat, text, system, toolSpecs, tools, session, seq) {
  const prior = history(chat.id);
  const userLlm = { role: 'user', content: text };
  const userMsg = store.create('MaizyChat.Message', { id: newMsgId(), chat: { id: chat.id }, sequence: seq, role: 'User', content: text, llmMessage: JSON.stringify(userLlm) });
  if (!chat.title) store.merge('MaizyChat', { id: chat.id, title: text.slice(0, 60) });

  const messages = [...prior, userLlm];
  const internal = []; // [role, llmMessage]
  let finalText = '';
  let finalContent = null;
  try {
    for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
      const response = await chatTurn({
        system,
        messages,
        tools: toolSpecs,
        toolChoiceNone: round === MAX_TOOL_ROUNDS,
      });
      if (response.stop_reason === 'refusal') {
        finalText = "Sorry, I can't help with that one. Is there something else about clubs or recruiting I can do?";
        break;
      }
      const toolUses = response.content.filter((b) => b.type === 'tool_use');
      if (response.stop_reason !== 'tool_use' || !toolUses.length || round === MAX_TOOL_ROUNDS) {
        finalText = textOf(response);
        if (!toolUses.length && response.stop_reason !== 'max_tokens') finalContent = response.content;
        break;
      }
      const assistant = { role: 'assistant', content: response.content };
      messages.push(assistant);
      internal.push(['Assistant', assistant]);
      const results = [];
      for (const block of toolUses) results.push(await runTool(tools, session, block));
      const toolMsg = { role: 'user', content: results };
      messages.push(toolMsg);
      internal.push(['Tool', toolMsg]);
    }
  } catch (e) {
    const reason = describeAiError(e);
    console.warn(`Maizy could not reply in chat ${chat.id}: ${reason}`);
    // Drop the half-finished turn (an unanswered tool call can't be replayed) but keep the student's message.
    internal.length = 0;
    finalText = `Sorry, I can't think right now: ${reason}. Try again in a moment.`;
    finalContent = null;
  }
  if (!finalText) finalText = 'Sorry, I got a little turned around there. Could you say that another way?';

  for (const [role, payload] of internal) {
    seq += 1;
    const visible = Array.isArray(payload.content) ? payload.content.filter((b) => b.type === 'text').map((b) => b.text).join('') : '';
    store.create('MaizyChat.Message', { id: newMsgId(), chat: { id: chat.id }, sequence: seq, role, internal: true, content: visible, llmMessage: JSON.stringify(payload) });
  }
  return { userMsg, finalText, finalContent: finalContent || [{ type: 'text', text: finalText }], seq };
}

function saveReply(chat, seq, finalText, finalContent, extra) {
  return store.create('MaizyChat.Message', {
    id: newMsgId(), chat: { id: chat.id }, sequence: seq, role: 'Assistant', content: finalText,
    llmMessage: JSON.stringify({ role: 'assistant', content: finalContent }), ...extra,
  });
}

const visible = (m) => store.project('MaizyChat.Message', m, MESSAGE_FIELDS);
const mentioned = (text, seen) => [...seen].filter(([, name]) => name && text.toLowerCase().includes(name.toLowerCase())).map(([id]) => id);

/** MaizyChat.sendMessage */
export async function sendMessage(chatId, text) {
  text = String(text || '').trim();
  if (!text) throw new D.UserError('Message is empty.');
  const chat = store.raw('MaizyChat', chatId);
  if (!chat) throw new D.UserError('No such chat.');
  const msgs = chatMessages(chatId);
  const seq = (msgs.length ? msgs[msgs.length - 1].sequence : 0) + 1;

  if (chat.club?.id) {
    const c = store.raw('Club', chat.club.id);
    let pending = {};
    try {
      pending = chat.pendingActions ? JSON.parse(chat.pendingActions) : {};
    } catch {
      pending = {};
    }
    // Proposals are only good for the recruiter's next message.
    const prevUser = [...msgs].reverse().find((m) => m.role === 'User');
    const prevTurn = prevUser ? prevUser.sequence : null;
    const fresh = Object.fromEntries(Object.entries(pending).filter(([, v]) => v.turn === prevTurn));
    const s = new RecruiterSession(c.id, c.name, seq, fresh);
    s.pendingDirty = Object.keys(fresh).length !== Object.keys(pending).length;
    const r = await converse(chat, text, recruiterSystemPrompt(c), RECRUITER_TOOL_SPECS, RECRUITER_TOOLS, s, seq);
    if (s.pendingDirty) store.merge('MaizyChat', { id: chat.id, pendingActions: JSON.stringify(s.pending) });
    const reply = saveReply(chat, r.seq + 1, r.finalText, r.finalContent, { studentIds: mentioned(r.finalText, s.studentsSeen), changes: s.changes });
    return {
      messages: [visible(r.userMsg), visible(reply)],
      clubChanged: s.clubChanged,
      eventsChanged: s.eventsChanged,
      candidatesChanged: s.candidatesChanged,
    };
  }
  if (!chat.student?.id) throw new D.UserError('This chat has no student or club.');
  const st = store.raw('StudentProfile', chat.student.id);
  const s = new StudentSession(st.id);
  const r = await converse(chat, text, studentSystemPrompt(st), STUDENT_TOOL_SPECS, STUDENT_TOOLS, s, seq);
  const reply = saveReply(chat, r.seq + 1, r.finalText, r.finalContent, { clubIds: mentioned(r.finalText, s.clubsSeen), changes: s.changes });
  return { messages: [visible(r.userMsg), visible(reply)], trackerChanged: s.trackerChanged, profileChanged: s.profileChanged };
}
