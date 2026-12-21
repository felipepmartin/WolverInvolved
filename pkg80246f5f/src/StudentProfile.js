/*
 * StudentProfile implementations.
 */

var log = Logger.for('StudentProfile');

function uploadResume(fileName, content, contentType) {
  var safeName = fileName.replace(/[^A-Za-z0-9._-]/g, '_');
  var file = FileSystem.inst().makeFile(
    'wolverinvolved/resumes/' + encodeURIComponent(this.id) + '/' + safeName,
    contentType || 'application/octet-stream',
    null
  );
  file.write(content);
  StudentProfile.make({
    id: this.id,
    resumeFileName: fileName,
    resumeUrl: file.url,
    resumeContentType: contentType || 'application/octet-stream',
    resumeUploadedAt: DateTime.now(),
  }).merge();
  log.info('Stored resume {} for student {}', safeName, this.id);
  return StudentProfile.forId(this.id);
}

function resumeDownloadUrl() {
  var me = this.getMissing({ include: 'resumeUrl' });
  if (!me.resumeUrl) return null;
  return FileSystem.generatePresignedUrl(me.resumeUrl, 'GET', '1h');
}

function calendarItems(rangeStart, rangeEnd, includeAllClubs) {
  var studentId = this.id;

  // The student's saved clubs, keyed by club id.
  var appByClub = {};
  var savedClubIds = [];
  StudentProfile.ClubApplication.fetchObjStream({
    filter: Filter.eq('student.id', studentId),
    include: 'status, club.id, club.name, club.applicationDeadline, club.applicationLink',
  }).each(function (a) {
    appByClub[a.club.id] = a;
    savedClubIds.push(a.club.id);
  });

  // The student's RSVPs, keyed by event id.
  var attByEvent = {};
  StudentProfile.EventAttendance.fetchObjStream({
    filter: Filter.eq('student.id', studentId),
    include: 'status, confirmedByClub, recruitmentEvent.id',
  }).each(function (a) {
    attByEvent[a.recruitmentEvent.id] = a;
  });

  var items = [];

  // Events.
  if (includeAllClubs || savedClubIds.length > 0) {
    var evFilter = Filter.ge('startTime', rangeStart).and().le('startTime', rangeEnd);
    if (!includeAllClubs) evFilter = evFilter.and().intersects('club.id', savedClubIds);
    Club.RecruitmentEvent.fetchObjStream({
      filter: evFilter,
      include:
        'id, name, eventKind, startTime, endTime, location, description, rsvpLink, capacity, cancelled, rsvpCount, ' +
        'club.id, club.name',
    }).each(function (e) {
      var app = appByClub[e.club.id];
      var att = attByEvent[e.id];
      items.push({
        itemId: e.id,
        itemKind: StudentProfile.CalendarItem.Kind.EVENT,
        title: e.name,
        clubId: e.club.id,
        clubName: e.club.name,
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
        rsvpCount: e.rsvpCount,
      });
    });
  }

  // Deadlines.
  var dlFilter = Filter.ge('applicationDeadline', rangeStart).and().le('applicationDeadline', rangeEnd);
  if (!includeAllClubs) {
    dlFilter = savedClubIds.length > 0 ? dlFilter.and().intersects('id', savedClubIds) : null;
  }
  if (dlFilter) {
    Club.fetchObjStream({
      filter: dlFilter,
      include: 'id, name, applicationDeadline, applicationLink',
    }).each(function (c) {
      var app = appByClub[c.id];
      items.push({
        itemId: 'deadline_' + c.id,
        itemKind: StudentProfile.CalendarItem.Kind.DEADLINE,
        title: c.name + ' application due',
        clubId: c.id,
        clubName: c.name,
        startTime: c.applicationDeadline,
        description: 'Application deadline for ' + c.name + '.',
        link: c.applicationLink,
        applicationStatus: app ? app.status : null,
      });
    });
  }

  items.sort(function (a, b) {
    return a.startTime.compareTo(b.startTime);
  });

  var out = StudentProfile.CalendarItem.arrayBuilder();
  items.forEach(function (i) {
    out.add(StudentProfile.CalendarItem.make(i));
  });
  return out.build();
}

function markNotificationsRead(notificationIds) {
  var wanted = {};
  var all = !notificationIds || notificationIds.length === 0;
  if (!all) {
    notificationIds.each(function (id) {
      wanted[id] = true;
    });
  }
  var now = DateTime.now();
  var updates = StudentProfile.Notification.arrayBuilder();
  StudentProfile.Notification.fetchObjStream({
    filter: Filter.eq('student.id', this.id),
    include: 'id, readAt',
  }).each(function (n) {
    if (!n.readAt && (all || wanted[n.id])) updates.add(StudentProfile.Notification.make({ id: n.id, readAt: now }));
  });
  var batch = updates.build();
  if (batch.length > 0) StudentProfile.Notification.mergeBatch(batch);
  return batch.length;
}
