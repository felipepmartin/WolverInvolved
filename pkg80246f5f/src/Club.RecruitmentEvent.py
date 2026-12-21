"""
Club.RecruitmentEvent Python implementations.
"""

_log = c3.log()

_CANCEL_BODY = ('Hi {studentFirstName},\n\nUnfortunately {clubName} has cancelled {eventName}, which was planned for '
                '{eventTime}.{note}\n\nSorry for the change of plans, and thank you for your interest.\n\n'
                '{senderName}\n{clubName}')


def cancel(this, note=None, sendEmail=False):
    ev = this.getMissing(include='id, name, cancelled, club.id')
    if ev.cancelled:
        raise ValueError('This event is already cancelled.')
    c3.Club.RecruitmentEvent(id=ev.id, cancelled=True).merge()
    _log.info('Cancelled event {} of club {}', ev.id, ev.club.id)
    if c3.StudentProfile.EventAttendance.fetchCount(filter=c3.Filter.eq('recruitmentEvent.id', ev.id)) == 0:
        return None
    extra = ' ' + note.strip() if note and note.strip() else ''
    spec = c3.Club.OutreachSpec(
        messageKind=c3.Club.OutreachMessage.Kind.EVENT_CANCELLATION,
        subject='Cancelled: {eventName} ({eventTime})',
        body=_CANCEL_BODY.replace('{note}', extra.replace('{', '(').replace('}', ')')),
        audience=c3.Club.OutreachMessage.Audience.EVENT_RSVPS, event=c3.Club.RecruitmentEvent(id=ev.id),
        sendEmail=bool(sendEmail))
    return c3.Club(id=ev.club.id).sendOutreach(spec)
