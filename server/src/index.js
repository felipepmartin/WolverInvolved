/*
 * WolverInvolved backend: a standalone replacement for the C3 AI platform the app was built on.
 *
 * It answers the same REST calls the React UI makes, `POST /api/8/{Type}/{action}` with a
 * `{ thisArg, args, kwargs }` envelope, so the UI in pkg80246f5f/ui/react runs unchanged.
 *
 *   node src/index.js            start (seeds the database on first run)
 *   node src/index.js --reset    reload the seed data, discarding changes
 *   node src/index.js --review-tags   also run the AI tag review on every club at startup
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { aiEnabled, MODEL } from './ai.js';
import * as D from './domain.js';
import { initMaizy, sendMessage } from './maizy.js';
import { NotFoundError, Store } from './store.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const SEED_DIR = process.env.WOLVERINVOLVED_SEED_DIR || path.resolve(root, '..', 'pkg80246f5f', 'data');
const VAR_DIR = path.join(root, 'var');
const DB_FILE = path.join(VAR_DIR, 'db.json');
const PORT = Number(process.env.PORT || 5555);

const DELIVERY = process.env.WOLVERINVOLVED_EMAIL_DELIVERY || 'Test Inbox';
if (!['Simulate', 'Test Inbox', 'Live'].includes(DELIVERY)) {
  throw new Error('WOLVERINVOLVED_EMAIL_DELIVERY must be Simulate, Test Inbox, or Live.');
}

// ---------- Data ----------

const store = new Store(DB_FILE);
if (process.argv.includes('--reset') || !fs.existsSync(DB_FILE)) {
  console.log(`Seeding the database from ${SEED_DIR}`);
  store.seed(SEED_DIR);
} else {
  store.load();
}
D.initDomain(store, {
  storageDir: path.join(VAR_DIR, 'storage'),
  outboxDir: path.join(VAR_DIR, 'outbox'),
  emailDelivery: DELIVERY,
  testInbox: process.env.WOLVERINVOLVED_TEST_INBOX || 'test-inbox@localhost',
  fromAddress: process.env.WOLVERINVOLVED_FROM_ADDRESS || 'no-reply@wolverinvolved.local',
});
initMaizy(store);

// ---------- Actions ----------

function id(thisArg) {
  if (!thisArg?.id) throw new D.UserError('This action needs a record id.');
  return thisArg.id;
}

/** Custom backend actions: (thisArg, args) => result. Keyed "Type.action". */
const ACTIONS = {
  'Club.tagCatalog': () => D.tagCatalog(),
  'Club.semanticSearch': (_, [query, limit]) => D.semanticSearch(query, limit),
  'Club.refreshEmbeddings': () => D.refreshEmbeddings(),
  'Club.refreshTagReviews': (_, [force, clubIds]) => D.refreshTagReviews(!!force, clubIds),
  'Club.candidatePool': (t, [scope]) => D.candidatePool(id(t), scope),
  'Club.candidateResumeUrl': (t, [student]) => D.candidateResumeUrl(id(t), student),
  'Club.tagFitCheck': (t, [synopsis, tags]) => D.tagFitCheck(id(t), synopsis, tags),
  'Club.saveEvent': (t, [event, notify, email]) => D.saveEvent(id(t), event || {}, !!notify, !!email),
  'Club.eventRsvps': (t, [event]) => D.eventRsvps(id(t), event),
  'Club.checkIn': (t, [event, student, status]) => D.checkIn(id(t), event, student, status),
  'Club.outreachTemplates': (t) => D.outreachTemplates(id(t)),
  'Club.draftOutreach': (t, [spec]) => D.draftOutreach(id(t), spec || {}),
  'Club.previewOutreach': (t, [spec]) => D.previewOutreach(id(t), spec || {}),
  'Club.sendOutreach': (t, [spec]) => D.sendOutreach(id(t), spec || {}),
  'Club.RecruitmentEvent.cancel': (t, [note, sendEmail]) => D.cancelEvent(id(t), note, !!sendEmail),
  'Club.Candidate.pushToStudent': (t) => D.pushToStudent(id(t)),
  'StudentProfile.recommendedClubs': (t, [limit]) => D.recommendedClubs(id(t), limit),
  'StudentProfile.clubMatchScores': (_, [club, students]) =>
    D.clubMatchScores(club?.id, (students || []).map((s) => store.raw('StudentProfile', s.id) || s)),
  'StudentProfile.uploadResume': (t, [fileName, content, contentType]) => D.uploadResume(id(t), fileName, content, contentType),
  'StudentProfile.resumeDownloadUrl': (t) => D.resumeDownloadUrl(id(t)),
  'StudentProfile.markNotificationsRead': (t, [ids]) => D.markNotificationsRead(id(t), ids),
  'StudentProfile.calendarItems': (t, [start, end, all]) => D.calendarItems(id(t), start, end, !!all),
  'MaizyChat.sendMessage': (t, [text]) => sendMessage(id(t), text),
};

const includeFields = (spec) => {
  const inc = spec?.include;
  if (!inc) return null;
  return (Array.isArray(inc) ? inc : String(inc).split(',')).map((s) => s.trim()).filter(Boolean);
};

/** The generic persistence actions every C3 entity type has. */
const GENERIC = {
  fetch: (type, _t, [spec]) => store.fetch(type, spec || {}),
  fetchCount: (type, _t, [spec]) => store.fetch(type, spec || {}).count,
  get: (type, t, [include]) => {
    const rec = store.raw(type, id(t));
    return rec ? store.project(type, rec, include) : null;
  },
  create: (type, t, [spec]) => {
    if (type === 'StudentProfile' && !(t?.name || '').trim()) throw new D.UserError('A student needs a name.');
    if (type === 'MaizyChat' && !t?.student?.id === !t?.club?.id) throw new D.UserError('A chat belongs to exactly one student or club.');
    const rec = store.create(type, t || {});
    return store.project(type, rec, spec?.returnInclude);
  },
  merge: (type, t, [spec]) => {
    const rec = store.merge(type, t || {}, includeFields(spec));
    return store.project(type, rec, spec?.returnInclude);
  },
  upsert: (type, t, [spec]) => GENERIC.merge(type, t, [spec]),
  remove: (type, t) => {
    // Recruiter check-ins win: a student can't clear an attendance the club confirmed.
    if (type === 'StudentProfile.EventAttendance' && store.raw(type, id(t))?.confirmedByClub) {
      throw new D.UserError('The club already confirmed this attendance at check-in, so it can no longer be changed.');
    }
    return store.remove(type, id(t));
  },
};

/** Rules the C3 types enforced that the UI relies on, applied to generic writes. */
function guardWrite(type, action, t) {
  if (type === 'StudentProfile.EventAttendance' && action === 'merge') {
    const existing = store.raw(type, t?.id);
    if (existing?.confirmedByClub && t.status !== existing.status) {
      throw new D.UserError('The club already confirmed this attendance at check-in, so it can no longer be changed.');
    }
    if (!existing && t.status === 'Going') {
      const ev = store.get('Club.RecruitmentEvent', t.recruitmentEvent?.id);
      if (ev?.cancelled) throw new D.UserError('This event was cancelled, so it no longer takes RSVPs.');
      if (ev?.capacity && ev.rsvpCount >= ev.capacity) throw new D.UserError(`This event is full (${ev.capacity} RSVPs).`);
    }
  }
}

async function dispatch(type, action, envelope) {
  let thisArg = envelope.thisArg;
  if (typeof thisArg === 'string') thisArg = null; // static call: the type name is sent in place of an instance
  const args = Array.isArray(envelope.args) ? envelope.args : [];
  const custom = ACTIONS[`${type}.${action}`];
  if (custom) return custom(thisArg, args, envelope.kwargs || {});
  const generic = GENERIC[action];
  if (!generic) throw new NotFoundError(`Unknown action ${type}.${action}`);
  store.table(type); // validates the type
  guardWrite(type, action, thisArg);
  return generic(type, thisArg, args);
}

// ---------- HTTP ----------

function send(res, status, body) {
  if (body === undefined || body === null) {
    res.writeHead(status === 200 ? 200 : status, { 'Content-Type': 'application/json' });
    res.end('null');
    return;
  }
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 50 * 1024 * 1024) {
        reject(new D.UserError('Request too large.'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  // The Vite dev proxy may prefix paths with /<env>/<app>; match on the API part only.
  const apiAt = url.pathname.indexOf('/api/');
  const apiPath = apiAt >= 0 ? url.pathname.slice(apiAt) : url.pathname;

  if (req.method === 'GET' && (apiPath === '/health' || url.pathname === '/health')) {
    send(res, 200, { ok: true, ai: aiEnabled(), model: MODEL, emailDelivery: DELIVERY });
    return;
  }

  const file = apiPath.match(/^\/api\/files\/([a-f0-9]+)\//);
  if (req.method === 'GET' && file) {
    const d = D.resolveDownload(file[1]);
    if (!d || !fs.existsSync(d.file)) {
      send(res, 404, { message: 'This link expired. Open the resume again from WolverInvolved.' });
      return;
    }
    res.writeHead(200, {
      'Content-Type': d.contentType,
      'Content-Disposition': `inline; filename="${d.name.replace(/"/g, '')}"`,
    });
    fs.createReadStream(d.file).pipe(res);
    return;
  }

  const m = apiPath.match(/^\/api\/\d+\/([A-Za-z][\w.]*)\/(\w+)$/);
  if (req.method !== 'POST' || !m) {
    send(res, 404, { message: `Not found: ${req.method} ${url.pathname}` });
    return;
  }
  const [, type, action] = m;
  const started = Date.now();
  try {
    const raw = await readBody(req);
    const envelope = raw ? JSON.parse(raw) : {};
    const result = await dispatch(type, action, Array.isArray(envelope) ? { args: envelope } : envelope);
    send(res, 200, result);
    if (Date.now() - started > 1000) console.log(`${type}.${action} took ${Date.now() - started} ms`);
  } catch (e) {
    const status = e instanceof NotFoundError ? 404 : e instanceof D.UserError || e instanceof SyntaxError ? 400 : 500;
    if (status === 500) console.error(`${type}.${action} failed:`, e);
    else if (!(e instanceof D.UserError)) console.warn(`${type}.${action}: ${e.message}`);
    send(res, status, { message: e.message || 'Something went wrong.' });
  }
});

process.on('SIGINT', () => {
  store.saveNow();
  process.exit(0);
});
process.on('SIGTERM', () => {
  store.saveNow();
  process.exit(0);
});

server.listen(PORT, () => {
  console.log(`WolverInvolved API on http://localhost:${PORT}`);
  console.log(`  AI: ${aiEnabled() ? `on (${MODEL})` : 'off'}  ·  email delivery: ${DELIVERY} (written to ${path.relative(process.cwd(), path.join(VAR_DIR, 'outbox')) || '.'})`);
  if (process.argv.includes('--review-tags')) {
    console.log('Running the AI tag review on every club...');
    D.refreshTagReviews(false, [])
      .then((n) => console.log(`Tag review: ${n} club(s) reviewed.`))
      .catch((e) => console.warn(`Tag review failed: ${e.message}`));
  }
});
