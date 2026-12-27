// Run with: npm test (from server/). Uses a temporary copy of the seed data; AI is off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.WOLVERINVOLVED_AI = 'off';

const { Store, compileFilter } = await import('../src/store.js');
const D = await import('../src/domain.js');
const { parseLocal, localText, eventTime } = await import('../src/time.js');

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wolverinvolved-test-'));
const store = new Store(path.join(tmp, 'db.json'));
store.seed(path.resolve(here, '..', '..', 'pkg80246f5f', 'data'));
D.initDomain(store, { storageDir: path.join(tmp, 'storage'), outboxDir: path.join(tmp, 'outbox'), emailDelivery: 'Simulate', testInbox: 't@x', fromAddress: 'f@x' });

test('filters: equality, &&, !=, intersects', () => {
  const get = (p) => ({ 'club.id': 'c1', internal: undefined, id: 'a' })[p];
  assert.equal(compileFilter('club.id == "c1" && internal != true')(get), true);
  assert.equal(compileFilter('intersects(id, ["a", "b"])')(get), true);
  assert.equal(compileFilter('club.id == "c2"')(get), false);
});

test('Ann Arbor time round-trips across daylight saving', () => {
  assert.equal(parseLocal('2026-12-15T19:00', 'x').toISOString(), '2026-12-16T00:00:00.000Z'); // EST
  assert.equal(parseLocal('2027-04-15T19:00', 'x').toISOString(), '2027-04-15T23:00:00.000Z'); // EDT
  assert.equal(localText('2026-12-16T00:00:00Z'), '2026-12-15T19:00 (Tue)');
  assert.equal(eventTime('2027-01-12T00:00:00Z', '2027-01-12T01:30:00Z'), 'Mon, Jan 11 at 7:00 PM – 8:30 PM');
});

test('seed data loads with references and the computed RSVP count', () => {
  assert.equal(store.all('Club').length, 26);
  assert.equal(store.all('StudentProfile').length, 17);
  const ev = store.fetch('Club.RecruitmentEvent', { filter: 'club.id == "club_hack-blue"', include: 'id, rsvpCount, club.name', order: 'ascending(startTime)' }).objs[0];
  assert.equal(ev.club.name, 'Hack Blue');
  assert.ok(ev.rsvpCount > 0);
});

test('recommendations put a matching club first', () => {
  const recs = D.recommendedClubs('student_jordan_lee', 5);
  assert.ok(recs.length > 0);
  assert.ok(recs[0].matchPercent >= recs[recs.length - 1].matchPercent);
  assert.ok(recs.some((r) => r.club.id === 'club_hack-blue'));
});

test('hidden students only appear to clubs they showed interest in', () => {
  const zoe = store.raw('StudentProfile', 'student_zoe_thompson');
  assert.equal(zoe.hiddenFromRecruiters, true);
  for (const c of store.all('Club')) {
    const interested = store.where('StudentProfile.ClubApplication', (a) => a.student.id === zoe.id && a.club.id === c.id).length > 0;
    const pool = D.candidatePool(c.id, 'all').map((v) => v.student.id);
    if (!interested && !store.raw('Club.Candidate', `cand_${c.id}_${zoe.id}`)) {
      const rsvped = store.where('StudentProfile.EventAttendance', (a) => a.student.id === zoe.id && store.raw('Club.RecruitmentEvent', a.recruitmentEvent.id)?.club.id === c.id).length > 0;
      if (!rsvped) assert.ok(!pool.includes(zoe.id), `${c.id} should not see Zoe`);
    }
  }
});

test('pushing a stage: New/Contacted refused, Offer shows on the tracker', () => {
  assert.throws(() => D.pushToStudent('cand_club_hack-blue_student_ethan_park'), /Students only see Applied/);
  const cand = D.pushToStudent('cand_club_hack-blue_student_arjun_patel');
  assert.equal(cand.pushedStatus, 'Offer');
  assert.equal(store.raw('StudentProfile.ClubApplication', 'app_student_arjun_patel_club_hack-blue').status, 'Offer');
});

test('outreach respects email preferences and moves profile matches to Contacted', async () => {
  const msg = await D.sendOutreach('club_hack-blue', {
    messageKind: 'Profile Match', subject: 'Hi {studentFirstName}', body: '{matchReasons} {notAPlaceholder}',
    audience: 'Selected Students', studentIds: ['student_noah_williams'], sendEmail: true,
  });
  assert.equal(msg.recipientCount, 1);
  const n = store.where('StudentProfile.Notification', (x) => x.outreachMessage?.id === msg.id)[0];
  assert.equal(n.title, 'Hi Noah');
  assert.match(n.body, /\{notAPlaceholder\}$/);
  assert.equal(n.emailStatus, 'Simulated'); // he RSVP'd to a Hack Blue event, so the club may email him
  assert.equal(store.raw('Club.Candidate', 'cand_club_hack-blue_student_noah_williams').stage, 'Contacted');
});
