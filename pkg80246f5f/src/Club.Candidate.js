/*
 * Club.Candidate implementations.
 */

var log = Logger.for('Club.Candidate');

// Club-side stages and the status the student sees for them. New and Contacted have no student-facing status.
var STUDENT_STATUS_FOR_STAGE = {
  Applied: StudentProfile.ClubApplication.Status.APPLIED,
  Interviewing: StudentProfile.ClubApplication.Status.INTERVIEWING,
  Offer: StudentProfile.ClubApplication.Status.OFFER,
  Accepted: StudentProfile.ClubApplication.Status.ACCEPTED,
  Rejected: StudentProfile.ClubApplication.Status.REJECTED,
};

function pushToStudent() {
  var me = this.getMissing({ include: 'stage, club.id, student.id' });
  var status = STUDENT_STATUS_FOR_STAGE[me.stage];
  if (!status) {
    throw new Error('Students only see Applied and later stages. Move this candidate past "' + me.stage + '" first.');
  }
  var now = DateTime.now();
  var appId = 'app_' + me.student.id + '_' + me.club.id;
  var existing = StudentProfile.ClubApplication.fetchCount({ filter: Filter.eq('id', appId) }) > 0;
  var app = StudentProfile.ClubApplication.make({ id: appId, status: status, clubUpdatedAt: now });
  if (existing) {
    app.merge();
  } else {
    app.withStudent(StudentProfile.make({ id: me.student.id })).withClub(Club.make({ id: me.club.id })).create();
  }
  Club.Candidate.make({ id: this.id, pushedStatus: status, pushedAt: now }).merge();
  log.info('Club {} pushed status {} to student {}', me.club.id, status, me.student.id);
  return Club.Candidate.make({ id: this.id }).get(
    'id, stage, interviewRound, recruiterNotes, pushedStatus, pushedAt, club.id, student.id'
  );
}
