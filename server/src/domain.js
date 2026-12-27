/*
 * WolverInvolved business logic, ported from the C3 package (pkg80246f5f/src): Club.py, Club.js, StudentProfile.py,
 * StudentProfile.js, Club.Candidate.js, and Club.RecruitmentEvent.py. Function names match the original actions.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

import { clubIndex, embedWith, similarity } from './embed.js';
import { completeJson, describeAiError } from './ai.js';
import { eventTime, longDate, ts } from './time.js';

let store;
let config;

/** `cfg`: { storageDir, outboxDir, emailDelivery, testInbox, fromAddress }. */
export function initDomain(s, cfg) {
  store = s;
  config = cfg;
}

export class UserError extends Error {}
const fail = (msg) => {
  throw new UserError(msg);
};

// ---------- Settings (the C3 Singleton configs) ----------

export const RECOMMENDATION_CONFIG = {
  tagWeight: 0.5,
  meaningWeight: 0.5,
  minMeaningScoreWithoutTags: 0.6,
};
export const RECRUITER_AI_CONFIG = { minUnrelatedTagsToWarn: 3, unrelatedShareToWarn: 0.4 };

const PROFILE_SHARE = 0.6;
const RECRUITING_BOOST = 0.03;
const APPLIED_STATUSES = ['Applied', 'Interviewing', 'Offer', 'Accepted', 'Rejected'];

const UMICH_SCHOOLS = [
  'College of Engineering', 'College of Pharmacy', 'Ford School', 'LSA', 'Law School', 'Marsal School of Education',
  'Medical School', 'Rackham', 'Ross', 'SEAS', 'SMTD', 'School of Dentistry', 'School of Information',
  'School of Kinesiology', 'School of Nursing', 'School of Public Health', 'School of Social Work', 'Stamps', 'Taubman',
];

const list = (v) => (Array.isArray(v) ? v : []);
const club = (id) => store.raw('Club', id) || fail(`No club ${id}.`);
const student = (id) => store.raw('StudentProfile', id) || fail(`No student ${id}.`);

/** A student without server-only fields. */
export function publicStudent(s, fields = null) {
  const keys = fields || [
    'id', 'name', 'uniqname', 'email', 'major', 'minor', 'schools', 'classYear', 'graduationTerm', 'interests', 'bio',
    'linkedinUrl', 'resumeFileName', 'resumeUploadedAt',
  ];
  return Object.fromEntries(keys.filter((k) => s[k] !== undefined).map((k) => [k, s[k]]));
}

// ---------- Tags ----------

export function tagCatalog() {
  const types = new Set();
  const genres = new Set();
  const themes = new Set();
  const schools = new Set(UMICH_SCHOOLS);
  for (const c of store.all('Club')) {
    list(c.clubTypes).forEach((t) => types.add(t));
    list(c.genres).forEach((t) => genres.add(t));
    list(c.themes).forEach((t) => themes.add(t));
    list(c.schoolAffiliations).forEach((t) => schools.add(t));
  }
  const sorted = (s) => [...s].sort();
  return {
    clubTypes: sorted(types),
    genres: sorted(genres),
    themes: sorted(themes),
    schoolAffiliations: [...schools].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())),
  };
}

const clubTags = (c) => [...list(c.clubTypes), ...list(c.themes), ...list(c.genres)];

/** (tag score 0-1, matched tags). A school affiliation only counts when it is one of the student's schools. */
function tagMatch(interests, tags, clubSchools, studentSchools) {
  const wanted = new Set(interests.map((i) => i.toLowerCase()));
  const matched = [];
  for (const t of tags) if (wanted.has(t.toLowerCase()) && !matched.includes(t)) matched.push(t);
  const mine = new Set([...wanted, ...list(studentSchools).map((s) => s.toLowerCase())]);
  const matchedSchools = list(clubSchools).filter((s) => mine.has(s.toLowerCase()) && !matched.includes(s));
  matched.push(...matchedSchools);
  const extra = matchedSchools.filter((s) => !wanted.has(s.toLowerCase())).length;
  const tagCount = tags.length + matchedSchools.length;
  return [Math.min(1, matched.length / (Math.min(interests.length + extra, tagCount) || 1)), matched];
}

// ---------- Meaning match ----------

function studentText(s) {
  const parts = [];
  const interests = list(s.interests);
  if (interests.length) parts.push(`Interests: ${interests.join(', ')}.`);
  if (list(s.schools).length) parts.push(`University of Michigan school: ${s.schools.join(', ')}.`);
  if (s.major) parts.push(`Major: ${s.major}.`);
  if (s.minor) parts.push(`Minor: ${s.minor}.`);
  if (s.bio) parts.push(`About me: ${s.bio}`);
  return parts.join(' ');
}

const index = () => clubIndex(store.all('Club'));

/** Club-by-club meaning scores for one text vector, scaled so the closest club is 1: [scores, passages]. */
function meaningScores(vec, idx) {
  const raw = new Map();
  const passages = new Map();
  for (const [cid, chunks] of idx.clubs) {
    let profile = 0;
    let best = -1;
    let passage = null;
    for (const ch of chunks) {
      const sim = similarity(vec, ch.vec);
      if (ch.chunkIndex === 0) profile = sim;
      else if (sim > best) {
        best = sim;
        passage = ch.content;
      }
    }
    if (best < 0) best = profile;
    raw.set(cid, PROFILE_SHARE * profile + (1 - PROFILE_SHARE) * best);
    passages.set(cid, passage);
  }
  if (!raw.size) return [new Map(), passages];
  const vals = [...raw.values()];
  const lo = Math.min(...vals);
  const span = Math.max(...vals) - lo || 1;
  return [new Map([...raw].map(([k, v]) => [k, (v - lo) / span])), passages];
}

/** StudentProfile.recommendedClubs */
export function recommendedClubs(studentId, limit) {
  const me = student(studentId);
  const interests = list(me.interests);
  const text = studentText(me);
  if (!text) return [];
  const idx = index();
  const [meaning, passages] = meaningScores(embedWith(idx, text), idx);
  const cfg = RECOMMENDATION_CONFIG;
  const scored = [];
  for (const c of store.all('Club')) {
    if (!meaning.has(c.id)) continue;
    const [tagScore, matched] = tagMatch(interests, clubTags(c), c.schoolAffiliations, me.schools);
    const meaningScore = meaning.get(c.id);
    if (tagScore === 0 && meaningScore < cfg.minMeaningScoreWithoutTags) continue;
    const blend = cfg.tagWeight * tagScore + cfg.meaningWeight * meaningScore;
    const recruiting = c.recruitingStatus && c.recruitingStatus !== 'Closed';
    scored.push({
      club: store.get('Club', c.id),
      score: blend + (recruiting ? RECRUITING_BOOST : 0),
      matchPercent: Math.round(100 * blend),
      tagScore,
      meaningScore,
      matchedInterests: matched,
      closestPassage: passages.get(c.id),
    });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit || 8);
}

/** StudentProfile.clubMatchScores */
export function clubMatchScores(clubId, students) {
  const c = club(clubId);
  const tags = clubTags(c);
  const idx = index();
  return students.map((st) => {
    const [tagScore, matched] = tagMatch(list(st.interests), tags, c.schoolAffiliations, st.schools);
    let meaningScore = 0;
    let passage = null;
    const text = studentText(st);
    if (text && idx.clubs.has(c.id)) {
      const [meaning, passages] = meaningScores(embedWith(idx, text), idx);
      meaningScore = meaning.get(c.id) ?? 0;
      passage = passages.get(c.id);
    }
    const blend = RECOMMENDATION_CONFIG.tagWeight * tagScore + RECOMMENDATION_CONFIG.meaningWeight * meaningScore;
    return { studentId: st.id, matchPercent: Math.round(100 * blend), tagScore, meaningScore, matchedInterests: matched, closestPassage: passage };
  });
}

/** Club.semanticSearch */
export function semanticSearch(query, limit) {
  const idx = index();
  const q = embedWith(idx, query);
  const ranked = [];
  for (const [cid, chunks] of idx.clubs) {
    let profile = 0;
    let best = -1;
    let passage = null;
    for (const ch of chunks) {
      const sim = similarity(q, ch.vec);
      if (ch.chunkIndex === 0) profile = sim;
      else if (sim > best) {
        best = sim;
        passage = ch.content;
      }
    }
    if (best < 0) best = profile;
    ranked.push({ similarity: PROFILE_SHARE * profile + (1 - PROFILE_SHARE) * best, cid, passage });
  }
  ranked.sort((a, b) => b.similarity - a.similarity);
  return ranked
    .slice(0, limit || 6)
    .map((r) => ({ club: store.get('Club', r.cid), similarity: r.similarity, closestPassage: r.passage }))
    .filter((h) => h.club);
}

/** Club.refreshEmbeddings: vectors are rebuilt on demand, so this just reports how many clubs are indexed. */
export function refreshEmbeddings() {
  return index().clubs.size;
}

// ---------- Resumes ----------

const downloadTokens = new Map(); // token -> { file, name, contentType, expires }

export function uploadResume(studentId, fileName, base64, contentType) {
  student(studentId);
  if (!base64) fail('The file is empty.');
  const safeName = String(fileName || 'resume').replace(/[^A-Za-z0-9._-]/g, '_');
  const dir = path.join(config.storageDir, 'resumes', encodeURIComponent(studentId));
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, safeName);
  fs.writeFileSync(file, Buffer.from(base64, 'base64'));
  store.merge('StudentProfile', {
    id: studentId,
    resumeFileName: fileName,
    resumeUrl: path.relative(config.storageDir, file),
    resumeContentType: contentType || 'application/octet-stream',
    resumeUploadedAt: new Date().toISOString(),
  });
  return store.project('StudentProfile', store.raw('StudentProfile', studentId));
}

/** A one-hour download link for a stored resume (stands in for a presigned object-storage URL). */
function presign(st) {
  const token = crypto.randomBytes(24).toString('hex');
  downloadTokens.set(token, {
    file: path.join(config.storageDir, st.resumeUrl),
    name: st.resumeFileName || path.basename(st.resumeUrl),
    contentType: st.resumeContentType || 'application/octet-stream',
    expires: Date.now() + 3600_000,
  });
  return `/api/files/${token}/${encodeURIComponent(st.resumeFileName || 'resume')}`;
}

export function resolveDownload(token) {
  const d = downloadTokens.get(token);
  if (!d || d.expires < Date.now()) return null;
  return d;
}

export function resumeDownloadUrl(studentId) {
  const st = student(studentId);
  return st.resumeUrl ? presign(st) : null;
}

export function candidateResumeUrl(clubId, studentRef) {
  const st = student(studentRef?.id);
  if (!st.resumeUrl) return null;
  if (!st.resumeVisibleToRecruiters) {
    const app = store.raw('StudentProfile.ClubApplication', `app_${st.id}_${clubId}`);
    if (!app || !APPLIED_STATUSES.includes(app.status)) {
      fail('This student has not applied to your club or shared their resume with recruiters.');
    }
  }
  return presign(st);
}

// ---------- Student calendar and notifications ----------

export function calendarItems(studentId, rangeStart, rangeEnd, includeAllClubs) {
  student(studentId);
  const lo = ts(rangeStart);
  const hi = ts(rangeEnd);
  const inRange = (v) => v && ts(v) >= lo && ts(v) <= hi;
  const appByClub = new Map(store.where('StudentProfile.ClubApplication', (a) => a.student?.id === studentId).map((a) => [a.club.id, a]));
  const attByEvent = new Map(store.where('StudentProfile.EventAttendance', (a) => a.student?.id === studentId).map((a) => [a.recruitmentEvent.id, a]));
  const items = [];
  for (const e of store.all('Club.RecruitmentEvent')) {
    if (!inRange(e.startTime)) continue;
    if (!includeAllClubs && !appByClub.has(e.club.id)) continue;
    const ev = store.get('Club.RecruitmentEvent', e.id);
    const app = appByClub.get(e.club.id);
    const att = attByEvent.get(e.id);
    items.push({
      itemId: e.id,
      itemKind: 'Event',
      title: e.name,
      clubId: e.club.id,
      clubName: store.raw('Club', e.club.id)?.name,
      eventKind: e.eventKind,
      startTime: e.startTime,
      endTime: e.endTime,
      location: e.location,
      description: e.description,
      link: e.rsvpLink,
      attendanceStatus: att ? att.status : null,
      confirmedByClub: att ? !!att.confirmedByClub : false,
      applicationStatus: app ? app.status : null,
      cancelled: !!e.cancelled,
      capacity: e.capacity,
      rsvpCount: ev.rsvpCount,
    });
  }
  for (const c of store.all('Club')) {
    if (!inRange(c.applicationDeadline)) continue;
    if (!includeAllClubs && !appByClub.has(c.id)) continue;
    const app = appByClub.get(c.id);
    items.push({
      itemId: `deadline_${c.id}`,
      itemKind: 'Deadline',
      title: `${c.name} application due`,
      clubId: c.id,
      clubName: c.name,
      startTime: c.applicationDeadline,
      description: `Application deadline for ${c.name}.`,
      link: c.applicationLink,
      applicationStatus: app ? app.status : null,
    });
  }
  items.sort((a, b) => ts(a.startTime) - ts(b.startTime));
  return items;
}

export function markNotificationsRead(studentId, ids) {
  const all = !ids || ids.length === 0;
  const wanted = new Set(ids || []);
  const now = new Date().toISOString();
  let n = 0;
  for (const nt of store.where('StudentProfile.Notification', (x) => x.student?.id === studentId)) {
    if (!nt.readAt && (all || wanted.has(nt.id))) {
      store.merge('StudentProfile.Notification', { id: nt.id, readAt: now });
      n += 1;
    }
  }
  return n;
}

// ---------- Recruiter: candidates ----------

const STUDENT_STATUS_FOR_STAGE = { Applied: 'Applied', Interviewing: 'Interviewing', Offer: 'Offer', Accepted: 'Accepted', Rejected: 'Rejected' };
const CANDIDATE_FIELDS = 'id, stage, interviewRound, recruiterNotes, pushedStatus, pushedAt, club.id, student.id';

export function candidateRecord(id) {
  const c = store.raw('Club.Candidate', id);
  return c ? store.project('Club.Candidate', c, CANDIDATE_FIELDS) : null;
}

/** Club.Candidate.pushToStudent */
export function pushToStudent(candidateId) {
  const me = store.raw('Club.Candidate', candidateId) || fail('No such candidate.');
  const status = STUDENT_STATUS_FOR_STAGE[me.stage];
  if (!status) fail(`Students only see Applied and later stages. Move this candidate past "${me.stage}" first.`);
  const now = new Date().toISOString();
  const appId = `app_${me.student.id}_${me.club.id}`;
  if (store.raw('StudentProfile.ClubApplication', appId)) {
    store.merge('StudentProfile.ClubApplication', { id: appId, status, clubUpdatedAt: now });
  } else {
    store.create('StudentProfile.ClubApplication', { id: appId, student: me.student, club: me.club, status, clubUpdatedAt: now });
  }
  store.merge('Club.Candidate', { id: candidateId, pushedStatus: status, pushedAt: now });
  return candidateRecord(candidateId);
}

/** Who showed interest in a club: [Map studentId -> tracker status, Map eventId -> Set studentIds]. */
function interest(clubId) {
  const saved = new Map(store.where('StudentProfile.ClubApplication', (a) => a.club?.id === clubId).map((a) => [a.student.id, a.status]));
  const eventIds = new Set(store.where('Club.RecruitmentEvent', (e) => e.club?.id === clubId).map((e) => e.id));
  const rsvps = new Map();
  for (const a of store.all('StudentProfile.EventAttendance')) {
    if (!eventIds.has(a.recruitmentEvent?.id)) continue;
    if (!rsvps.has(a.recruitmentEvent.id)) rsvps.set(a.recruitmentEvent.id, new Set());
    rsvps.get(a.recruitmentEvent.id).add(a.student.id);
  }
  return [saved, rsvps];
}

function pipeline(clubId) {
  return new Map(store.where('Club.Candidate', (c) => c.club?.id === clubId).map((c) => [c.student.id, candidateRecord(c.id)]));
}

/** Club.candidatePool */
export function candidatePool(clubId, scope) {
  club(clubId);
  const includeAll = (scope || 'interested').toLowerCase() === 'all';
  const saved = new Map(store.where('StudentProfile.ClubApplication', (a) => a.club?.id === clubId).map((a) => [a.student.id, a.status]));
  const eventNames = new Map(store.where('Club.RecruitmentEvent', (e) => e.club?.id === clubId).map((e) => [e.id, e.name]));
  const rsvps = new Map();
  for (const a of store.all('StudentProfile.EventAttendance')) {
    if (!eventNames.has(a.recruitmentEvent?.id)) continue;
    if (!rsvps.has(a.student.id)) rsvps.set(a.student.id, []);
    rsvps.get(a.student.id).push([eventNames.get(a.recruitmentEvent.id), a.status]);
  }
  const pipe = pipeline(clubId);
  const interested = new Set([...saved.keys(), ...rsvps.keys()]);
  let students;
  if (includeAll) {
    const known = new Set([...interested, ...pipe.keys()]);
    students = store.where('StudentProfile', (s) => !s.hiddenFromRecruiters || known.has(s.id));
  } else {
    students = store.where('StudentProfile', (s) => interested.has(s.id));
  }
  if (!students.length) return [];
  const matches = new Map(clubMatchScores(clubId, students).map((m) => [m.studentId, m]));
  const views = students.map((st) => {
    const m = matches.get(st.id);
    const visits = rsvps.get(st.id) || [];
    const status = saved.get(st.id);
    const hasResume = !!st.resumeUrl;
    return {
      student: publicStudent(st),
      matchPercent: m ? m.matchPercent : 0,
      tagScore: m ? m.tagScore : 0,
      meaningScore: m ? m.meaningScore : 0,
      matchedInterests: m ? m.matchedInterests : [],
      closestPassage: m ? m.closestPassage : null,
      saved: saved.has(st.id),
      studentStatus: status,
      rsvpCount: visits.length,
      attendedCount: visits.filter(([, s]) => s === 'Attended').length,
      rsvpEvents: visits.map(([n, s]) => `${n} · ${s}`),
      candidate: pipe.get(st.id),
      hasResume,
      resumeVisible: hasResume && !!(st.resumeVisibleToRecruiters || APPLIED_STATUSES.includes(status)),
      openToAllClubs: !st.hiddenFromRecruiters,
    };
  });
  views.sort((a, b) => b.matchPercent - a.matchPercent || (a.student.name || '').localeCompare(b.student.name || ''));
  return views;
}

// ---------- Recruiter: tag review ----------

async function aiUnrelatedTags(clubName, description, tags) {
  const prompt =
    'You review the tags a University of Michigan student club chose for its recruiting profile. The platform uses ' +
    'the tags to match students to the club, so a tag that does not describe the club sends it the wrong students.\n' +
    'List the tags that do not describe what this club does, what it focuses on, or who it is for. Be lenient: keep ' +
    'broad tags that plausibly fit. Use the exact tag spelling from the list.\n\n' +
    `Club: ${clubName || ''}\nDescription: ${description}\nTags: ${JSON.stringify(tags)}`;
  const out = await completeJson(prompt, {
    type: 'object',
    properties: { unrelated: { type: 'array', items: { type: 'string' } } },
    required: ['unrelated'],
    additionalProperties: false,
  });
  const byLower = new Map(tags.map((t) => [t.toLowerCase(), t]));
  const unrelated = [];
  for (const f of out.unrelated || []) {
    const t = byLower.get(String(f).toLowerCase());
    if (t && !unrelated.includes(t)) unrelated.push(t);
  }
  return unrelated;
}

function shouldWarn(unrelatedCount, tagCount) {
  const { minUnrelatedTagsToWarn: min, unrelatedShareToWarn: share } = RECRUITER_AI_CONFIG;
  return unrelatedCount >= min || (unrelatedCount >= 2 && unrelatedCount / tagCount >= share);
}

/** Club.tagFitCheck */
export async function tagFitCheck(clubId, synopsis, tags) {
  tags = [...new Set(list(tags).filter(Boolean))];
  if (!tags.length) return { tagCount: 0, unrelatedTags: [], warn: false, checked: true, message: 'No tags selected.' };
  const c = club(clubId);
  const description = synopsis !== null && synopsis !== undefined ? synopsis : c.synopsis || '';
  if (!description.trim()) {
    return { tagCount: tags.length, unrelatedTags: [], warn: false, checked: false, message: 'Add a description so AI can check whether your tags fit.' };
  }
  let unrelated;
  try {
    unrelated = await aiUnrelatedTags(c.name, description, tags);
  } catch (e) {
    console.warn(`Tag fit check failed for club ${clubId}: ${describeAiError(e)}`);
    return { tagCount: tags.length, unrelatedTags: [], warn: false, checked: false, message: 'AI could not review your tags right now.' };
  }
  const warn = shouldWarn(unrelated.length, tags.length);
  let message;
  if (warn) {
    message =
      `${unrelated.length} of your ${tags.length} tags don't seem related to your description. Inaccurate tags can match ` +
      "you with students who aren't a good fit and hide you from the ones who are. Students will also see a note that " +
      'these tags may not be accurate.';
  } else if (unrelated.length) message = `These tags may not fit your description: ${unrelated.join(', ')}.`;
  else message = 'Your tags fit your description.';
  return { tagCount: tags.length, unrelatedTags: unrelated, warn, checked: true, message };
}

/** Club.refreshTagReviews */
export async function refreshTagReviews(force, clubIds) {
  const ids = list(clubIds);
  const clubs = ids.length ? store.where('Club', (c) => ids.includes(c.id)) : store.all('Club');
  let reviewed = 0;
  for (const c of clubs) {
    const tags = [...new Set(clubTags(c).filter(Boolean))];
    const hash = crypto.createHash('sha256').update(JSON.stringify([c.name, c.synopsis || '', tags])).digest('hex');
    if (!force && c.tagReviewHash === hash) continue;
    const description = (c.synopsis || '').trim();
    let unrelated = [];
    if (tags.length && description) {
      try {
        unrelated = await aiUnrelatedTags(c.name, description, tags);
      } catch (e) {
        console.warn(`Tag review failed for club ${c.id}: ${describeAiError(e)}`);
        continue; // keep the old review; the stale hash retries next time
      }
    }
    store.merge('Club', {
      id: c.id,
      tagReviewUnrelated: unrelated,
      tagReviewWarn: tags.length > 0 && shouldWarn(unrelated.length, tags.length),
      tagReviewHash: hash,
      tagReviewedAt: new Date().toISOString(),
    });
    reviewed += 1;
  }
  return reviewed;
}

// ---------- Recruiter: events ----------

const EVENT_FIELDS = 'id, name, eventKind, startTime, endTime, location, description, rsvpLink, capacity, cancelled, club.id';

function eventFor(clubId, ref) {
  if (!ref || !ref.id) return null;
  const ev = store.raw('Club.RecruitmentEvent', ref.id);
  if (!ev || ev.club?.id !== clubId) fail('That event does not belong to this club.');
  return ev;
}

/** Club.checkIn */
export function checkIn(clubId, eventRef, studentRef, status) {
  if (!['Attended', 'Not Attended', 'Going'].includes(status)) fail('Check-in status must be Attended, Not Attended, or Going.');
  const ev = store.raw('Club.RecruitmentEvent', eventRef?.id);
  if (!ev || ev.club?.id !== clubId) fail('This event belongs to another club.');
  const id = `att_${studentRef.id}_${ev.id}`;
  store.merge(
    'StudentProfile.EventAttendance',
    { id, student: { id: studentRef.id }, recruitmentEvent: { id: ev.id }, status, confirmedByClub: status !== 'Going' },
    ['student', 'recruitmentEvent', 'status', 'confirmedByClub'],
  );
  return store.project('StudentProfile.EventAttendance', store.raw('StudentProfile.EventAttendance', id), 'id, status, confirmedByClub, student.id, recruitmentEvent.id');
}

/** Club.eventRsvps */
export function eventRsvps(clubId, eventRef) {
  const ev = eventFor(clubId, eventRef) || fail('Pick an event.');
  const rows = store.where('StudentProfile.EventAttendance', (a) => a.recruitmentEvent?.id === ev.id);
  const students = new Map(rows.map((r) => store.raw('StudentProfile', r.student.id)).filter(Boolean).map((s) => [s.id, s]));
  const matches = new Map(clubMatchScores(clubId, [...students.values()]).map((m) => [m.studentId, m]));
  const pipe = pipeline(clubId);
  const fields = ['id', 'name', 'uniqname', 'email', 'major', 'minor', 'classYear', 'graduationTerm', 'interests', 'bio'];
  const out = rows
    .filter((r) => students.has(r.student.id))
    .map((r) => ({
      student: publicStudent(students.get(r.student.id), fields),
      status: r.status,
      confirmedByClub: !!r.confirmedByClub,
      matchPercent: matches.get(r.student.id)?.matchPercent ?? 0,
      candidate: pipe.get(r.student.id),
    }));
  out.sort((a, b) => b.matchPercent - a.matchPercent || (a.student.name || '').localeCompare(b.student.name || ''));
  return out;
}

const EVENT_UPDATE_BODY =
  "Hi {studentFirstName},\n\n{clubName} updated {eventName}, which you RSVP'd to. {changes}\n\n" +
  'When: {eventTime}\nWhere: {eventLocation}\n\nSee you there!\n\n{senderName}\n{clubName}';

/** Club.saveEvent */
export async function saveEvent(clubId, event, notifyStudents, sendEmail) {
  club(clubId);
  if (!(event?.name || '').trim()) fail('Give the event a title.');
  if (!event.startTime) fail('Pick when the event starts.');
  if (event.endTime && ts(event.endTime) < ts(event.startTime)) fail('The event has to end after it starts.');
  const capacity = event.capacity === '' || event.capacity === undefined ? null : event.capacity;
  if (capacity !== null && capacity < 1) fail('Capacity must be at least 1, or leave it empty for no limit.');
  const fields = {
    name: event.name.trim(),
    eventKind: event.eventKind || null,
    startTime: event.startTime,
    endTime: event.endTime || null,
    location: event.location || null,
    description: event.description || null,
    rsvpLink: event.rsvpLink || null,
    capacity,
  };
  const changes = [];
  let eventId;
  if (event.id) {
    const stored = eventFor(clubId, event);
    if (stored.cancelled) fail('This event was cancelled and can no longer be edited.');
    if (ts(stored.startTime) !== ts(event.startTime) || ts(stored.endTime) !== ts(event.endTime)) changes.push('time');
    if ((stored.location || '') !== (event.location || '')) changes.push('location');
    store.merge('Club.RecruitmentEvent', { id: event.id, ...fields }, Object.keys(fields));
    eventId = event.id;
  } else {
    eventId = `event_${clubId.replace('club_', '')}_${crypto.randomBytes(4).toString('hex')}`;
    store.create('Club.RecruitmentEvent', { id: eventId, club: { id: clubId }, ...fields });
  }

  let message = null;
  if (notifyStudents && !event.id) {
    const templates = outreachTemplates(clubId).filter((t) => t.templateKind === 'Event Announcement');
    const t = templates[0];
    message = await send(clubId, {
      messageKind: 'Event Announcement',
      subject: t ? t.subject : '{clubName}: {eventName} on {eventTime}',
      body: t ? t.body : "Hi {studentFirstName},\n\nYou're invited to {eventName}.\n\nWhen: {eventTime}\nWhere: {eventLocation}\n\n{senderName}",
      audience: 'Interested',
      event: { id: eventId },
      sendEmail: !!sendEmail,
      template: t ? { id: t.id } : null,
    });
  } else if (notifyStudents && changes.length) {
    const summary = changes.join(' and ');
    message = await send(clubId, {
      messageKind: 'Event Update',
      subject: `Updated: {eventName} — new ${summary}`,
      body: EVENT_UPDATE_BODY.replace('{changes}', `The ${summary} changed.`),
      audience: 'Event RSVPs',
      event: { id: eventId },
      sendEmail: !!sendEmail,
    });
  }
  return {
    event: store.project('Club.RecruitmentEvent', store.raw('Club.RecruitmentEvent', eventId), EVENT_FIELDS + ', rsvpCount'),
    message,
    changeSummary: changes.map((c) => `${c[0].toUpperCase()}${c.slice(1)} changed`).join('; ') || null,
  };
}

const CANCEL_BODY =
  'Hi {studentFirstName},\n\nUnfortunately {clubName} has cancelled {eventName}, which was planned for ' +
  '{eventTime}.{note}\n\nSorry for the change of plans, and thank you for your interest.\n\n{senderName}\n{clubName}';

/** Club.RecruitmentEvent.cancel */
export async function cancelEvent(eventId, note, sendEmail) {
  const ev = store.raw('Club.RecruitmentEvent', eventId) || fail('No such event.');
  if (ev.cancelled) fail('This event is already cancelled.');
  store.merge('Club.RecruitmentEvent', { id: ev.id, cancelled: true });
  if (!store.where('StudentProfile.EventAttendance', (a) => a.recruitmentEvent?.id === ev.id).length) return null;
  const extra = note && note.trim() ? ' ' + note.trim() : '';
  return sendOutreach(ev.club.id, {
    messageKind: 'Event Cancellation',
    subject: 'Cancelled: {eventName} ({eventTime})',
    body: CANCEL_BODY.replace('{note}', extra.replace(/\{/g, '(').replace(/\}/g, ')')),
    audience: 'Event RSVPs',
    event: { id: ev.id },
    sendEmail: !!sendEmail,
  });
}

// ---------- Recruiter: outreach ----------

const TEMPLATE_FIELDS = 'id, name, templateKind, subject, body, club.id';
const KIND_ORDER = (a, b) => (a.templateKind || '').localeCompare(b.templateKind || '') || (a.name || '').localeCompare(b.name || '');

/** Club.outreachTemplates: copies the starter templates to the club the first time. */
export function outreachTemplates(clubId) {
  const c = club(clubId);
  if (!c.templatesCopiedAt) {
    for (const t of store.where('Club.OutreachTemplate', (x) => !x.club)) {
      const id = t.id.replace('tmpl_starter_', `tmpl_${clubId}_`);
      if (!store.raw('Club.OutreachTemplate', id)) {
        store.create('Club.OutreachTemplate', { id, club: { id: clubId }, name: t.name, templateKind: t.templateKind, subject: t.subject, body: t.body });
      }
    }
    store.merge('Club', { id: clubId, templatesCopiedAt: new Date().toISOString() });
  }
  return store
    .where('Club.OutreachTemplate', (t) => t.club?.id === clubId)
    .sort(KIND_ORDER)
    .map((t) => store.project('Club.OutreachTemplate', t, TEMPLATE_FIELDS));
}

const PLACEHOLDER = /\{([A-Za-z]+)\}/g;
const fill = (text, values) =>
  (text || '').replace(PLACEHOLDER, (m, k) => (k in values && values[k] !== null && values[k] !== undefined ? String(values[k]) : m));
const uses = (spec, name) => (spec.subject || '').includes(`{${name}}`) || (spec.body || '').includes(`{${name}}`);

function roundName(c, n) {
  const rounds = list(c.interviewRounds).filter((r) => r && r.trim());
  if (n && n >= 1 && n <= rounds.length) return rounds[n - 1];
  return n ? `Round ${n}` : 'next round';
}

function audienceOf(c, spec, saved, rsvps, pipe) {
  const rsvpAny = new Set([...rsvps.values()].flatMap((s) => [...s]));
  switch (spec.audience) {
    case 'Event RSVPs': {
      if (!spec.event?.id) fail('Pick the event whose RSVPs should get this message.');
      const ev = eventFor(c.id, spec.event);
      return [[...(rsvps.get(ev.id) || [])].sort(), `RSVPs for ${ev.name}`];
    }
    case 'Saved':
      return [[...saved.keys()].sort(), `Students who saved ${c.name}`];
    case 'Interested':
      return [[...new Set([...saved.keys(), ...rsvpAny])].sort(), 'Interested students'];
    case 'Pipeline Stage': {
      if (!spec.stage) fail('Pick the pipeline stage to message.');
      const ids = [...pipe]
        .filter(([, cand]) => cand.stage === spec.stage && (spec.stage !== 'Interviewing' || !spec.interviewRound || (cand.interviewRound || 1) === spec.interviewRound))
        .map(([sid]) => sid);
      const label = spec.stage === 'Interviewing' && spec.interviewRound ? roundName(c, spec.interviewRound) : spec.stage;
      return [ids.sort(), `Pipeline: ${label}`];
    }
    case 'Selected Students':
      return [[...new Set(list(spec.studentIds))], 'Selected students'];
    default:
      return fail(`Unknown audience: ${spec.audience}`);
  }
}

function sender(c, spec) {
  if (spec.senderContact?.id) {
    const k = store.raw('Club.Contact', spec.senderContact.id);
    if (!k || k.club?.id !== c.id) fail('That contact belongs to another club.');
    return [k.contactKind === 'Person' ? k.name : `The ${c.name} team`, k.email, k];
  }
  const general = store.where('Club.Contact', (k) => k.club?.id === c.id && k.contactKind === 'General');
  return [`The ${c.name} team`, general[0]?.email || '', null];
}

function emailStatus(kind, st, interested, wantsEmail) {
  if (!wantsEmail) return 'In-App Only';
  if (!interested) return 'No Interest Shown';
  const pref = st.clubEmailPreference || 'All';
  if (pref === 'None' || (pref === 'Updates Only' && kind === 'Profile Match')) return 'Student Settings';
  if (!st.email) return 'No Email Address';
  return null; // allowed
}

function fallbackReason(match, st) {
  const tags = list(match?.matchedInterests);
  if (tags.length) {
    const joined = tags.length === 1 ? tags[0] : `${tags.slice(0, -1).join(', ')} and ${tags[tags.length - 1]}`;
    return `Your interest in ${joined} lines up with what we do.`;
  }
  if (st.major) return `Your background in ${st.major} caught our attention.`;
  return 'Your profile caught our attention.';
}

async function aiReasons(c, students, matches) {
  const tags = clubTags(c);
  const out = new Map();
  for (let i = 0; i < students.length; i += 15) {
    const batch = students.slice(i, i + 15);
    const people = batch.map((s) => ({
      id: s.id, major: s.major, minor: s.minor, interests: list(s.interests), bio: s.bio,
      shared_tags: list(matches.get(s.id)?.matchedInterests),
    }));
    const prompt =
      'You help a University of Michigan student club write recruiting outreach. For each student, write one or two ' +
      'sentences, addressed to the student as "you", saying specifically why they would be a good fit for the club. ' +
      'Use only the facts given about the student and the club; never invent experiences. Do not greet the student or ' +
      'sign off, and do not use their name. Return one line per student id.\n\n' +
      `Club: ${c.name || ''}\nTags: ${tags.join(', ')}\nDescription: ${c.synopsis || ''}\n\nStudents: ${JSON.stringify(people)}`;
    const res = await completeJson(prompt, {
      type: 'object',
      properties: {
        lines: {
          type: 'array',
          items: {
            type: 'object',
            properties: { student_id: { type: 'string' }, line: { type: 'string' } },
            required: ['student_id', 'line'],
            additionalProperties: false,
          },
        },
      },
      required: ['lines'],
      additionalProperties: false,
    });
    for (const l of res.lines || []) if (l.line && batch.some((s) => s.id === l.student_id)) out.set(l.student_id, String(l.line).trim());
  }
  return out;
}

/** Resolves recipients and fills in the message for each one (shared by preview and send). */
async function compose(clubId, spec) {
  const c = club(clubId);
  const [saved, rsvps] = interest(clubId);
  const pipe = pipeline(clubId);
  const [ids, label] = audienceOf(c, spec, saved, rsvps, pipe);
  const interested = new Set([...saved.keys(), ...[...rsvps.values()].flatMap((s) => [...s])]);
  // Hidden students are only reachable by clubs they interacted with.
  const students = ids
    .map((i) => store.raw('StudentProfile', i))
    .filter((s) => s && (!s.hiddenFromRecruiters || interested.has(s.id) || pipe.has(s.id)));
  const event = spec.event?.id ? eventFor(clubId, spec.event) : null;
  const [senderName, senderEmail, contact] = sender(c, spec);
  let round = null;
  if (spec.interviewRound) round = roundName(c, spec.interviewRound);
  else if (uses(spec, 'roundName')) round = 'next round';

  const lines = new Map(Object.entries(spec.personalLines || {}));
  if (uses(spec, 'matchReasons') && students.length) {
    const missing = students.filter((s) => !lines.has(s.id));
    if (missing.length) {
      const matches = new Map(clubMatchScores(clubId, missing).map((m) => [m.studentId, m]));
      let ai = new Map();
      if (spec.aiPersonalize) {
        try {
          ai = await aiReasons(c, missing, matches);
        } catch (e) {
          console.warn(`AI personalization failed for club ${clubId}: ${describeAiError(e)}`);
        }
      }
      for (const s of missing) lines.set(s.id, ai.get(s.id) || fallbackReason(matches.get(s.id), s));
    }
  }
  const baseValues = {
    clubName: c.name,
    eventName: event ? event.name : null,
    eventTime: event ? eventTime(event.startTime, event.endTime) : null,
    eventLocation: event ? event.location || 'TBA' : null,
    eventDescription: event ? event.description || '' : null,
    applicationDeadline: longDate(c.applicationDeadline) || 'soon',
    applicationLink: c.applicationLink || '',
    roundName: round,
    senderName,
    senderEmail: senderEmail || '',
  };
  const recipients = students.map((s) => {
    const values = { ...baseValues, studentFirstName: (s.name || 'there').split(/\s+/)[0], studentName: s.name, matchReasons: lines.get(s.id) };
    return {
      student: s,
      subject: fill(spec.subject, values).trim(),
      body: fill(spec.body, values).trim(),
      blocked: emailStatus(spec.messageKind, s, interested.has(s.id), !!spec.sendEmail),
    };
  });
  return {
    club: c,
    event,
    label,
    contact,
    recipients,
    lines: Object.fromEntries(students.filter((s) => lines.has(s.id)).map((s) => [s.id, lines.get(s.id)])),
    pipeline: pipe,
  };
}

const PENDING_STATUS = { Simulate: 'Simulated', 'Test Inbox': 'Sent to Test Inbox', Live: 'Sent' };

/** Club.previewOutreach */
export async function previewOutreach(clubId, spec) {
  const composed = await compose(clubId, spec);
  const rows = composed.recipients.map((r) => ({
    studentId: r.student.id,
    studentName: r.student.name,
    subject: r.subject,
    body: r.body,
    emailAllowed: r.blocked === null,
    emailStatus: r.blocked || PENDING_STATUS[config.emailDelivery],
  }));
  return {
    recipients: rows,
    emailCount: rows.filter((r) => r.emailAllowed).length,
    personalLines: composed.lines,
    emailDelivery: config.emailDelivery,
    testInbox: config.testInbox,
  };
}

/** Writes an email to the outbox folder. This rebuild has no mail provider; see README for adding one. */
function writeEmail(to, subject, content) {
  fs.mkdirSync(config.outboxDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(config.outboxDir, `${stamp}_${String(to).replace(/[^A-Za-z0-9@._-]/g, '_')}.txt`);
  fs.writeFileSync(file, `From: ${config.fromAddress}\nTo: ${to}\nSubject: ${subject}\n\n${content}\n`);
}

function deliver(composed) {
  const allowed = composed.recipients.filter((r) => r.blocked === null);
  const statuses = new Map(composed.recipients.filter((r) => r.blocked !== null).map((r) => [r.student.id, r.blocked]));
  if (!allowed.length) return [statuses, null];
  try {
    if (config.emailDelivery === 'Simulate') {
      allowed.forEach((r) => statuses.set(r.student.id, 'Simulated'));
    } else if (config.emailDelivery === 'Test Inbox') {
      const first = allowed[0];
      const names = allowed.map((r) => `- ${r.student.name} <${r.student.email}>`).join('\n');
      writeEmail(
        config.testInbox,
        `[Test] ${first.subject}`,
        `[WolverInvolved test email] Email delivery is in test-inbox mode, so this single copy came to you instead of ` +
          `${allowed.length} student(s):\n${names}\n\nThis is ${first.student.name}'s version:\n\n${first.body}`,
      );
      allowed.forEach((r) => statuses.set(r.student.id, 'Sent to Test Inbox'));
    } else {
      for (const r of allowed) {
        writeEmail(r.student.email, r.subject, r.body);
        statuses.set(r.student.id, 'Sent');
      }
    }
    return [statuses, null];
  } catch (e) {
    allowed.forEach((r) => statuses.set(r.student.id, 'Failed'));
    return [statuses, String(e.message || e).slice(0, 500)];
  }
}

/** Sends the message; returns the Club.OutreachMessage, or null when the audience is empty. */
async function send(clubId, spec) {
  const composed = await compose(clubId, spec);
  if (!composed.recipients.length) return null;
  const c = composed.club;
  const messageId = `msg_${crypto.randomUUID().replace(/-/g, '')}`;
  const [statuses, error] = spec.sendEmail
    ? deliver(composed)
    : [new Map(composed.recipients.map((r) => [r.student.id, 'In-App Only'])), null];
  const emailed = new Set(['Sent', 'Sent to Test Inbox', 'Simulated']);
  store.create('Club.OutreachMessage', {
    id: messageId,
    club: { id: c.id },
    messageKind: spec.messageKind,
    subject: spec.subject,
    body: spec.body,
    audience: spec.audience,
    audienceLabel: composed.label,
    event: composed.event ? { id: composed.event.id } : null,
    template: spec.template?.id ? { id: spec.template.id } : null,
    senderContact: composed.contact ? { id: composed.contact.id } : null,
    sendEmail: !!spec.sendEmail,
    sentAt: new Date().toISOString(),
    recipientCount: composed.recipients.length,
    emailedCount: [...statuses.values()].filter((s) => emailed.has(s)).length,
    emailDelivery: config.emailDelivery,
    emailError: error,
  });
  for (const r of composed.recipients) {
    store.create('StudentProfile.Notification', {
      id: `ntf_${messageId.slice(4, 16)}_${r.student.id}`,
      student: { id: r.student.id },
      club: { id: c.id },
      outreachMessage: { id: messageId },
      messageKind: spec.messageKind,
      title: r.subject,
      body: r.body,
      event: composed.event ? { id: composed.event.id } : null,
      emailStatus: statuses.get(r.student.id),
    });
  }
  if (spec.messageKind === 'Profile Match') {
    for (const r of composed.recipients) {
      const cur = composed.pipeline.get(r.student.id);
      if (!cur || cur.stage === 'New') {
        store.merge('Club.Candidate', { id: `cand_${c.id}_${r.student.id}`, club: { id: c.id }, student: { id: r.student.id }, stage: 'Contacted' });
      }
    }
  }
  console.log(`Club ${c.id} sent ${spec.messageKind} to ${composed.recipients.length} students (${config.emailDelivery})`);
  return store.get('Club.OutreachMessage', messageId);
}

/** Club.sendOutreach */
export async function sendOutreach(clubId, spec) {
  if (!(spec.subject || '').trim() || !(spec.body || '').trim()) fail('Add a subject and a message before sending.');
  const message = await send(clubId, spec);
  if (!message) fail('No students match this audience yet, so nothing was sent.');
  return message;
}

const KIND_GUIDE = {
  'Event Announcement': 'an announcement inviting interested students to a club event',
  'Event Update': "an update telling students who RSVP'd that an event changed",
  'Event Cancellation': 'a notice that an event was cancelled',
  'Application Announcement': "an announcement that the club's applications are open, with the deadline and link",
  'Application Round': 'a message inviting applicants to (or updating them on) an interview or application round',
  'Profile Match': 'personal outreach to a student whose profile matches the club, inviting them to apply or chat',
  General: 'a general club announcement',
};

/** Club.draftOutreach */
export async function draftOutreach(clubId, spec) {
  const c = club(clubId);
  const event = spec.event?.id ? eventFor(clubId, spec.event) : null;
  const facts = [
    `Club: ${c.name || ''}`,
    `Description: ${c.synopsis || ''}`,
    `Tags: ${clubTags(c).join(', ')}`,
    `Recruiting status: ${c.recruitingStatus || 'unknown'}`,
    `Application deadline: ${longDate(c.applicationDeadline) || 'not set'}`,
  ];
  if (c.meetingInfo) facts.push(`Meetings: ${c.meetingInfo}`);
  if (event) {
    facts.push(`Event: ${event.name} (${event.eventKind || 'event'}) — ${eventTime(event.startTime, event.endTime)}; location ${event.location || 'TBA'}. ${event.description || ''}`);
  }
  if (spec.roundName) facts.push(`Interview round: ${spec.roundName}`);
  let prompt =
    'You write recruiting messages for a University of Michigan student club. They are sent to many students through ' +
    'the WolverInvolved app and by email.\n' +
    `Write ${KIND_GUIDE[spec.messageKind] || 'a club message'}. Tone: ${spec.tone || 'Friendly'}.\n` +
    'Use these placeholders exactly where they fit, instead of real values: {studentFirstName}, {clubName}, ' +
    '{eventName}, {eventTime}, {eventLocation}, {eventDescription}, {applicationDeadline}, {applicationLink}, ' +
    '{roundName}, {matchReasons} (a personal sentence about why this student fits; profile-match messages should ' +
    'include it), {senderName}, {senderEmail}. Only use event placeholders when an event is given, and only state ' +
    "facts from the club details below. Plain text, no Markdown. Never use emojis unless the recruiter's instructions " +
    'explicitly ask for them. End with a sign-off using {senderName}.\n\n' +
    `Club details:\n${facts.join('\n')}`;
  if ((spec.currentBody || '').trim()) {
    prompt += `\n\nRevise this current draft rather than starting over:\nSubject: ${spec.currentSubject || ''}\nBody:\n${spec.currentBody}`;
  }
  if ((spec.prompt || '').trim()) {
    prompt += `\n\nThe recruiter's instructions (follow them; they take priority over the defaults above):\n${spec.prompt.trim()}`;
  }
  let draft;
  try {
    draft = await completeJson(prompt, {
      type: 'object',
      properties: { subject: { type: 'string' }, body: { type: 'string' } },
      required: ['subject', 'body'],
      additionalProperties: false,
    });
  } catch (e) {
    fail(`AI could not write a draft: ${describeAiError(e)}.`);
  }
  const subject = String(draft.subject || '').trim();
  const body = String(draft.body || '').trim();
  if (!body) fail('AI did not return a message. Try again or rephrase your prompt.');
  return { subject, body };
}
