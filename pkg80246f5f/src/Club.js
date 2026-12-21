/*
 * Club implementations.
 */

// The University of Michigan schools and colleges a club can be affiliated with, by the names students use.
// Names that would collide with a genre or theme (e.g. "Engineering", "Public Health") use the school's full name.
var UMICH_SCHOOLS = [
  'College of Engineering',
  'College of Pharmacy',
  'Ford School',
  'LSA',
  'Law School',
  'Marsal School of Education',
  'Medical School',
  'Rackham',
  'Ross',
  'SEAS',
  'SMTD',
  'School of Dentistry',
  'School of Information',
  'School of Kinesiology',
  'School of Nursing',
  'School of Public Health',
  'School of Social Work',
  'Stamps',
  'Taubman',
];

function tagCatalog() {
  var types = {};
  var genres = {};
  var themes = {};
  var schools = {};
  UMICH_SCHOOLS.forEach(function (s) { schools[s] = true; });
  Club.fetchObjStream({ include: 'clubTypes, genres, themes, schoolAffiliations' }).each(function (c) {
    if (c.clubTypes) c.clubTypes.each(function (t) { types[t] = true; });
    if (c.genres) c.genres.each(function (g) { genres[g] = true; });
    if (c.themes) c.themes.each(function (t) { themes[t] = true; });
    if (c.schoolAffiliations) c.schoolAffiliations.each(function (s) { schools[s] = true; });
  });
  return Club.TagCatalog.make({
    clubTypes: Object.keys(types).sort(),
    genres: Object.keys(genres).sort(),
    themes: Object.keys(themes).sort(),
    schoolAffiliations: Object.keys(schools).sort(function (a, b) {
      return a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0;
    }),
  });
}

// Student statuses that mean the student applied, which lets the club open their resume.
var APPLIED_STATUSES = ['Applied', 'Interviewing', 'Offer', 'Accepted', 'Rejected'];

function candidateResumeUrl(student) {
  var st = StudentProfile.make({ id: student.id }).get('resumeUrl, resumeVisibleToRecruiters');
  if (!st.resumeUrl) return null;
  if (!st.resumeVisibleToRecruiters) {
    var apps = StudentProfile.ClubApplication.fetch({
      filter: Filter.eq('student.id', student.id).and().eq('club.id', this.id),
      include: 'status',
      limit: 1,
    }).objs;
    var app = apps && apps.length > 0 ? apps[0] : null;
    if (!app || APPLIED_STATUSES.indexOf(app.status) < 0) {
      throw new Error('This student has not applied to your club or shared their resume with recruiters.');
    }
  }
  return FileSystem.generatePresignedUrl(st.resumeUrl, 'GET', '1h');
}

// Attendance values a club can record at check-in.
var CHECK_IN_STATUSES = ['Attended', 'Not Attended', 'Going'];

function checkIn(event, student, status) {
  if (CHECK_IN_STATUSES.indexOf(status) < 0) {
    throw new Error('Check-in status must be Attended, Not Attended, or Going.');
  }
  var ev = Club.RecruitmentEvent.make({ id: event.id }).get('club.id');
  if (!ev.club || ev.club.id !== this.id) throw new Error('This event belongs to another club.');
  var id = 'att_' + student.id + '_' + event.id;
  StudentProfile.EventAttendance.make({
    id: id,
    student: StudentProfile.make({ id: student.id }),
    recruitmentEvent: Club.RecruitmentEvent.make({ id: event.id }),
    status: status,
    confirmedByClub: status !== StudentProfile.EventAttendance.Status.GOING,
  }).merge({ include: 'student, recruitmentEvent, status, confirmedByClub' });
  return StudentProfile.EventAttendance.make({ id: id }).get('id, status, confirmedByClub, student.id, recruitmentEvent.id');
}

var TEMPLATE_FIELDS = 'id, name, templateKind, subject, body, club.id';

function outreachTemplates() {
  var clubId = this.id;
  var me = this.getMissing({ include: 'templatesCopiedAt' });
  if (!me.templatesCopiedAt) {
    var copies = Club.OutreachTemplate.arrayBuilder();
    Club.OutreachTemplate.fetchObjStream({ filter: '!exists(club)', include: 'id, name, templateKind, subject, body' }).each(
      function (t) {
        copies.add(
          Club.OutreachTemplate.make({
            id: t.id.replace('tmpl_starter_', 'tmpl_' + clubId + '_'),
            club: Club.make({ id: clubId }),
            name: t.name,
            templateKind: t.templateKind,
            subject: t.subject,
            body: t.body,
          })
        );
      }
    );
    var batch = copies.build();
    if (batch.length > 0) Club.OutreachTemplate.upsertBatch(batch);
    Club.make({ id: clubId, templatesCopiedAt: DateTime.now() }).merge();
  }
  return Club.OutreachTemplate.fetch({
    filter: Filter.eq('club.id', clubId),
    include: TEMPLATE_FIELDS,
    order: 'ascending(templateKind), ascending(name)',
    limit: 200,
  }).objs;
}
