"""
Maizy, WolverInvolved's AI guide: a tool-calling chat loop over the configured completion client.

A student chat's tools act on the chat's own student (`MaizyChat#student`), and a recruiter chat's tools act on the
chat's own club (`MaizyChat#club`), never on a student or club named by the model.
"""

import json
import re
import uuid
from datetime import datetime, timedelta, timezone

_log = c3.log()

TIME_ZONE = 'America/Detroit'
APP_ID_PREFIX = 'app_'
ATT_ID_PREFIX = 'att_'

CLUB_FIELDS = ('id, name, synopsis, clubTypes, genres, themes, schoolAffiliations, recruitingStatus, applicationOpens, '
               'applicationDeadline, applicationLink, memberCount, meetingInfo, websiteUrl, instagramUrl, linkedinUrl, '
               'maizePagesUrl')

PERSONA = """You are Maizy, the AI guide inside WolverInvolved, the University of Michigan club recruiting app. You're a \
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
- Dates are in Ann Arbor time. Today is {today}."""


# ---------- Small helpers ----------

def _now_local():
    try:
        from zoneinfo import ZoneInfo
        return datetime.now(ZoneInfo(TIME_ZONE))
    except Exception:  # zoneinfo unavailable: fall back to EST, which is correct for the recruiting season
        return datetime.utcnow() - timedelta(hours=5)


def _fmt(value):
    if value is None:
        return None
    try:
        return value.isoformat()
    except AttributeError:
        return str(value)


def _first_name(name):
    return (name or 'there').split()[0]


def _lst(values):
    return list(values or [])


def _club_summary(c):
    return {
        'club_id': c.id,
        'name': c.name,
        'types': _lst(c.clubTypes),
        'themes': _lst(c.themes),
        'genres': _lst(c.genres),
        'school_affiliations': _lst(c.schoolAffiliations),
        'recruiting_status': c.recruitingStatus,
        'application_deadline': _fmt(c.applicationDeadline),
        'members': c.memberCount,
    }


class _Session(object):
    """State for one sendMessage call: the student, what changed, and the clubs the tools returned."""

    def __init__(self, student_id):
        self.student_id = student_id
        self.changes = []  # MaizyChat.Change objects, in the order Maizy made them
        self.tracker_changed = False
        self.profile_changed = False
        self.clubs_seen = {}  # club id -> name

    def changed(self, kind, summary, club_id=None, event_id=None):
        self.changes.append(c3.MaizyChat.Change(summary=summary, kind=kind, clubId=club_id, eventId=event_id))

    def saw(self, club):
        if club is not None and getattr(club, 'id', None):
            self.clubs_seen[club.id] = club.name

    def resolve_club(self, ref):
        """A Club from an id or a (partial) name; raises ValueError when nothing matches."""
        ref = (ref or '').strip()
        if not ref:
            raise ValueError('Say which club.')
        club = c3.Club.forId(ref)
        if club is None:
            lower = ref.lower()
            clubs = list(c3.Club.fetchObjStream(include=CLUB_FIELDS))
            exact = [c for c in clubs if (c.name or '').lower() == lower]
            partial = [c for c in clubs if lower in (c.name or '').lower()]
            matches = exact or partial
            if len(matches) > 1:
                raise ValueError('Several clubs match "{}": {}.'.format(ref, ', '.join(c.name for c in matches[:5])))
            club = matches[0] if matches else None
        if club is None:
            raise ValueError('No club in WolverInvolved matches "{}".'.format(ref))
        self.saw(club)
        return club

    def application(self, club_id):
        return c3.StudentProfile.ClubApplication.forId('{}{}_{}'.format(APP_ID_PREFIX, self.student_id, club_id))


# ---------- Tools ----------

def _tool_get_my_profile_and_tracker(s, args):
    st = c3.StudentProfile.forId(s.student_id)
    tracker = []
    for a in c3.StudentProfile.ClubApplication.fetchObjStream(
            filter=c3.Filter.eq('student.id', s.student_id),
            include='status, notes, club.id, club.name, club.recruitingStatus, club.applicationDeadline'):
        s.saw(a.club)
        tracker.append({'club_id': a.club.id, 'club': a.club.name, 'my_status': a.status, 'notes': a.notes,
                        'club_recruiting_status': a.club.recruitingStatus,
                        'deadline': _fmt(a.club.applicationDeadline)})
    rsvps = []
    for a in c3.StudentProfile.EventAttendance.fetchObjStream(
            filter=c3.Filter.eq('student.id', s.student_id),
            include='status, recruitmentEvent.id, recruitmentEvent.name, recruitmentEvent.startTime, '
                    'recruitmentEvent.club.id, recruitmentEvent.club.name'):
        e = a.recruitmentEvent
        rsvps.append({'event_id': e.id, 'event': e.name, 'club': e.club.name, 'start': _fmt(e.startTime),
                      'status': a.status})
    return {
        'name': st.name, 'class_year': st.classYear, 'schools': _lst(st.schools), 'major': st.major, 'minor': st.minor,
        'graduation': st.graduationTerm, 'interests': _lst(st.interests), 'bio': st.bio,
        'has_resume': bool(st.resumeFileName), 'tracker': tracker, 'event_rsvps': rsvps,
    }


def _tool_recommend_clubs(s, args):
    limit = max(1, min(int(args.get('limit') or 6), 10))
    out = []
    for r in c3.StudentProfile(id=s.student_id).recommendedClubs(limit):
        s.saw(r.club)
        row = _club_summary(r.club)
        row.update({'match_percent': r.matchPercent, 'shared_interests': _lst(r.matchedInterests),
                    'closest_description_sentence': r.closestPassage})
        app = s.application(r.club.id)
        row['in_my_tracker'] = app.status if app else None
        out.append(row)
    return {'recommendations': out, 'note': 'Ranked by tag overlap with the student\'s interests plus AI meaning match '
                                            'between their profile and each club description.'}


def _tool_search_clubs(s, args):
    query = (args.get('query') or '').strip()
    if not query:
        raise ValueError('A search query is required.')
    status = args.get('recruiting_status')
    hits = c3.Club.semanticSearch(query, 12)
    out = []
    for h in hits:
        if status and h.club.recruitingStatus != status:
            continue
        s.saw(h.club)
        row = _club_summary(h.club)
        row.update({'similarity': round(h.similarity, 3), 'closest_description_sentence': h.closestPassage})
        app = s.application(h.club.id)
        row['in_my_tracker'] = app.status if app else None
        out.append(row)
    limit = max(1, min(int(args.get('limit') or 5), 10))
    return {'results': out[:limit],
            'note': 'Ordered by meaning similarity to the query; similarity below about 0.3 is a weak match.'}


def _tool_get_club_details(s, args):
    club = s.resolve_club(args.get('club'))
    c = c3.Club.make({'id': club.id}).get(CLUB_FIELDS)
    contacts = [{'name': k.name, 'kind': k.contactKind, 'role': k.contactRole, 'email': k.email}
                for k in c3.Club.Contact.fetchObjStream(filter=c3.Filter.eq('club.id', c.id),
                                                        include='name, contactKind, contactRole, email')]
    events = []
    for e in c3.Club.RecruitmentEvent.fetchObjStream(
            filter=c3.Filter.eq('club.id', c.id), order='ascending(startTime)',
            include='id, name, eventKind, startTime, endTime, location, description'):
        att = c3.StudentProfile.EventAttendance.forId('{}{}_{}'.format(ATT_ID_PREFIX, s.student_id, e.id))
        events.append({'event_id': e.id, 'name': e.name, 'kind': e.eventKind, 'start': _fmt(e.startTime),
                       'end': _fmt(e.endTime), 'location': e.location, 'description': e.description,
                       'my_rsvp': att.status if att else None})
    app = s.application(c.id)
    row = _club_summary(c)
    row.update({
        'description': c.synopsis, 'meeting_info': c.meetingInfo, 'applications_open': _fmt(c.applicationOpens),
        'application_link': c.applicationLink, 'website': c.websiteUrl, 'instagram': c.instagramUrl,
        'linkedin': c.linkedinUrl, 'maize_pages': c.maizePagesUrl, 'recruitment_contacts': contacts,
        'events': events, 'my_tracker_status': app.status if app else None, 'my_notes': app.notes if app else None,
    })
    return row


def _tool_list_events(s, args):
    when = args.get('when') or 'upcoming'
    now = datetime.now(timezone.utc)
    filt = c3.Filter.ge('startTime', now) if when == 'upcoming' else c3.Filter.lt('startTime', now)
    days = args.get('days_ahead')
    if when == 'upcoming' and days:
        filt = filt.and_().le('startTime', now + timedelta(days=int(days)))
    if args.get('club'):
        club = s.resolve_club(args.get('club'))
        filt = filt.and_().eq('club.id', club.id)
    elif (args.get('scope') or 'my_clubs') == 'my_clubs':
        ids = [a.club.id for a in c3.StudentProfile.ClubApplication.fetchObjStream(
            filter=c3.Filter.eq('student.id', s.student_id), include='club.id')]
        if not ids:
            return {'events': [], 'note': 'The student has no saved clubs yet.'}
        filt = filt.and_().intersects('club.id', ids)
    events = []
    for e in c3.Club.RecruitmentEvent.fetchObjStream(
            filter=filt, order='ascending(startTime)' if when == 'upcoming' else 'descending(startTime)',
            include='id, name, eventKind, startTime, endTime, location, cancelled, capacity, rsvpCount, club.id, club.name'):
        if len(events) >= 15:
            break
        s.saw(e.club)
        att = c3.StudentProfile.EventAttendance.forId('{}{}_{}'.format(ATT_ID_PREFIX, s.student_id, e.id))
        events.append({'event_id': e.id, 'name': e.name, 'club': e.club.name, 'kind': e.eventKind,
                       'start': _fmt(e.startTime), 'end': _fmt(e.endTime), 'location': e.location,
                       'my_rsvp': att.status if att else None, 'cancelled': bool(e.cancelled),
                       'full': bool(e.capacity and (e.rsvpCount or 0) >= e.capacity)})
    return {'events': events}


def _tool_save_club(s, args):
    club = s.resolve_club(args.get('club'))
    if s.application(club.id):
        return {'ok': True, 'note': '{} is already in the tracker.'.format(club.name)}
    c3.StudentProfile.ClubApplication(
        id='{}{}_{}'.format(APP_ID_PREFIX, s.student_id, club.id), student=c3.StudentProfile(id=s.student_id),
        club=c3.Club(id=club.id), status=c3.StudentProfile.ClubApplication.Status.SAVED).create()
    s.tracker_changed = True
    s.changed(c3.MaizyChat.Change.Kind.TRACKER_UPDATED, 'Saved {} to your tracker'.format(club.name), club.id)
    return {'ok': True, 'status': 'Saved'}


def _tool_set_application_status(s, args):
    club = s.resolve_club(args.get('club'))
    status = args.get('status')
    app = s.application(club.id)
    if app is None:
        c3.StudentProfile.ClubApplication(
            id='{}{}_{}'.format(APP_ID_PREFIX, s.student_id, club.id), student=c3.StudentProfile(id=s.student_id),
            club=c3.Club(id=club.id), status=status).create()
    else:
        c3.StudentProfile.ClubApplication(id=app.id, status=status).merge()
    s.tracker_changed = True
    s.changed(c3.MaizyChat.Change.Kind.TRACKER_UPDATED, 'Moved {} to {}'.format(club.name, status), club.id)
    return {'ok': True, 'status': status}


def _tool_add_note(s, args):
    club = s.resolve_club(args.get('club'))
    note = (args.get('note') or '').strip()
    if not note:
        raise ValueError('The note is empty.')
    app = s.application(club.id)
    if app is None:
        raise ValueError('{} is not in the tracker yet. Save it first.'.format(club.name))
    notes = (app.notes + '\n' + note) if app.notes else note
    c3.StudentProfile.ClubApplication(id=app.id, notes=notes).merge()
    s.tracker_changed = True
    s.changed(c3.MaizyChat.Change.Kind.TRACKER_UPDATED, 'Added a note to {}'.format(club.name), club.id)
    return {'ok': True, 'notes': notes}


def _tool_remove_from_tracker(s, args):
    club = s.resolve_club(args.get('club'))
    app = s.application(club.id)
    if app is None:
        return {'ok': True, 'note': '{} was not in the tracker.'.format(club.name)}
    c3.StudentProfile.ClubApplication(id=app.id).remove()
    s.tracker_changed = True
    s.changed(c3.MaizyChat.Change.Kind.TRACKER_REMOVED, 'Removed {} from your tracker'.format(club.name), club.id)
    return {'ok': True}


def _tool_set_event_attendance(s, args):
    event = c3.Club.RecruitmentEvent.make({'id': args.get('event_id') or ''}).get(
        'id, name, startTime, cancelled, capacity, rsvpCount, club.id, club.name')
    if event is None:
        raise ValueError('No event with that id. Look it up with get_club_details or list_events.')
    s.saw(event.club)
    status = args.get('status')
    att_id = '{}{}_{}'.format(ATT_ID_PREFIX, s.student_id, event.id)
    existing = c3.StudentProfile.EventAttendance.forId(att_id)
    if existing and existing.confirmedByClub:
        raise ValueError('{} already confirmed this attendance at check-in, so it can no longer be changed.'.format(
            event.club.name))
    if event.cancelled and status == 'Going':
        raise ValueError('{} cancelled this event, so it no longer takes RSVPs.'.format(event.club.name))
    if status == 'Going' and not existing and event.capacity and (event.rsvpCount or 0) >= event.capacity:
        raise ValueError('This event is full ({} RSVPs).'.format(event.capacity))
    if status in (None, '', 'None'):
        if c3.StudentProfile.EventAttendance.forId(att_id):
            c3.StudentProfile.EventAttendance(id=att_id).remove()
        s.changed(c3.MaizyChat.Change.Kind.EVENT_ATTENDANCE,
                  'Cleared your RSVP for {} ({})'.format(event.name, event.club.name), event.club.id, event.id)
    else:
        c3.StudentProfile.EventAttendance(
            id=att_id, student=c3.StudentProfile(id=s.student_id),
            recruitmentEvent=c3.Club.RecruitmentEvent(id=event.id), status=status).merge()
        label = {'Going': "RSVP'd to", 'Attended': 'Marked you attended at',
                 'Not Attended': 'Marked you not attended at'}.get(status, 'Updated')
        s.changed(c3.MaizyChat.Change.Kind.EVENT_ATTENDANCE, '{} {} ({})'.format(label, event.name, event.club.name),
                  event.club.id, event.id)
    s.tracker_changed = True
    return {'ok': True, 'status': status or None}


def _tool_add_interests(s, args):
    add = [str(i).strip() for i in (args.get('interests') or []) if str(i).strip()]
    if not add:
        raise ValueError('No interests given.')
    st = c3.StudentProfile.make({'id': s.student_id}).get('interests')
    current = _lst(st.interests)
    lower = {i.lower() for i in current}
    new = [i for i in add if i.lower() not in lower]
    if new:
        c3.StudentProfile(id=s.student_id, interests=current + new).merge()
        s.profile_changed = True
        s.changed(c3.MaizyChat.Change.Kind.PROFILE_INTERESTS, 'Added {} to your interests'.format(', '.join(new)))
    return {'ok': True, 'interests': current + new}


_CLUB_ARG = {'type': 'string', 'description': 'Club id from a previous tool result (preferred) or the club name.'}
_STATUSES = ['Saved', 'Applied', 'Interviewing', 'Offer', 'Accepted', 'Rejected']


def _fn(name, description, properties=None, required=None):
    return {'type': 'function', 'function': {'name': name, 'description': description, 'parameters': {
        'type': 'object', 'properties': properties or {}, 'required': required or []}}}


TOOL_SPECS = [
    _fn('get_my_profile_and_tracker', "The student's profile (major, year, interests, bio), the clubs in their "
        'tracker with their status and notes, and their event RSVPs.'),
    _fn('recommend_clubs', "Clubs ranked by fit for this student, from their profile interests and bio.",
        {'limit': {'type': 'integer', 'description': 'How many clubs, 1-10. Default 6.'}}),
    _fn('search_clubs', 'Find clubs by meaning from a free-text description of what the student wants, e.g. '
        '"hands-on engineering with a sustainability angle" or "low time commitment, music".',
        {'query': {'type': 'string'},
         'recruiting_status': {'type': 'string', 'enum': ['Open', 'Upcoming', 'Rolling', 'Closed'],
                               'description': 'Only clubs with this recruiting status.'},
         'limit': {'type': 'integer', 'description': '1-10, default 5.'}}, ['query']),
    _fn('get_club_details', "Everything about one club: description, recruiting dates, application link, links, "
        "recruitment contacts, events (with the student's RSVP), and the student's tracker status.",
        {'club': _CLUB_ARG}, ['club']),
    _fn('list_events', 'Recruiting events with the student\'s RSVP status. Defaults to upcoming events for the '
        'clubs in their tracker.',
        {'club': _CLUB_ARG,
         'scope': {'type': 'string', 'enum': ['my_clubs', 'all'], 'description': 'Ignored when club is set.'},
         'when': {'type': 'string', 'enum': ['upcoming', 'past']},
         'days_ahead': {'type': 'integer', 'description': 'Only upcoming events within this many days.'}}),
    _fn('save_club', "Save a club to the student's tracker with status Saved.", {'club': _CLUB_ARG}, ['club']),
    _fn('set_application_status', "Set the student's status for a club in their tracker (saves it first if needed). "
        'Ask before setting Rejected.',
        {'club': _CLUB_ARG, 'status': {'type': 'string', 'enum': _STATUSES}}, ['club', 'status']),
    _fn('add_note', "Append a note to a club in the student's tracker.",
        {'club': _CLUB_ARG, 'note': {'type': 'string'}}, ['club', 'note']),
    _fn('remove_from_tracker', "Remove a club from the student's tracker. Always ask the student first.",
        {'club': _CLUB_ARG}, ['club']),
    _fn('set_event_attendance', 'RSVP the student to an event (Going), confirm attendance after it happened '
        '(Attended / Not Attended), or clear the RSVP (None).',
        {'event_id': {'type': 'string', 'description': 'Event id from get_club_details or list_events.'},
         'status': {'type': 'string', 'enum': ['Going', 'Attended', 'Not Attended', 'None']}},
        ['event_id', 'status']),
    _fn('add_interests', "Add interests to the student's profile. Only after the student agreed.",
        {'interests': {'type': 'array', 'items': {'type': 'string'}}}, ['interests']),
]

TOOLS = {
    'get_my_profile_and_tracker': _tool_get_my_profile_and_tracker,
    'recommend_clubs': _tool_recommend_clubs,
    'search_clubs': _tool_search_clubs,
    'get_club_details': _tool_get_club_details,
    'list_events': _tool_list_events,
    'save_club': _tool_save_club,
    'set_application_status': _tool_set_application_status,
    'add_note': _tool_add_note,
    'remove_from_tracker': _tool_remove_from_tracker,
    'set_event_attendance': _tool_set_event_attendance,
    'add_interests': _tool_add_interests,
}


def _run_tool(s, name, raw_args):
    fn = TOOLS.get(name)
    if fn is None:
        return {'error': 'Unknown tool {}.'.format(name)}
    try:
        args = json.loads(raw_args) if raw_args else {}
        return fn(s, args)
    except Exception as e:  # Report one failed tool call back to the model so it can recover or explain.
        _log.warn('Maizy tool {} failed: {}', name, str(e))
        return {'error': str(e)}


# ---------- Recruiter Maizy: helpers ----------
#
# A recruiter chat belongs to a club (MaizyChat#club). Every tool acts on that club only, and students are only ever
# looked up through Club#candidatePool, so Maizy sees exactly the candidates the recruiter UI shows (hidden students
# only after they showed interest in the club).
#
# Changes the recruiter must approve (profile edits, stage changes, pushing a status, cancelling, events that notify
# students) are only proposed: the tool stores a pending action on MaizyChat#pendingActions and returns its id.
# confirm_actions carries it out, and only in a later turn than the one that proposed it.

PENDING_LIMIT = 10
CAND_ID_PREFIX = 'cand_'
STAGES = ['New', 'Contacted', 'Applied', 'Interviewing', 'Offer', 'Accepted', 'Rejected']
STUDENT_VISIBLE_STAGES = ('Applied', 'Interviewing', 'Offer', 'Accepted', 'Rejected')
EVENT_KINDS = ['Mass Meeting', 'Info Session', 'Coffee Chat', 'Workshop', 'Social']
OUTREACH_KINDS = ['Event Announcement', 'Event Update', 'Event Cancellation', 'Application Announcement',
                  'Application Round', 'Profile Match', 'General']
AUDIENCES = ['Interested', 'Saved', 'Event RSVPs', 'Pipeline Stage', 'Selected Students']
PLACEHOLDERS = ('studentFirstName', 'studentName', 'clubName', 'eventName', 'eventTime', 'eventLocation',
                'eventDescription', 'applicationDeadline', 'applicationLink', 'roundName', 'matchReasons',
                'senderName', 'senderEmail')
_PLACEHOLDER_RE = re.compile(r'\{([A-Za-z]+)\}')

# Club profile fields Maizy may edit, with the label she and the change summary use.
PROFILE_FIELDS = [
    ('name', 'name'), ('synopsis', 'description'), ('clubTypes', 'club types'), ('genres', 'genres'),
    ('themes', 'themes'), ('schoolAffiliations', 'school affiliations'), ('recruitingStatus', 'recruiting status'),
    ('applicationOpens', 'application open date'), ('applicationDeadline', 'application deadline'),
    ('applicationLink', 'application link'), ('memberCount', 'member count'), ('meetingInfo', 'meeting info'),
    ('websiteUrl', 'website'), ('instagramUrl', 'Instagram'), ('linkedinUrl', 'LinkedIn'),
    ('maizePagesUrl', 'Maize Pages link'), ('interviewRounds', 'interview rounds'),
]
PROFILE_LABELS = dict(PROFILE_FIELDS)
LIST_FIELDS = ('clubTypes', 'genres', 'themes', 'schoolAffiliations', 'interviewRounds')
DATE_FIELDS = ('applicationOpens', 'applicationDeadline')
TAG_FIELDS = ('clubTypes', 'genres', 'themes')
RECRUITING_STATUSES = ['Open', 'Upcoming', 'Rolling', 'Closed']


def _tz():
    try:
        from zoneinfo import ZoneInfo
        return ZoneInfo(TIME_ZONE)
    except Exception:  # zoneinfo unavailable: EST is right for the recruiting season
        return timezone(timedelta(hours=-5))


def _as_datetime(value):
    """A stored datetime (datetime or ISO string) as an aware datetime, or None."""
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    if isinstance(value, str):
        value = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value


def _local_text(value):
    """'2026-12-15T19:00 (Tue)' in Ann Arbor time, or None. The part before the space can be passed back to tools."""
    dt = _as_datetime(value)
    if dt is None:
        return None
    local = dt.astimezone(_tz())
    return '{} ({})'.format(local.strftime('%Y-%m-%dT%H:%M'), local.strftime('%a'))


def _nice_date(value):
    """'Tue, Dec 15 at 7:00 PM' in Ann Arbor time."""
    dt = _as_datetime(value)
    if dt is None:
        return ''
    local = dt.astimezone(_tz())
    return '{}, {} {} at {}'.format(local.strftime('%a'), local.strftime('%b'), local.day,
                                    local.strftime('%I:%M %p').lstrip('0'))


def _parse_local(value, label, end_of_day=False):
    """A tool's local ISO time ('2026-12-15T19:00', optionally with ' (Tue)') as an aware UTC datetime, or None."""
    if value is None or str(value).strip() == '':
        return None
    text = str(value).strip().split(' ')[0].replace('Z', '+00:00')
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        raise ValueError('{} must be an Ann Arbor time like 2026-12-15T19:00.'.format(label))
    if len(text) == 10 and end_of_day:  # a date alone means the end of that day for deadlines
        dt = dt.replace(hour=23, minute=59)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=_tz())
    return dt.astimezone(timezone.utc)


def _clean_list(values):
    out, seen = [], set()
    for v in values or []:
        t = str(v).strip()
        if t and t.lower() not in seen:
            seen.add(t.lower())
            out.append(t)
    return out


def _step_label(stage, interview_round, rounds):
    if stage == 'Interviewing':
        names = [r for r in (rounds or []) if r and r.strip()] or ['Interview']
        idx = min(max((interview_round or 1) - 1, 0), len(names) - 1)
        return names[idx]
    return stage or 'New'


def _placeholders_in(text):
    return set(_PLACEHOLDER_RE.findall(text or ''))


class _RecruiterSession(object):
    """State for one recruiter sendMessage call: the club, pending actions, what changed, and students seen."""

    def __init__(self, club_id, club_name, turn, pending):
        self.club_id = club_id
        self.club_name = club_name
        self.turn = turn  # sequence of the recruiter's message in this call
        self.pending = pending  # action id -> {'tool', 'args', 'summary', 'turn', 'order'}
        self.pending_dirty = False
        self.changes = []
        self.club_changed = False
        self.events_changed = False
        self.candidates_changed = False
        self.students_seen = {}  # student id -> name
        self._pool = None
        self._club = None

    def changed(self, kind, summary, event_id=None, student_id=None, outreach=None):
        self.changes.append(c3.MaizyChat.Change(summary=summary, kind=kind, clubId=self.club_id, eventId=event_id,
                                                studentId=student_id, outreach=outreach))

    def club(self):
        if self._club is None:
            self._club = c3.Club.make({'id': self.club_id}).get(
                'id, name, interviewRounds, recruitingStatus, applicationOpens, applicationDeadline')
        return self._club

    def rounds(self):
        return [r for r in (self.club().interviewRounds or []) if r and r.strip()]

    def pool(self):
        """Every student this club may see (Club#candidatePool 'all'), best match first; cached for the call."""
        if self._pool is None:
            self._pool = list(c3.Club(id=self.club_id).candidatePool('all') or [])
        return self._pool

    def reset_pool(self):
        self._pool = None

    def resolve_student(self, ref):
        """A Club.CandidateView from a student id or (partial) name; raises ValueError when none or several match."""
        ref = (ref or '').strip()
        if not ref:
            raise ValueError('Say which student.')
        pool = self.pool()
        hit = [v for v in pool if v.student.id == ref]
        if not hit:
            lower = ref.lower()
            exact = [v for v in pool if (v.student.name or '').lower() == lower]
            hit = exact or [v for v in pool if lower in (v.student.name or '').lower()
                            or lower == (v.student.uniqname or '').lower()]
        if len(hit) > 1:
            raise ValueError('Several students match "{}": {}.'.format(ref, ', '.join(v.student.name for v in hit[:5])))
        if not hit:
            raise ValueError('No student {} can see matches "{}".'.format(self.club_name, ref))
        self.students_seen[hit[0].student.id] = hit[0].student.name
        return hit[0]

    def resolve_event(self, ref):
        """One of this club's events from an id or (partial) name; raises ValueError otherwise."""
        ref = (ref or '').strip()
        if not ref:
            raise ValueError('Say which event.')
        include = ('id, name, eventKind, startTime, endTime, location, description, rsvpLink, capacity, cancelled, '
                   'rsvpCount, club.id')
        rows = list(c3.Club.RecruitmentEvent.fetchObjStream(filter=c3.Filter.eq('club.id', self.club_id),
                                                            include=include))
        hit = [e for e in rows if e.id == ref]
        if not hit:
            lower = ref.lower()
            hit = [e for e in rows if (e.name or '').lower() == lower] or \
                  [e for e in rows if lower in (e.name or '').lower()]
            live = [e for e in hit if not e.cancelled]
            if len(hit) > 1 and len(live) == 1:
                hit = live
        if len(hit) > 1:
            raise ValueError('Several events match "{}": {}. Use list_club_events and pass the event id.'.format(
                ref, ', '.join('{} ({})'.format(e.name, _nice_date(e.startTime)) for e in hit[:5])))
        if not hit:
            raise ValueError('{} has no event matching "{}".'.format(self.club_name, ref))
        return hit[0]

    def propose(self, tool, args, summary):
        action_id = 'act_' + uuid.uuid4().hex[:8]
        order = max([a.get('order', 0) for a in self.pending.values()] or [0]) + 1
        self.pending[action_id] = {'tool': tool, 'args': args, 'summary': summary, 'turn': self.turn, 'order': order}
        if len(self.pending) > PENDING_LIMIT:
            for old in sorted(self.pending, key=lambda k: self.pending[k].get('order', 0))[:-PENDING_LIMIT]:
                del self.pending[old]
        self.pending_dirty = True
        return {'needs_confirmation': True, 'action_id': action_id, 'will_do': summary,
                'note': 'Nothing is saved yet. Show the recruiter what will change, ask for a yes, and end your reply. '
                        'Call confirm_actions with this id after they agree in their next message.'}


def _candidate_row(s, v, detailed=False):
    st, cand = v.student, v.candidate
    s.students_seen[st.id] = st.name
    row = {
        'student_id': st.id, 'name': st.name, 'class_year': st.classYear, 'major': st.major, 'minor': st.minor,
        'schools': _lst(st.schools), 'match_percent': v.matchPercent, 'shared_interests': _lst(v.matchedInterests),
        'saved_club': bool(v.saved), 'their_tracker_status': v.studentStatus,
        'rsvps': _lst(v.rsvpEvents), 'attended_count': v.attendedCount or 0,
        'pipeline_step': _step_label(cand.stage if cand else 'New', cand.interviewRound if cand else None, s.rounds()),
        'has_resume': bool(v.hasResume), 'resume_visible_to_club': bool(v.resumeVisible),
    }
    if detailed:
        row.update({
            'email': st.email, 'uniqname': st.uniqname, 'graduation': st.graduationTerm,
            'interests': _lst(st.interests), 'bio': st.bio, 'linkedin': st.linkedinUrl,
            'closest_description_sentence': v.closestPassage,
            'tag_score': round(v.tagScore or 0, 2), 'meaning_score': round(v.meaningScore or 0, 2),
            'private_notes': cand.recruiterNotes if cand else None,
            'status_pushed_to_student': cand.pushedStatus if cand else None,
            'pushed_at': _local_text(cand.pushedAt) if cand else None,
            'open_to_all_clubs': bool(v.openToAllClubs),
            'pipeline_steps': ['New', 'Contacted', 'Applied'] + (s.rounds() or ['Interview']) +
                              ['Offer', 'Accepted', 'Rejected'],
        })
    return row


def _stage_from(s, stage, interview_round):
    """(stage, round) from a stage name or interview round name, plus an optional round number."""
    text = (stage or '').strip()
    rounds = s.rounds()
    for i, name in enumerate(rounds):
        if name.lower() == text.lower():
            return 'Interviewing', i + 1
    match = [x for x in STAGES if x.lower() == text.lower()]
    if not match:
        raise ValueError('Unknown stage "{}". Use one of: {}.'.format(text, ', '.join(
            ['New', 'Contacted', 'Applied'] + (rounds or ['Interviewing']) + ['Offer', 'Accepted', 'Rejected'])))
    if match[0] == 'Interviewing':
        n = int(interview_round or 1)
        if rounds and not 1 <= n <= len(rounds):
            raise ValueError('{} has {} interview round(s).'.format(s.club_name, len(rounds)))
        return 'Interviewing', n
    return match[0], None


def _candidate_record(club_id, student_id):
    rows = c3.Club.Candidate.fetch(filter=c3.Filter.eq('id', '{}{}_{}'.format(CAND_ID_PREFIX, club_id, student_id)),
                                   include='id, stage, interviewRound, recruiterNotes', limit=1).objs or []
    return rows[0] if len(rows) > 0 else None


def _write_candidate(club_id, student_id, **fields):
    cid = '{}{}_{}'.format(CAND_ID_PREFIX, club_id, student_id)
    if _candidate_record(club_id, student_id) is None:
        fields.setdefault('stage', 'New')
        c3.Club.Candidate(id=cid, club=c3.Club(id=club_id), student=c3.StudentProfile(id=student_id), **fields).create()
    else:
        c3.Club.Candidate(id=cid, **fields).merge({'include': ', '.join(fields.keys())})
    return cid


def _audience_counts(club_id, kind, audience, send_email, event_id=None, stage=None, interview_round=None,
                     student_ids=None, subject='x', body='x'):
    """(recipients, emailed) the audience would reach, from Club#previewOutreach (no AI personalization)."""
    spec = c3.Club.OutreachSpec(
        messageKind=kind, subject=subject or 'x', body=body or 'x', audience=audience, sendEmail=bool(send_email),
        event=c3.Club.RecruitmentEvent(id=event_id) if event_id else None, stage=stage, interviewRound=interview_round,
        studentIds=student_ids or None, aiPersonalize=False)
    preview = c3.Club(id=club_id).previewOutreach(spec)
    return len(preview.recipients or []), preview.emailCount or 0


# ---------- Recruiter Maizy: read tools ----------

def _r_get_club_profile(s, args):
    fields = ', '.join(f for f, _ in PROFILE_FIELDS)
    c = c3.Club.make({'id': s.club_id}).get(fields + ', tagReviewWarn, tagReviewUnrelated')
    out = {}
    for f, _ in PROFILE_FIELDS:
        v = getattr(c, f, None)
        out[f] = _local_text(v) if f in DATE_FIELDS else (_lst(v) if f in LIST_FIELDS else v)
    out['contacts'] = [{'name': k.name, 'kind': k.contactKind, 'role': k.contactRole, 'email': k.email}
                       for k in c3.Club.Contact.fetchObjStream(filter=c3.Filter.eq('club.id', s.club_id),
                                                               include='name, contactKind, contactRole, email')]
    out['student_tag_warning'] = {'shown_to_students': bool(c.tagReviewWarn),
                                  'tags_flagged_as_unrelated': _lst(c.tagReviewUnrelated)}
    out['note'] = ('Field names here are the ones update_club_profile takes. Contacts can only be edited on the Club '
                   'Profile page.')
    return out


def _r_get_tag_options(s, args):
    cat = c3.Club.tagCatalog()
    return {'clubTypes': _lst(cat.clubTypes), 'genres': _lst(cat.genres), 'themes': _lst(cat.themes),
            'schoolAffiliations': _lst(cat.schoolAffiliations),
            'note': 'Tags other clubs use, which students pick as interests. New tags are allowed but match fewer '
                    'students.'}


def _r_search_candidates(s, args):
    scope = (args.get('scope') or 'interested').lower()
    rows = s.pool()
    if scope != 'all':
        rows = [v for v in rows if v.saved or (v.rsvpCount or 0) > 0]
    terms = [t.strip().lower() for t in str(args.get('text') or '').replace(' or ', ',').split(',') if t.strip()]
    if terms:
        def hay(v):
            st = v.student
            return ' '.join([st.name or '', st.major or '', st.minor or '', st.bio or '', st.uniqname or '',
                             ' '.join(_lst(st.interests)), ' '.join(_lst(st.schools))]).lower()
        rows = [v for v in rows if any(t in hay(v) for t in terms)]
    if args.get('class_year'):
        rows = [v for v in rows if (v.student.classYear or '').lower() == str(args['class_year']).lower()]
    if args.get('school'):
        school = str(args['school']).lower()
        rows = [v for v in rows if any(school in x.lower() for x in _lst(v.student.schools))]
    if args.get('stage'):
        stage, rnd = _stage_from(s, args.get('stage'), args.get('interview_round'))

        def on_step(v):
            c = v.candidate
            cur = c.stage if c else 'New'
            return cur == stage and (stage != 'Interviewing' or (c.interviewRound or 1) == rnd)
        rows = [v for v in rows if on_step(v)]
    if args.get('saved_only'):
        rows = [v for v in rows if v.saved]
    if args.get('rsvp_event'):
        ev = s.resolve_event(args['rsvp_event'])
        rsvp_ids = {a.student.id for a in c3.StudentProfile.EventAttendance.fetchObjStream(
            filter=c3.Filter.eq('recruitmentEvent.id', ev.id), include='student.id')}
        rows = [v for v in rows if v.student.id in rsvp_ids]
    elif args.get('rsvped_any'):
        rows = [v for v in rows if (v.rsvpCount or 0) > 0]
    if args.get('attended_any'):
        rows = [v for v in rows if (v.attendedCount or 0) > 0]
    if args.get('resume_visible'):
        rows = [v for v in rows if v.resumeVisible]
    if args.get('min_match') is not None:
        rows = [v for v in rows if (v.matchPercent or 0) >= int(args['min_match'])]
    limit = max(1, min(int(args.get('limit') or 8), 25))
    return {'total_matching': len(rows), 'candidates': [_candidate_row(s, v) for v in rows[:limit]],
            'note': 'Best match first. Interested = saved the club or RSVP\'d to one of its events.'}


def _r_get_candidate(s, args):
    return _candidate_row(s, s.resolve_student(args.get('student')), detailed=True)


def _r_list_club_events(s, args):
    when = args.get('when') or 'upcoming'
    now = datetime.now(timezone.utc)
    filt = c3.Filter.eq('club.id', s.club_id)
    if when == 'upcoming':
        filt = filt.and_().ge('startTime', now)
    elif when == 'past':
        filt = filt.and_().lt('startTime', now)
    events = list(c3.Club.RecruitmentEvent.fetchObjStream(
        filter=filt, order='descending(startTime)' if when == 'past' else 'ascending(startTime)',
        include='id, name, eventKind, startTime, endTime, location, description, capacity, cancelled, rsvpCount'))
    events = events[:20]
    counts = {}
    if events:
        for a in c3.StudentProfile.EventAttendance.fetchObjStream(
                filter=c3.Filter.intersects('recruitmentEvent.id', [e.id for e in events]),
                include='status, recruitmentEvent.id'):
            counts.setdefault(a.recruitmentEvent.id, {}).setdefault(a.status, 0)
            counts[a.recruitmentEvent.id][a.status] += 1
    return {'events': [{
        'event_id': e.id, 'name': e.name, 'kind': e.eventKind, 'start': _local_text(e.startTime),
        'end': _local_text(e.endTime), 'location': e.location, 'description': e.description,
        'capacity': e.capacity, 'cancelled': bool(e.cancelled), 'rsvp_count': e.rsvpCount or 0,
        'attendance': counts.get(e.id, {})} for e in events],
        'note': 'attendance counts students by status: Going (RSVP\'d), Attended, Not Attended.'}


def _r_get_event_rsvps(s, args):
    ev = s.resolve_event(args.get('event'))
    rows = c3.Club(id=s.club_id).eventRsvps(c3.Club.RecruitmentEvent(id=ev.id)) or []
    out = []
    for r in rows:
        s.students_seen[r.student.id] = r.student.name
        c = r.candidate
        out.append({'student_id': r.student.id, 'name': r.student.name, 'class_year': r.student.classYear,
                    'major': r.student.major, 'status': r.status, 'checked_in_by_club': bool(r.confirmedByClub),
                    'match_percent': r.matchPercent,
                    'pipeline_step': _step_label(c.stage if c else 'New', c.interviewRound if c else None, s.rounds())})
    return {'event': ev.name, 'start': _local_text(ev.startTime), 'cancelled': bool(ev.cancelled),
            'capacity': ev.capacity, 'rsvps': out}


# ---------- Recruiter Maizy: write tools ----------

def _profile_value(field, value):
    """A tool value for a club profile field, normalized and validated (dates as UTC ISO strings for storage)."""
    if field in LIST_FIELDS:
        if isinstance(value, str):
            value = [x for x in value.split(',')]
        return _clean_list(value)
    if field in DATE_FIELDS:
        dt = _parse_local(value, PROFILE_LABELS[field], end_of_day=(field == 'applicationDeadline'))
        return dt.isoformat() if dt else None
    if field == 'memberCount':
        if value in (None, ''):
            return None
        n = int(value)
        if n < 0:
            raise ValueError('Member count cannot be negative.')
        return n
    if field == 'recruitingStatus':
        match = [x for x in RECRUITING_STATUSES if x.lower() == str(value or '').strip().lower()]
        if not match:
            raise ValueError('Recruiting status must be one of {}.'.format(', '.join(RECRUITING_STATUSES)))
        return match[0]
    text = str(value).strip() if value is not None else ''
    if field == 'name' and not text:
        raise ValueError('The club needs a name.')
    return text or None


def _same_time(a, b):
    da, db = _as_datetime(a), _as_datetime(b)
    return (da.timestamp() if da else None) == (db.timestamp() if db else None)


def _same(field, a, b):
    if field in DATE_FIELDS:
        return _same_time(a, b)
    if field in LIST_FIELDS:
        return _lst(a) == _lst(b)
    return (a or None) == (b or None)


def _shown(field, value):
    if field in DATE_FIELDS:
        return _local_text(value) or '(empty)'
    if field in LIST_FIELDS:
        return ', '.join(_lst(value)) or '(empty)'
    return value if value not in (None, '') else '(empty)'


def _r_update_club_profile(s, args):
    raw = args.get('changes') or {}
    unknown = [k for k in raw if k not in PROFILE_LABELS]
    if unknown:
        raise ValueError('Maizy cannot edit {}. Editable fields: {}.'.format(', '.join(unknown), ', '.join(PROFILE_LABELS)))
    current = c3.Club.make({'id': s.club_id}).get(', '.join(PROFILE_LABELS))
    new, diff = {}, []
    for field, value in raw.items():
        v = _profile_value(field, value)
        before = getattr(current, field, None)
        if not _same(field, before, v):
            new[field] = v
            diff.append({'field': PROFILE_LABELS[field], 'before': _shown(field, before), 'after': _shown(field, v)})
    if not new:
        return {'ok': True, 'note': 'Those values are already on the profile, so there is nothing to change.'}
    result = {}
    if 'synopsis' in new or any(f in new for f in TAG_FIELDS):
        synopsis = new.get('synopsis', current.synopsis)
        tags = []
        for f in TAG_FIELDS:
            tags += _lst(new.get(f, getattr(current, f, None)))
        try:
            fit = c3.Club(id=s.club_id).tagFitCheck(synopsis or '', tags)
            result['tag_check'] = {'unrelated_tags': _lst(fit.unrelatedTags), 'warn': bool(fit.warn),
                                   'message': fit.message}
        except Exception as e:  # the AI check is advice; don't block the proposal
            _log.warn('Tag fit check for club {} failed: {}', s.club_id, str(e))
    summary = 'Update the club profile: ' + ', '.join(d['field'] for d in diff)
    result.update(s.propose('update_club_profile', {'fields': new}, summary))
    result['changes'] = diff
    return result


def _x_update_club_profile(s, args):
    fields = dict(args['fields'])
    for f in DATE_FIELDS:
        if f in fields and fields[f]:
            fields[f] = _as_datetime(fields[f])
    c3.Club(id=s.club_id, **fields).merge({'include': ', '.join(fields.keys())})
    try:  # refresh the tag review students see, as the Club Profile page does after a save
        c3.Club.refreshTagReviews(False, [s.club_id])
    except Exception as e:
        _log.warn('Tag review refresh for club {} failed: {}', s.club_id, str(e))
    s.club_changed = True
    s._club = None
    labels = [PROFILE_LABELS[f] for f in fields]
    s.changed(c3.MaizyChat.Change.Kind.CLUB_PROFILE, 'Updated the club profile: {}'.format(', '.join(labels)))
    return {'ok': True, 'saved': labels}


def _event_fields(args, stored=None):
    """Event fields from tool args, over the stored event's values when editing."""
    def pick(key, field):
        if key in args:
            return args.get(key)
        return getattr(stored, field, None) if stored is not None else None

    name = (pick('name', 'name') or '').strip()
    if not name:
        raise ValueError('Give the event a name.')
    kind = pick('event_kind', 'eventKind')
    if kind and kind not in EVENT_KINDS:
        raise ValueError('Event kind must be one of {}.'.format(', '.join(EVENT_KINDS)))
    start = _parse_local(args['start'], 'Start') if 'start' in args else _as_datetime(getattr(stored, 'startTime', None))
    if start is None:
        raise ValueError('Say when the event starts.')
    end = _parse_local(args['end'], 'End') if 'end' in args else _as_datetime(getattr(stored, 'endTime', None))
    if end is not None and end <= start:
        raise ValueError('The event has to end after it starts.')
    capacity = pick('capacity', 'capacity')
    capacity = int(capacity) if capacity not in (None, '') else None
    return {'name': name, 'eventKind': kind or None, 'startTime': start.isoformat(),
            'endTime': end.isoformat() if end else None, 'location': (pick('location', 'location') or None),
            'description': (pick('description', 'description') or None),
            'rsvpLink': (pick('rsvp_link', 'rsvpLink') or None), 'capacity': capacity}


def _event_obj(fields, event_id=None):
    f = dict(fields)
    f['startTime'] = _as_datetime(f['startTime'])
    f['endTime'] = _as_datetime(f.get('endTime'))
    if event_id:
        f['id'] = event_id
    return c3.Club.RecruitmentEvent(**{k: v for k, v in f.items() if v is not None or event_id})


def _event_summary(fields):
    where = ' at {}'.format(fields['location']) if fields.get('location') else ''
    return '{} on {}{}'.format(fields['name'], _nice_date(fields['startTime']), where)


def _r_create_event(s, args):
    fields = _event_fields(args)
    notify = bool(args.get('notify_students'))
    email = bool(args.get('send_email')) and notify
    if not notify:
        return _x_create_event(s, {'fields': fields, 'notify': False, 'email': False})
    reach, emailed = _audience_counts(s.club_id, 'Event Announcement', 'Interested', email)
    summary = 'Create {} and announce it to {} interested student(s){}'.format(
        _event_summary(fields), reach, ' ({} by email)'.format(emailed) if email else ' (in-app only, no email)')
    out = s.propose('create_event', {'fields': fields, 'notify': True, 'email': email}, summary)
    out.update({'event': fields['name'], 'start': _local_text(fields['startTime']), 'students_notified': reach,
                'students_emailed': emailed if email else 0})
    return out


def _x_create_event(s, args):
    res = c3.Club(id=s.club_id).saveEvent(_event_obj(args['fields']), bool(args['notify']), bool(args['email']))
    ev = res.event
    s.events_changed = True
    msg = res.message
    told = ''
    if msg is not None:
        told = ' and announced it to {} student(s){}'.format(
            msg.recipientCount or 0, ', {} by email'.format(msg.emailedCount) if msg.emailedCount else '')
    s.changed(c3.MaizyChat.Change.Kind.CLUB_EVENT, 'Created {}{}'.format(_event_summary(args['fields']), told), ev.id)
    return {'ok': True, 'event_id': ev.id, 'notified': msg.recipientCount if msg is not None else 0}


def _r_update_event(s, args):
    ev = s.resolve_event(args.get('event'))
    if ev.cancelled:
        raise ValueError('{} was cancelled and can no longer be edited.'.format(ev.name))
    fields = _event_fields(args, ev)
    moved = []
    if not _same_time(ev.startTime, fields['startTime']) or not _same_time(ev.endTime, fields['endTime']):
        moved.append('time')
    if (ev.location or '') != (fields['location'] or ''):
        moved.append('location')
    notify = bool(args.get('notify_rsvps')) and bool(moved) and (ev.rsvpCount or 0) > 0
    email = bool(args.get('send_email')) and notify
    if not notify:
        return _x_update_event(s, {'event_id': ev.id, 'fields': fields, 'notify': False, 'email': False})
    reach, emailed = _audience_counts(s.club_id, 'Event Update', 'Event RSVPs', email, event_id=ev.id)
    summary = 'Update {} (new {}) and tell its {} RSVP(s){}'.format(
        ev.name, ' and '.join(moved), reach, ' ({} by email)'.format(emailed) if email else ' (in-app only)')
    return s.propose('update_event', {'event_id': ev.id, 'fields': fields, 'notify': True, 'email': email}, summary)


def _x_update_event(s, args):
    res = c3.Club(id=s.club_id).saveEvent(_event_obj(args['fields'], args['event_id']), bool(args['notify']),
                                          bool(args['email']))
    s.events_changed = True
    msg = res.message
    told = ' and told {} RSVP(s)'.format(msg.recipientCount) if msg is not None else ''
    what = res.changeSummary or 'details changed'
    s.changed(c3.MaizyChat.Change.Kind.CLUB_EVENT, 'Updated {} ({}){}'.format(args['fields']['name'], what.lower(),
                                                                             told), args['event_id'])
    return {'ok': True, 'changes': res.changeSummary, 'notified': msg.recipientCount if msg is not None else 0}


def _r_cancel_event(s, args):
    ev = s.resolve_event(args.get('event'))
    if ev.cancelled:
        return {'ok': True, 'note': '{} is already cancelled.'.format(ev.name)}
    email = bool(args.get('send_email'))
    rsvps = ev.rsvpCount or 0
    summary = 'Cancel {} ({}){}'.format(
        ev.name, _nice_date(ev.startTime),
        ' and tell its {} RSVP(s){}'.format(rsvps, ' by email too' if email else ' in the app') if rsvps else
        ' (nobody has RSVP\'d)')
    return s.propose('cancel_event', {'event_id': ev.id, 'name': ev.name, 'note': args.get('note') or None,
                                      'email': email}, summary)


def _x_cancel_event(s, args):
    msg = c3.Club.RecruitmentEvent(id=args['event_id']).cancel(args.get('note'), bool(args.get('email')))
    s.events_changed = True
    told = ' and told {} RSVP(s)'.format(msg.recipientCount) if msg is not None else ''
    s.changed(c3.MaizyChat.Change.Kind.CLUB_EVENT, 'Cancelled {}{}'.format(args['name'], told), args['event_id'])
    return {'ok': True}


def _r_add_candidate_note(s, args):
    v = s.resolve_student(args.get('student'))
    note = (args.get('note') or '').strip()
    if not note:
        raise ValueError('The note is empty.')
    rec = _candidate_record(s.club_id, v.student.id)
    notes = (rec.recruiterNotes + '\n' + note) if rec and rec.recruiterNotes else note
    _write_candidate(s.club_id, v.student.id, recruiterNotes=notes)
    s.candidates_changed = True
    s.reset_pool()
    s.changed(c3.MaizyChat.Change.Kind.CANDIDATE, 'Added a private note on {}'.format(v.student.name),
              student_id=v.student.id)
    return {'ok': True, 'notes': notes}


def _students_arg(args):
    refs = args.get('students')
    if isinstance(refs, str):
        refs = [refs]
    refs = [r for r in (refs or []) if str(r).strip()]
    if not refs:
        raise ValueError('Say which students.')
    return refs


def _r_set_candidate_stage(s, args):
    stage, rnd = _stage_from(s, args.get('stage'), args.get('interview_round'))
    label = _step_label(stage, rnd, s.rounds())
    moves, already = [], []
    for ref in _students_arg(args):
        v = s.resolve_student(ref)
        c = v.candidate
        before = _step_label(c.stage if c else 'New', c.interviewRound if c else None, s.rounds())
        if c and c.stage == stage and (stage != 'Interviewing' or (c.interviewRound or 1) == rnd):
            already.append(v.student.name)
            continue
        moves.append({'student_id': v.student.id, 'name': v.student.name, 'before': before})
    if not moves:
        return {'ok': True, 'note': '{} already at {}.'.format(', '.join(already), label)}
    summary = 'Move {} to {}'.format(', '.join('{} (now {})'.format(m['name'], m['before']) for m in moves), label)
    out = s.propose('set_candidate_stage', {'stage': stage, 'round': rnd, 'label': label, 'moves': moves}, summary)
    if stage in STUDENT_VISIBLE_STAGES:
        out['reminder'] = ('Students do not see this until you push it with push_status_to_student; they would see "{}".'
                           .format('Interviewing' if stage == 'Interviewing' else stage))
    if already:
        out['already_there'] = already
    return out


def _x_set_candidate_stage(s, args):
    for m in args['moves']:
        _write_candidate(s.club_id, m['student_id'], stage=args['stage'], interviewRound=args.get('round'))
        s.changed(c3.MaizyChat.Change.Kind.CANDIDATE, 'Moved {} to {}'.format(m['name'], args['label']),
                  student_id=m['student_id'])
    s.candidates_changed = True
    s.reset_pool()
    return {'ok': True, 'moved': [m['name'] for m in args['moves']]}


def _pending_stage(s, student_id):
    """The stage a pending, not yet confirmed set_candidate_stage action would give the student, or None."""
    for a in s.pending.values():
        if a['tool'] == 'set_candidate_stage' and any(m['student_id'] == student_id for m in a['args']['moves']):
            return a['args']['stage']
    return None


def _r_push_status_to_student(s, args):
    pushes = []
    for ref in _students_arg(args):
        v = s.resolve_student(ref)
        stage = _pending_stage(s, v.student.id) or (v.candidate.stage if v.candidate else 'New')
        if stage not in STUDENT_VISIBLE_STAGES:
            raise ValueError('{} is at {}, which students never see. Move them to Applied or later first.'.format(
                v.student.name, stage))
        pushes.append({'student_id': v.student.id, 'name': v.student.name, 'shows': stage})
    summary = 'Show on the students\' trackers: ' + ', '.join('{} sees "{}"'.format(p['name'], p['shows'])
                                                             for p in pushes)
    return s.propose('push_status_to_student', {'pushes': pushes}, summary)


def _x_push_status_to_student(s, args):
    shown = []
    for p in args['pushes']:
        cand = c3.Club.Candidate(id='{}{}_{}'.format(CAND_ID_PREFIX, s.club_id, p['student_id'])).pushToStudent()
        shown.append(cand.pushedStatus)
        s.changed(c3.MaizyChat.Change.Kind.CANDIDATE,
                  'Showed "{}" on {}\'s tracker'.format(cand.pushedStatus, p['name']), student_id=p['student_id'])
    s.candidates_changed = True
    s.reset_pool()
    return {'ok': True, 'shown': shown}


def _r_save_outreach_draft(s, args):
    kind = args.get('message_kind') or 'General'
    if kind not in OUTREACH_KINDS:
        raise ValueError('Message kind must be one of {}.'.format(', '.join(OUTREACH_KINDS)))
    subject, body = (args.get('subject') or '').strip(), (args.get('body') or '').strip()
    if not subject or not body:
        raise ValueError('A draft needs a subject and a body.')
    used = _placeholders_in(subject) | _placeholders_in(body)
    bad = sorted(used - set(PLACEHOLDERS))
    if bad:
        raise ValueError('Unknown placeholder(s) {}. Use only: {}.'.format(
            ', '.join('{' + b + '}' for b in bad), ', '.join('{' + p + '}' for p in PLACEHOLDERS)))
    audience = args.get('audience') or {'Application Round': 'Pipeline Stage',
                                        'Profile Match': 'Selected Students',
                                        'Event Update': 'Event RSVPs',
                                        'Event Cancellation': 'Event RSVPs'}.get(kind, 'Interested')
    if audience not in AUDIENCES:
        raise ValueError('Audience must be one of {}.'.format(', '.join(AUDIENCES)))
    event = s.resolve_event(args['event']) if args.get('event') else None
    if any(p.startswith('event') for p in used) and event is None:
        raise ValueError('The draft uses event placeholders; say which event it is about.')
    if audience == 'Event RSVPs' and event is None:
        raise ValueError('Say which event\'s RSVPs should get this.')
    stage, rnd = (None, None)
    if audience == 'Pipeline Stage':
        stage, rnd = _stage_from(s, args.get('stage') or 'Interviewing', args.get('interview_round'))
    students = []
    if audience == 'Selected Students':
        students = [s.resolve_student(r).student.id for r in _students_arg(args)]
    reach, emailed = _audience_counts(s.club_id, kind, audience, True, event_id=event.id if event else None,
                                      stage=stage, interview_round=rnd, student_ids=students, subject=subject,
                                      body=body)
    outreach = c3.MaizyChat.Change.Outreach(
        messageKind=kind, subject=subject, body=body, audience=audience, eventId=event.id if event else None,
        stage=stage, interviewRound=rnd, studentIds=students or None, recipientCount=reach, emailCount=emailed)
    s.changed(c3.MaizyChat.Change.Kind.OUTREACH_DRAFT, 'Drafted "{}"'.format(subject), event.id if event else None,
              outreach=outreach)
    who = {'Interested': 'all interested students', 'Saved': 'students who saved the club',
           'Event RSVPs': 'RSVPs for {}'.format(event.name if event else 'the event'),
           'Pipeline Stage': 'candidates at {}'.format(_step_label(stage, rnd, s.rounds()) if stage else ''),
           'Selected Students': 'the selected students'}[audience]
    return {'ok': True, 'audience': who, 'recipients': reach, 'could_be_emailed': emailed,
            'note': 'Saved as a draft card in the chat with an "Open in Outreach" button. Nothing was sent; the '
                    'recruiter previews and sends it on the Outreach page.'}


EXECUTORS = {
    'update_club_profile': _x_update_club_profile,
    'create_event': _x_create_event,
    'update_event': _x_update_event,
    'cancel_event': _x_cancel_event,
    'set_candidate_stage': _x_set_candidate_stage,
    'push_status_to_student': _x_push_status_to_student,
}


def _r_confirm_actions(s, args):
    ids = args.get('action_ids') or []
    if isinstance(ids, str):
        ids = [ids]
    results = []
    for action_id in sorted(ids, key=lambda i: s.pending.get(i, {}).get('order', 0)):
        a = s.pending.get(action_id)
        if a is None:
            results.append({'action_id': action_id, 'error': 'No pending action with this id: it was done, replaced, '
                                                             'or expired (proposals last one message). Propose it '
                                                             'again.'})
            continue
        if a['turn'] >= s.turn:
            results.append({'action_id': action_id, 'error': 'This was proposed in this same reply. Show it to the '
                                                             'recruiter and wait for their yes.'})
            continue
        try:
            out = EXECUTORS[a['tool']](s, a['args'])
            del s.pending[action_id]
            s.pending_dirty = True
            results.append({'action_id': action_id, 'done': a['summary'], 'result': out})
        except Exception as e:  # report and keep going with the other confirmed actions
            _log.warn('Maizy action {} ({}) failed: {}', action_id, a['tool'], str(e))
            results.append({'action_id': action_id, 'error': str(e)})
    return {'results': results}


def _r_list_pending_actions(s, args):
    return {'pending': [{'action_id': k, 'will_do': v['summary']}
                        for k, v in sorted(s.pending.items(), key=lambda kv: kv[1].get('order', 0))]}


_STUDENT_REF = {'type': 'string', 'description': 'Student id from a previous tool result (preferred) or their name.'}
_STUDENTS_REF = {'type': 'array', 'items': {'type': 'string'}, 'description': 'Student ids (preferred) or names.'}
_EVENT_REF = {'type': 'string', 'description': 'Event id from list_club_events (preferred) or the event name.'}
_STAGE_ARG = {'type': 'string', 'description': 'A stage (New, Contacted, Applied, Interviewing, Offer, Accepted, '
                                               'Rejected) or one of the club\'s interview round names.'}
_ROUND_ARG = {'type': 'integer', 'description': '1-based interview round when stage is Interviewing.'}
_EVENT_PROPS = {
    'name': {'type': 'string'},
    'event_kind': {'type': 'string', 'enum': EVENT_KINDS},
    'start': {'type': 'string', 'description': 'Ann Arbor local time, e.g. 2026-12-15T19:00.'},
    'end': {'type': 'string', 'description': 'Ann Arbor local time.'},
    'location': {'type': 'string'},
    'description': {'type': 'string', 'description': 'What students will do and why to come.'},
    'capacity': {'type': 'integer', 'description': 'RSVP limit; leave out for no limit.'},
    'rsvp_link': {'type': 'string'},
}
_PROFILE_PROPS = {
    'name': {'type': 'string'},
    'synopsis': {'type': 'string', 'description': 'The club description students read (paragraphs split by a blank '
                                                 'line).'},
    'clubTypes': {'type': 'array', 'items': {'type': 'string'}, 'description': 'Full new list.'},
    'genres': {'type': 'array', 'items': {'type': 'string'}, 'description': 'Full new list.'},
    'themes': {'type': 'array', 'items': {'type': 'string'}, 'description': 'Full new list.'},
    'schoolAffiliations': {'type': 'array', 'items': {'type': 'string'},
                           'description': 'Full new list; empty means open to all schools.'},
    'recruitingStatus': {'type': 'string', 'enum': RECRUITING_STATUSES},
    'applicationOpens': {'type': 'string', 'description': 'Ann Arbor local time, or empty to clear.'},
    'applicationDeadline': {'type': 'string', 'description': 'Ann Arbor local time, or empty to clear.'},
    'applicationLink': {'type': 'string'},
    'memberCount': {'type': 'integer'},
    'meetingInfo': {'type': 'string'},
    'websiteUrl': {'type': 'string'},
    'instagramUrl': {'type': 'string'},
    'linkedinUrl': {'type': 'string'},
    'maizePagesUrl': {'type': 'string'},
    'interviewRounds': {'type': 'array', 'items': {'type': 'string'},
                        'description': 'Full new list of interview round names, in order.'},
}

RECRUITER_TOOL_SPECS = [
    _fn('get_club_profile', 'The club\'s full profile: description, tags, school affiliations, recruiting status and '
        'dates, links, interview rounds, contacts, and whether students see a tag warning.'),
    _fn('get_tag_options', 'Club types, genres, themes, and school affiliations used across WolverInvolved.'),
    _fn('update_club_profile', 'PROPOSE edits to the club profile. Pass only the fields to change (list fields as the '
        'full new list). Returns before/after and an action_id; nothing is saved until confirm_actions.',
        {'changes': {'type': 'object', 'properties': _PROFILE_PROPS}}, ['changes']),
    _fn('search_candidates', 'Find students in the club\'s candidate pool, best match first. All filters optional.',
        {'scope': {'type': 'string', 'enum': ['interested', 'all'],
                   'description': 'interested (default): saved the club or RSVP\'d. all: every student open to '
                                  'recruiters plus anyone in the pipeline.'},
         'text': {'type': 'string', 'description': 'Words to find in name, major, minor, interests, bio, or schools; '
                                                   'comma-separate alternatives, e.g. "fintech, finance".'},
         'class_year': {'type': 'string', 'enum': ['Freshman', 'Sophomore', 'Junior', 'Senior', 'Graduate']},
         'school': {'type': 'string', 'description': 'U-M school or college, e.g. Ross, LSA.'},
         'stage': _STAGE_ARG, 'interview_round': _ROUND_ARG,
         'saved_only': {'type': 'boolean'},
         'rsvp_event': _EVENT_REF,
         'rsvped_any': {'type': 'boolean', 'description': 'Only students who RSVP\'d to any club event.'},
         'attended_any': {'type': 'boolean', 'description': 'Only students who attended a club event.'},
         'resume_visible': {'type': 'boolean', 'description': 'Only students whose resume the club may see.'},
         'min_match': {'type': 'integer', 'description': 'Minimum match percent, 0-100.'},
         'limit': {'type': 'integer', 'description': '1-25, default 8.'}}),
    _fn('get_candidate', 'One candidate in depth: profile, bio, why they match, RSVPs, pipeline step, private notes, '
        'what their tracker shows, and resume access.', {'student': _STUDENT_REF}, ['student']),
    _fn('add_candidate_note', 'Append a private recruiter note to a candidate (never shown to the student).',
        {'student': _STUDENT_REF, 'note': {'type': 'string'}}, ['student', 'note']),
    _fn('set_candidate_stage', 'PROPOSE moving candidates to a pipeline step. Returns an action_id; nothing changes '
        'until confirm_actions.', {'students': _STUDENTS_REF, 'stage': _STAGE_ARG, 'interview_round': _ROUND_ARG},
        ['students', 'stage']),
    _fn('push_status_to_student', 'PROPOSE showing each candidate\'s current (or just-proposed) stage on the '
        'student\'s own tracker. Only Applied and later; interview rounds show as Interviewing. Returns an action_id.',
        {'students': _STUDENTS_REF}, ['students']),
    _fn('list_club_events', 'The club\'s events with RSVP and attendance counts.',
        {'when': {'type': 'string', 'enum': ['upcoming', 'past', 'all'], 'description': 'Default upcoming.'}}),
    _fn('get_event_rsvps', 'Who RSVP\'d to one of the club\'s events, with attendance, match, and pipeline step.',
        {'event': _EVENT_REF}, ['event']),
    _fn('create_event', 'Create a club event. With notify_students=false it is created right away. With '
        'notify_students=true it is only PROPOSED (returns how many students would be told and an action_id); the '
        'announcement goes to interested students, and send_email also emails those who allow it.',
        dict(_EVENT_PROPS, notify_students={'type': 'boolean'}, send_email={'type': 'boolean'}),
        ['name', 'start', 'notify_students']),
    _fn('update_event', 'Change one of the club\'s events; pass only the fields to change. With notify_rsvps=true and '
        'a new time or location it is only PROPOSED and RSVPs get an update; otherwise it saves right away.',
        dict(_EVENT_PROPS, event=_EVENT_REF, notify_rsvps={'type': 'boolean'}, send_email={'type': 'boolean'}),
        ['event']),
    _fn('cancel_event', 'PROPOSE cancelling an event. RSVPs get a cancellation notice (send_email also emails them).',
        {'event': _EVENT_REF, 'note': {'type': 'string', 'description': 'Optional line for the notice.'},
         'send_email': {'type': 'boolean'}}, ['event']),
    _fn('save_outreach_draft', 'Save a message draft for the recruiter to review and send on the Outreach page. '
        'Never sends. Returns how many students the audience reaches.',
        {'message_kind': {'type': 'string', 'enum': OUTREACH_KINDS},
         'subject': {'type': 'string'}, 'body': {'type': 'string'},
         'audience': {'type': 'string', 'enum': AUDIENCES,
                      'description': 'Default: Interested; Pipeline Stage for Application Round; Selected Students '
                                     'for Profile Match; Event RSVPs for event updates and cancellations.'},
         'event': _EVENT_REF, 'stage': _STAGE_ARG, 'interview_round': _ROUND_ARG,
         'students': dict(_STUDENTS_REF, description='For the Selected Students audience.')},
        ['message_kind', 'subject', 'body']),
    _fn('confirm_actions', 'Carry out proposed actions after the recruiter said yes in a later message.',
        {'action_ids': {'type': 'array', 'items': {'type': 'string'}}}, ['action_ids']),
    _fn('list_pending_actions', 'Proposed actions still waiting for the recruiter\'s yes.'),
]

RECRUITER_TOOLS = {
    'get_club_profile': _r_get_club_profile,
    'get_tag_options': _r_get_tag_options,
    'update_club_profile': _r_update_club_profile,
    'search_candidates': _r_search_candidates,
    'get_candidate': _r_get_candidate,
    'add_candidate_note': _r_add_candidate_note,
    'set_candidate_stage': _r_set_candidate_stage,
    'push_status_to_student': _r_push_status_to_student,
    'list_club_events': _r_list_club_events,
    'get_event_rsvps': _r_get_event_rsvps,
    'create_event': _r_create_event,
    'update_event': _r_update_event,
    'cancel_event': _r_cancel_event,
    'save_outreach_draft': _r_save_outreach_draft,
    'confirm_actions': _r_confirm_actions,
    'list_pending_actions': _r_list_pending_actions,
}

RECRUITER_PERSONA = """You are Maizy, the AI assistant in WolverInvolved for Clubs, the recruiter side of the University \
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
- Times are Ann Arbor time. Pass them to tools like 2026-12-15T19:00. Today is {today}."""


def _recruiter_prompt(club):
    today = _now_local().strftime('%A, %B %d, %Y')
    upcoming = c3.Club.RecruitmentEvent.fetchCount(filter=c3.Filter.eq('club.id', club.id).and_().ge(
        'startTime', datetime.now(timezone.utc)).and_().ne('cancelled', True))
    rounds = [r for r in (club.interviewRounds or []) if r and r.strip()]
    about = ('Club snapshot: recruiting status {status}; applications open {opens}; deadline {deadline}. Interview '
             'rounds: {rounds}. {n} upcoming event(s). Call tools for details.').format(
        status=club.recruitingStatus or 'not set', opens=_local_text(club.applicationOpens) or 'not set',
        deadline=_local_text(club.applicationDeadline) or 'not set',
        rounds=', '.join(rounds) if rounds else 'none named (one generic Interview step)', n=upcoming)
    return RECRUITER_PERSONA.replace('{club}', club.name or 'the club').replace('{today}', today) + '\n\n' + about


def _run_recruiter_tool(s, name, raw_args):
    fn = RECRUITER_TOOLS.get(name)
    if fn is None:
        return {'error': 'Unknown tool {}.'.format(name)}
    try:
        args = json.loads(raw_args) if raw_args else {}
        return fn(s, args)
    except Exception as e:  # Report one failed tool call back to the model so it can recover or explain.
        _log.warn('Maizy recruiter tool {} failed: {}', name, str(e))
        return {'error': str(e)}


def _mentioned_students(text, seen):
    lower = (text or '').lower()
    return [sid for sid, name in seen.items() if name and name.lower() in lower]


# ---------- Conversation ----------

def _system_prompt(student):
    today = _now_local().strftime('%A, %B %d, %Y')
    tracker = c3.StudentProfile.ClubApplication.fetchCount(filter=c3.Filter.eq('student.id', student.id))
    about = ('You are talking with {name} ({year} {major}{school}). Interests on their profile: {interests}. They have '
             '{n} club(s) in their tracker. Call get_my_profile_and_tracker for details.').format(
        name=student.name, year=student.classYear or '', major=student.major or 'undeclared',
        school=', ' + ' and '.join(_lst(student.schools)) if student.schools else '',
        interests=', '.join(_lst(student.interests)) or 'none yet', n=tracker)
    return PERSONA.format(today=today) + '\n\n' + about


def _history(chat_id, limit):
    """The chat's recent messages in OpenAI format, starting at a student message so tool calls stay paired."""
    rows = list(c3.MaizyChat.Message.fetch(
        filter=c3.Filter.eq('chat.id', chat_id), order='descending(sequence)', limit=limit,
        include='sequence, role, content, llmMessage').objs or [])
    rows.reverse()
    while rows and rows[0].role != c3.MaizyChat.Message.Role.USER:
        rows.pop(0)
    msgs = []
    for m in rows:
        if m.llmMessage:
            msgs.append(json.loads(m.llmMessage))
        elif m.role == c3.MaizyChat.Message.Role.USER:
            msgs.append({'role': 'user', 'content': m.content or ''})
        else:
            msgs.append({'role': 'assistant', 'content': m.content or ''})
    return msgs


def _next_sequence(chat_id):
    last = c3.MaizyChat.Message.fetch(filter=c3.Filter.eq('chat.id', chat_id), order='descending(sequence)',
                                      limit=1, include='sequence').objs
    return (last[0].sequence if last else 0) + 1


def _new_id():
    return 'maizy_msg_' + uuid.uuid4().hex


def _mentioned_clubs(text, seen):
    lower = (text or '').lower()
    return [cid for cid, name in seen.items() if name and name.lower() in lower]


def _converse(chat, text, system, tool_specs, run_tool, seq, cfg):
    """
    Saves the user's message (sequence `seq`), runs the tool-calling loop, and saves the internal tool messages.
    Returns (user message, final reply text, sequence of the last saved message, tool call count).
    """
    client = c3.GenaiCore.Llm.Completion.Client.forConfigKey(cfg.completionClientKey or 'claude-sonnet-4.6')
    max_rounds = cfg.maxToolRounds or 6
    history = _history(chat.id, cfg.historyMessages or 60)
    user_msg = c3.MaizyChat.Message(id=_new_id(), chat=c3.MaizyChat(id=chat.id), sequence=seq, role='User',
                                    content=text)
    user_msg.create()
    if not chat.title:
        c3.MaizyChat(id=chat.id, title=text[:60]).merge()

    messages = [{'role': 'system', 'content': system}] + history + [{'role': 'user', 'content': text}]
    pending = []  # internal messages to persist, in order
    final_text = ''
    for round_no in range(max_rounds + 1):
        options = {'returnJson': True, 'max_tokens': cfg.maxTokens or 1500}
        if round_no < max_rounds:
            options['tools'] = tool_specs
        resp = client.completion(messages=messages, options=options)
        msg = ((resp.get('choices') or [{}])[0].get('message')) or {}
        calls = msg.get('tool_calls') or []
        if not calls:
            final_text = (msg.get('content') or '').strip()
            break
        assistant = {'role': 'assistant', 'content': msg.get('content') or '',
                     'tool_calls': [{'id': c['id'], 'type': 'function',
                                     'function': {'name': c['function']['name'],
                                                  'arguments': c['function'].get('arguments') or '{}'}}
                                    for c in calls]}
        messages.append(assistant)
        pending.append(('Assistant', assistant))
        for c in assistant['tool_calls']:
            result = run_tool(c['function']['name'], c['function']['arguments'])
            tool_msg = {'role': 'tool', 'tool_call_id': c['id'],
                        'content': json.dumps(result, default=str)[:12000]}
            messages.append(tool_msg)
            pending.append(('Tool', tool_msg))
    if not final_text:
        final_text = "Sorry, I got a little turned around there. Could you say that another way?"

    rows = []
    for role, payload in pending:
        seq += 1
        rows.append(c3.MaizyChat.Message(id=_new_id(), chat=c3.MaizyChat(id=chat.id), sequence=seq, role=role,
                                         internal=True,
                                         content=payload.get('content') or '', llmMessage=json.dumps(payload)))
    if rows:
        c3.MaizyChat.Message.createBatch(rows)
    return user_msg, final_text, seq, sum(1 for r, _ in pending if r == 'Tool')


def sendMessage(this, text):
    text = (text or '').strip()
    if not text:
        raise ValueError('Message is empty.')
    chat = this.getMissing(include='title, pendingActions, student.id, student.name, student.classYear, '
                                   'student.major, student.schools, student.interests, club.id')
    cfg = c3.MaizyChat.Config.inst()
    seq = _next_sequence(chat.id)
    if chat.club is not None and chat.club.id:
        return _send_recruiter(chat, text, cfg, seq)
    if chat.student is None or not chat.student.id:
        raise ValueError('This chat has no student or club.')

    student = chat.student
    s = _Session(student.id)
    user_msg, final_text, seq, n_calls = _converse(
        chat, text, _system_prompt(student), TOOL_SPECS, lambda name, args: _run_tool(s, name, args), seq, cfg)
    reply = c3.MaizyChat.Message(
        id=_new_id(), chat=c3.MaizyChat(id=chat.id), sequence=seq + 1, role='Assistant', content=final_text,
        clubIds=_mentioned_clubs(final_text, s.clubs_seen), changes=s.changes)
    reply.create()
    _log.info('Maizy replied in chat {} after {} tool calls', chat.id, n_calls)
    return c3.MaizyChat.Reply(messages=[user_msg, reply], trackerChanged=s.tracker_changed,
                              profileChanged=s.profile_changed)


def _send_recruiter(chat, text, cfg, seq):
    club = c3.Club.make({'id': chat.club.id}).get(
        'id, name, interviewRounds, recruitingStatus, applicationOpens, applicationDeadline')
    try:
        pending = json.loads(chat.pendingActions) if chat.pendingActions else {}
    except ValueError:
        pending = {}
    # Proposals are only good for the recruiter's next message: anything older was replaced or moved past, and
    # confirming it later could repeat work (e.g. an event already created another way).
    prev = c3.MaizyChat.Message.fetch(
        filter=c3.Filter.eq('chat.id', chat.id).and_().eq('role', c3.MaizyChat.Message.Role.USER),
        order='descending(sequence)', limit=1, include='sequence').objs or []
    prev_turn = prev[0].sequence if len(prev) > 0 else None
    fresh = {k: v for k, v in pending.items() if v.get('turn') == prev_turn}
    s = _RecruiterSession(club.id, club.name, seq, fresh)
    s.pending_dirty = len(fresh) != len(pending)
    user_msg, final_text, last_seq, n_calls = _converse(
        chat, text, _recruiter_prompt(club), RECRUITER_TOOL_SPECS,
        lambda name, args: _run_recruiter_tool(s, name, args), seq, cfg)
    if s.pending_dirty:
        c3.MaizyChat(id=chat.id, pendingActions=json.dumps(s.pending)).merge()
    reply = c3.MaizyChat.Message(
        id=_new_id(), chat=c3.MaizyChat(id=chat.id), sequence=last_seq + 1, role='Assistant', content=final_text,
        studentIds=_mentioned_students(final_text, s.students_seen), changes=s.changes)
    reply.create()
    _log.info('Maizy replied in recruiter chat {} ({}) after {} tool calls', chat.id, club.id, n_calls)
    return c3.MaizyChat.Reply(messages=[user_msg, reply], clubChanged=s.club_changed, eventsChanged=s.events_changed,
                              candidatesChanged=s.candidates_changed)
