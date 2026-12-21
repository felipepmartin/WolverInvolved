"""
Club Python implementations: AI embeddings for meaning-based recommendations, and AI reviews of club tags.
"""

import hashlib
import json
import math
import re
from datetime import datetime, timezone

_log = c3.log()

# Sentences shorter than this many words carry too little meaning to embed on their own.
MIN_SENTENCE_WORDS = 5
# Decimal places kept when storing vectors; enough for cosine similarity and keeps rows small.
VECTOR_PRECISION = 5


def _client_key():
    key = c3.Club.Recommendation.Config.inst().embeddingClientKey
    return key or 'embedding-client-1'


def _embedder(key):
    return c3.GenaiCore.Embedder.Llm(client=c3.GenaiCore.Llm.Embedding.Client.forConfigKey(key))


def _club_profile_text(club):
    """Text for the club's whole-profile embedding (chunk 0)."""
    parts = [club.name or '']
    for label, tags in (('Club type', club.clubTypes), ('Themes', club.themes), ('Genres', club.genres),
                        ('University of Michigan school affiliation', club.schoolAffiliations)):
        if tags:
            parts.append('{}: {}.'.format(label, ', '.join(tags)))
    parts.append(club.synopsis or '')
    return '\n'.join(p for p in parts if p)


def _sentences(text):
    out = []
    for s in re.split(r'(?<=[.!?])\s+', (text or '').strip()):
        s = s.strip()
        if len(s.split()) >= MIN_SENTENCE_WORDS:
            out.append(s)
    return out


def _source_hash(key, club):
    parts = [key, club.name, club.synopsis, list(club.clubTypes or []), list(club.themes or []),
             list(club.genres or [])]
    # Only clubs with affiliations hash them, so clubs without one keep their existing embeddings.
    if club.schoolAffiliations:
        parts.append(list(club.schoolAffiliations))
    return hashlib.sha256(json.dumps(parts).encode('utf-8')).hexdigest()


def refreshEmbeddings(cls, force=False):
    key = _client_key()

    existing = {}
    for e in c3.Club.TextEmbedding.fetchObjStream(
            filter=c3.Filter.eq('chunkIndex', 0), include='club.id, sourceHash'):
        existing[e.club.id] = e.sourceHash

    stale = []
    for club in c3.Club.fetchObjStream(include='id, name, synopsis, clubTypes, genres, themes, schoolAffiliations'):
        h = _source_hash(key, club)
        if force or existing.get(club.id) != h:
            stale.append((club, h))
    if not stale:
        return 0

    embedder = _embedder(key)
    for club, h in stale:
        texts = [_club_profile_text(club)] + _sentences(club.synopsis)
        vectors = embedder.encodeBatch(texts=texts)
        rows = [
            c3.Club.TextEmbedding(
                id='emb_{}_{}'.format(club.id, i),
                club=c3.Club(id=club.id),
                chunkIndex=i,
                content=text,
                embedding=json.dumps([round(float(x), VECTOR_PRECISION) for x in vec]),
                sourceHash=h,
            )
            for i, (text, vec) in enumerate(zip(texts, vectors))
        ]
        c3.Club.TextEmbedding.removeAll({'filter': c3.Filter.eq('club.id', club.id)}, True)
        c3.Club.TextEmbedding.createBatch(rows)
    _log.info('Embedded {} clubs with embedding client {}', len(stale), key)
    return len(stale)


def _unit(vec):
    norm = math.sqrt(sum(x * x for x in vec)) or 1.0
    return [x / norm for x in vec]


# Share of the whole-profile similarity vs. the best single sentence in a club's search similarity.
SEARCH_PROFILE_SHARE = 0.6
DEFAULT_SEARCH_LIMIT = 6


def semanticSearch(cls, query, limit=None):
    cls.refreshEmbeddings(False)
    q = _unit(_embedder(_client_key()).encode(text=query))

    by_club = {}
    for e in c3.Club.TextEmbedding.fetchObjStream(include='club.id, chunkIndex, content, embedding'):
        sim = sum(a * b for a, b in zip(q, _unit(json.loads(e.embedding))))
        entry = by_club.setdefault(e.club.id, {'profile': 0.0, 'best': -1.0, 'passage': None})
        if e.chunkIndex == 0:
            entry['profile'] = sim
        elif sim > entry['best']:
            entry['best'], entry['passage'] = sim, e.content

    ranked = []
    for cid, entry in by_club.items():
        best = entry['best'] if entry['best'] >= 0 else entry['profile']
        ranked.append((SEARCH_PROFILE_SHARE * entry['profile'] + (1 - SEARCH_PROFILE_SHARE) * best, cid, entry['passage']))
    ranked.sort(reverse=True)
    top = ranked[:limit or DEFAULT_SEARCH_LIMIT]
    if not top:
        return []

    clubs = {c.id: c for c in c3.Club.fetchObjStream(
        filter=c3.Filter.intersects('id', [cid for _, cid, _ in top]),
        include='id, name, synopsis, clubTypes, genres, themes, schoolAffiliations, recruitingStatus, '
                'applicationDeadline, memberCount')}
    return [c3.Club.SearchHit(club=clubs[cid], similarity=sim, closestPassage=passage)
            for sim, cid, passage in top if cid in clubs]


# ---------- Recruiter portal ----------

# Student statuses that mean the student applied, which lets the club open their resume.
_APPLIED_STATUSES = ('Applied', 'Interviewing', 'Offer', 'Accepted', 'Rejected')
# Profile fields a recruiter sees. Resume file locations stay server-side.
_STUDENT_FIELDS = ('id, name, uniqname, email, major, minor, schools, classYear, graduationTerm, interests, bio, linkedinUrl, '
                   'resumeFileName, resumeUrl, resumeUploadedAt, hiddenFromRecruiters, resumeVisibleToRecruiters')


def candidatePool(this, scope=None):
    club_id = this.id
    include_all = (scope or 'interested').lower() == 'all'

    # How students showed interest: saving the club, and RSVPs to its events.
    saved = {}
    for a in c3.StudentProfile.ClubApplication.fetchObjStream(
            filter=c3.Filter.eq('club.id', club_id), include='status, student.id'):
        saved[a.student.id] = a.status

    event_names = {}
    for e in c3.Club.RecruitmentEvent.fetchObjStream(filter=c3.Filter.eq('club.id', club_id), include='id, name'):
        event_names[e.id] = e.name
    rsvps = {}
    if event_names:
        for a in c3.StudentProfile.EventAttendance.fetchObjStream(
                filter=c3.Filter.intersects('recruitmentEvent.id', list(event_names.keys())),
                include='status, student.id, recruitmentEvent.id'):
            rsvps.setdefault(a.student.id, []).append((event_names.get(a.recruitmentEvent.id, 'Event'), a.status))

    pipeline = {}
    for c in c3.Club.Candidate.fetchObjStream(
            filter=c3.Filter.eq('club.id', club_id),
            include='id, stage, interviewRound, recruiterNotes, pushedStatus, pushedAt, club.id, student.id'):
        pipeline[c.student.id] = c

    interested = set(saved) | set(rsvps)
    students = []
    if include_all:
        known = interested | set(pipeline)
        for st in c3.StudentProfile.fetchObjStream(include=_STUDENT_FIELDS):
            if not st.hiddenFromRecruiters or st.id in known:
                students.append(st)
    elif interested:
        students = list(c3.StudentProfile.fetchObjStream(
            filter=c3.Filter.intersects('id', list(interested)), include=_STUDENT_FIELDS))
    if not students:
        return []

    matches = {m.studentId: m for m in c3.StudentProfile.clubMatchScores(this, students)}

    views = []
    for st in students:
        m = matches.get(st.id)
        visits = rsvps.get(st.id, [])
        status = saved.get(st.id)
        has_resume = bool(st.resumeUrl)
        views.append(c3.Club.CandidateView(
            student=c3.StudentProfile(
                id=st.id, name=st.name, uniqname=st.uniqname, email=st.email, major=st.major, minor=st.minor,
                schools=st.schools,
                classYear=st.classYear, graduationTerm=st.graduationTerm, interests=st.interests, bio=st.bio,
                linkedinUrl=st.linkedinUrl, resumeFileName=st.resumeFileName, resumeUploadedAt=st.resumeUploadedAt),
            matchPercent=m.matchPercent if m else 0,
            tagScore=m.tagScore if m else 0.0,
            meaningScore=m.meaningScore if m else 0.0,
            matchedInterests=m.matchedInterests if m else [],
            closestPassage=m.closestPassage if m else None,
            saved=st.id in saved,
            studentStatus=status,
            rsvpCount=len(visits),
            attendedCount=sum(1 for _, s in visits if s == c3.StudentProfile.EventAttendance.Status.ATTENDED),
            rsvpEvents=['{} · {}'.format(name, s) for name, s in visits],
            candidate=pipeline.get(st.id),
            hasResume=has_resume,
            resumeVisible=has_resume and bool(st.resumeVisibleToRecruiters or status in _APPLIED_STATUSES),
            openToAllClubs=not st.hiddenFromRecruiters,
        ))
    views.sort(key=lambda v: (-v.matchPercent, v.student.name or ''))
    return views


def _completion_text(response):
    """The assistant message text from a completion response (a dict when called with returnJson)."""
    choices = response.get('choices') or []
    if not choices:
        return ''
    return (choices[0].get('message') or {}).get('content') or ''


def _json_object(text):
    """The first JSON object in `text`, tolerating Markdown code fences around it."""
    start, end = text.find('{'), text.rfind('}')
    if start < 0 or end <= start:
        raise ValueError('The AI reply did not contain JSON: {}'.format(text[:200]))
    return json.loads(text[start:end + 1])


def _reviewed_tags(club):
    """The saved tags the AI review covers. School affiliations are left out: descriptions rarely name them."""
    return list(dict.fromkeys(t for t in list(club.clubTypes or []) + list(club.themes or []) + list(club.genres or [])
                              if t))


def _ai_unrelated_tags(cfg, club_name, description, tags):
    """Asks the LLM which of `tags` don't describe the club. Raises when the AI call or its reply fails."""
    prompt = (
        'You review the tags a University of Michigan student club chose for its recruiting profile. The platform '
        'uses the tags to match students to the club, so a tag that does not describe the club sends it the wrong '
        'students.\n'
        'Reply with only a JSON object of the form {"unrelated": ["tag", ...]} listing the tags that do not describe '
        'what this club does, what it focuses on, or who it is for. Be lenient: keep broad tags that plausibly fit. '
        'Use the exact tag spelling from the list.\n\n'
        'Club: ' + (club_name or '') + '\n'
        'Description: ' + description + '\n'
        'Tags: ' + json.dumps(tags))
    client = c3.GenaiCore.Llm.Completion.Client.forConfigKey(cfg.completionClientKey or 'default-completions')
    reply = client.completion(messages=[{'role': 'user', 'content': prompt}], options={'returnJson': True})
    flagged = _json_object(_completion_text(reply)).get('unrelated') or []

    by_lower = {t.lower(): t for t in tags}
    unrelated = []
    for f in flagged:
        t = by_lower.get(str(f).lower())
        if t and t not in unrelated:
            unrelated.append(t)
    return unrelated


def _should_warn(cfg, unrelated_count, tag_count):
    min_count = cfg.minUnrelatedTagsToWarn or 3
    share = cfg.unrelatedShareToWarn if cfg.unrelatedShareToWarn is not None else 0.4
    return unrelated_count >= min_count or (unrelated_count >= 2 and unrelated_count / tag_count >= share)


def tagFitCheck(this, synopsis=None, tags=None):
    tags = list(dict.fromkeys(t for t in (tags or []) if t))
    if not tags:
        return c3.Club.TagFitCheck(tagCount=0, unrelatedTags=[], warn=False, checked=True, message='No tags selected.')
    club = this.getMissing(include='name, synopsis')
    description = synopsis if synopsis is not None else (club.synopsis or '')
    if not description.strip():
        return c3.Club.TagFitCheck(tagCount=len(tags), unrelatedTags=[], warn=False, checked=False,
                                   message='Add a description so AI can check whether your tags fit.')

    cfg = c3.Club.RecruiterAiConfig.inst()  # LLM client and warning thresholds
    try:
        unrelated = _ai_unrelated_tags(cfg, club.name, description, tags)
    except Exception as e:  # The check is advisory: report that it did not run instead of blocking the save.
        _log.error('Tag fit check failed for club {}: {}', this.id, str(e))
        return c3.Club.TagFitCheck(tagCount=len(tags), unrelatedTags=[], warn=False, checked=False,
                                   message='AI could not review your tags right now.')

    warn = _should_warn(cfg, len(unrelated), len(tags))
    if warn:
        message = ('{} of your {} tags don\'t seem related to your description. Inaccurate tags can match you with '
                   'students who aren\'t a good fit and hide you from the ones who are. Students will also see a note '
                   'that these tags may not be accurate.').format(len(unrelated), len(tags))
    elif unrelated:
        message = 'These tags may not fit your description: {}.'.format(', '.join(unrelated))
    else:
        message = 'Your tags fit your description.'
    return c3.Club.TagFitCheck(tagCount=len(tags), unrelatedTags=unrelated, warn=warn, checked=True, message=message)


def _tag_review_hash(cfg, club, tags):
    parts = [cfg.completionClientKey or 'default-completions', club.name, club.synopsis or '', tags]
    return hashlib.sha256(json.dumps(parts).encode('utf-8')).hexdigest()


def refreshTagReviews(cls, force=False, clubIds=None):
    cfg = c3.Club.RecruiterAiConfig.inst()
    spec = {'include': 'id, name, synopsis, clubTypes, themes, genres, tagReviewHash'}
    if clubIds:
        spec['filter'] = c3.Filter.intersects('id', list(clubIds))

    reviewed = 0
    for club in cls.fetchObjStream(spec):
        tags = _reviewed_tags(club)
        h = _tag_review_hash(cfg, club, tags)
        if not force and club.tagReviewHash == h:
            continue
        description = (club.synopsis or '').strip()
        if not tags or not description:
            unrelated = []  # Nothing to compare: no warning.
        else:
            try:
                unrelated = _ai_unrelated_tags(cfg, club.name, description, tags)
            except Exception as e:  # Keep the old review; the hash stays stale so the next call retries.
                _log.error('Tag review failed for club {}: {}', club.id, str(e))
                continue
        warn = bool(tags) and _should_warn(cfg, len(unrelated), len(tags))
        c3.Club(id=club.id, tagReviewUnrelated=unrelated, tagReviewWarn=warn, tagReviewHash=h,
                tagReviewedAt=datetime.now(timezone.utc)).merge()
        reviewed += 1
    if reviewed:
        _log.info('Reviewed the tags of {} clubs', reviewed)
    return reviewed


# ---------- Recruiter calendar and outreach (events, RSVPs, messages, notifications, email) ----------

TIME_ZONE = 'America/Detroit'
_PLACEHOLDER = re.compile(r'\{([A-Za-z]+)\}')
# Students per AI call when writing personal {matchReasons} sentences.
_PERSONALIZE_BATCH = 15
_EVENT_FIELDS = ('id, name, eventKind, startTime, endTime, location, description, rsvpLink, capacity, cancelled, '
                 'club.id')
_RECIPIENT_FIELDS = 'id, name, email, major, minor, interests, bio, hiddenFromRecruiters, clubEmailPreference'


def _local(dt):
    """`dt` (a datetime or ISO string) in Ann Arbor time, or None."""
    if dt is None:
        return None
    if isinstance(dt, str):
        dt = datetime.fromisoformat(dt.replace('Z', '+00:00'))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    try:
        from zoneinfo import ZoneInfo
        return dt.astimezone(ZoneInfo(TIME_ZONE))
    except Exception:  # zoneinfo unavailable: EST is right for the recruiting season
        from datetime import timedelta
        return dt.astimezone(timezone(timedelta(hours=-5)))


def _clock(dt):
    return dt.strftime('%I:%M %p').lstrip('0')


def _event_time(start, end):
    """"Mon, Jan 11 at 7:00 PM – 8:30 PM"."""
    s = _local(start)
    if s is None:
        return ''
    text = '{}, {} {} at {}'.format(s.strftime('%a'), s.strftime('%b'), s.day, _clock(s))
    e = _local(end)
    return text + (' – ' + _clock(e) if e else '')


def _long_date(dt):
    d = _local(dt)
    return '{} {}, {}'.format(d.strftime('%B'), d.day, d.year) if d else ''


def _ts(dt):
    d = _local(dt)
    return d.timestamp() if d else None


def _fill(text, values):
    """Replaces `{placeholder}`s with `values`; unknown placeholders are left as written."""
    return _PLACEHOLDER.sub(lambda m: str(values[m.group(1)]) if m.group(1) in values and values[m.group(1)] is not None
                            else m.group(0), text or '')


def _uses(spec, name):
    token = '{' + name + '}'
    return token in (spec.subject or '') or token in (spec.body or '')


def _interest(club_id):
    """({studentId: tracker status} for students who saved the club, {eventId: {studentId}} RSVPs)."""
    saved = {}
    for a in c3.StudentProfile.ClubApplication.fetchObjStream(
            filter=c3.Filter.eq('club.id', club_id), include='status, student.id'):
        saved[a.student.id] = a.status
    event_ids = [e.id for e in c3.Club.RecruitmentEvent.fetchObjStream(
        filter=c3.Filter.eq('club.id', club_id), include='id')]
    rsvps = {}
    if event_ids:
        for a in c3.StudentProfile.EventAttendance.fetchObjStream(
                filter=c3.Filter.intersects('recruitmentEvent.id', event_ids), include='student.id, recruitmentEvent.id'):
            rsvps.setdefault(a.recruitmentEvent.id, set()).add(a.student.id)
    return saved, rsvps


def _pipeline(club_id):
    return {c.student.id: c for c in c3.Club.Candidate.fetchObjStream(
        filter=c3.Filter.eq('club.id', club_id), include='id, stage, interviewRound, student.id')}


def _event_for(club_id, event_ref):
    if not event_ref or not event_ref.id:
        return None
    rows = c3.Club.RecruitmentEvent.fetch(
        filter=c3.Filter.eq('id', event_ref.id), include=_EVENT_FIELDS, limit=1).objs or []
    ev = rows[0] if len(rows) > 0 else None
    if ev is None or not ev.club or ev.club.id != club_id:
        raise ValueError('That event does not belong to this club.')
    return ev


def _audience(club, spec, saved, rsvps, pipeline):
    """(ordered student ids, readable audience label) for the spec's audience."""
    A = c3.Club.OutreachMessage.Audience
    rsvp_any = set().union(*rsvps.values()) if rsvps else set()
    audience = spec.audience
    if audience == A.EVENT_RSVPS:
        if not spec.event or not spec.event.id:
            raise ValueError('Pick the event whose RSVPs should get this message.')
        ev = _event_for(club.id, spec.event)
        return sorted(rsvps.get(ev.id, set())), 'RSVPs for {}'.format(ev.name)
    if audience == A.SAVED:
        return sorted(saved), 'Students who saved {}'.format(club.name)
    if audience == A.INTERESTED:
        return sorted(set(saved) | rsvp_any), 'Interested students'
    if audience == A.STAGE:
        if not spec.stage:
            raise ValueError('Pick the pipeline stage to message.')
        ids = [sid for sid, c in pipeline.items() if c.stage == spec.stage
               and (spec.stage != c3.Club.Candidate.Stage.INTERVIEWING or not spec.interviewRound
                    or (c.interviewRound or 1) == spec.interviewRound)]
        label = spec.stage
        if spec.stage == c3.Club.Candidate.Stage.INTERVIEWING and spec.interviewRound:
            label = _round_name(club, spec.interviewRound)
        return sorted(ids), 'Pipeline: {}'.format(label)
    if audience == A.SELECTED:
        return list(dict.fromkeys(spec.studentIds or [])), 'Selected students'
    raise ValueError('Unknown audience: {}'.format(audience))


def _round_name(club, round_no):
    rounds = [r for r in (club.interviewRounds or []) if r and r.strip()]
    if round_no and 1 <= round_no <= len(rounds):
        return rounds[round_no - 1]
    return 'Round {}'.format(round_no) if round_no else 'next round'


def _sender(club, spec):
    """(senderName, senderEmail, contact or None)."""
    if spec.senderContact and spec.senderContact.id:
        found = c3.Club.Contact.fetch(filter=c3.Filter.eq('id', spec.senderContact.id),
                                      include='id, name, email, contactKind, club.id', limit=1).objs or []
        c = found[0] if len(found) > 0 else None
        if c is None or not c.club or c.club.id != club.id:
            raise ValueError('That contact belongs to another club.')
        name = c.name if c.contactKind == c3.Club.Contact.Kind.PERSON else 'The {} team'.format(club.name)
        return name, c.email, c
    general = [c for c in c3.Club.Contact.fetchObjStream(
        filter=c3.Filter.eq('club.id', club.id), include='email, contactKind')
        if c.contactKind == c3.Club.Contact.Kind.GENERAL]
    return 'The {} team'.format(club.name), general[0].email if general else '', None


def _email_status(kind, student, interested, wants_email):
    """The {@link StudentProfile.Notification.EmailStatus} before delivery: who may be emailed and why not."""
    S = c3.StudentProfile.Notification.EmailStatus
    if not wants_email:
        return S.NOT_REQUESTED
    if not interested:
        return S.NO_INTEREST
    pref = student.clubEmailPreference or c3.StudentProfile.ClubEmailPreference.ALL
    if pref == c3.StudentProfile.ClubEmailPreference.NONE or (
            pref == c3.StudentProfile.ClubEmailPreference.UPDATES_ONLY
            and kind == c3.Club.OutreachMessage.Kind.PROFILE_MATCH):
        return S.STUDENT_SETTINGS
    if not student.email:
        return S.NO_ADDRESS
    return None  # allowed


def _fallback_reason(match, student):
    if match and match.matchedInterests:
        tags = list(match.matchedInterests)
        joined = tags[0] if len(tags) == 1 else ', '.join(tags[:-1]) + ' and ' + tags[-1]
        return 'Your interest in {} lines up with what we do.'.format(joined)
    if student.major:
        return 'Your background in {} caught our attention.'.format(student.major)
    return 'Your profile caught our attention.'


def _ai_reasons(club, students, matches):
    """{studentId: one or two sentences on why the student fits}, written by AI from profile data only."""
    cfg = c3.Club.RecruiterAiConfig.inst()
    client = c3.GenaiCore.Llm.Completion.Client.forConfigKey(cfg.completionClientKey or 'default-completions')
    tags = list(club.clubTypes or []) + list(club.themes or []) + list(club.genres or [])
    out = {}
    for i in range(0, len(students), _PERSONALIZE_BATCH):
        batch = students[i:i + _PERSONALIZE_BATCH]
        people = [{'id': s.id, 'major': s.major, 'minor': s.minor, 'interests': list(s.interests or []),
                   'bio': s.bio, 'shared_tags': list(matches[s.id].matchedInterests or []) if s.id in matches else []}
                  for s in batch]
        prompt = (
            'You help a University of Michigan student club write recruiting outreach. For each student, write one or '
            'two sentences, addressed to the student as "you", saying specifically why they would be a good fit for '
            'the club. Use only the facts given about the student and the club; never invent experiences. Do not '
            'greet the student or sign off, and do not use their name.\n'
            'Reply with only JSON of the form {"lines": {"<student id>": "sentence(s)"}}.\n\n'
            'Club: ' + (club.name or '') + '\nTags: ' + ', '.join(tags) + '\nDescription: ' + (club.synopsis or '') +
            '\n\nStudents: ' + json.dumps(people))
        reply = client.completion(messages=[{'role': 'user', 'content': prompt}], options={'returnJson': True})
        lines = _json_object(_completion_text(reply)).get('lines') or {}
        for s in batch:
            if lines.get(s.id):
                out[s.id] = str(lines[s.id]).strip()
    return out


def _compose(this, spec):
    """Resolves recipients and fills in the message for each. Returns a dict the preview and send share."""
    club = this.getMissing(include='id, name, synopsis, clubTypes, genres, themes, interviewRounds, applicationDeadline, '
                                   'applicationLink')
    saved, rsvps = _interest(club.id)
    pipeline = _pipeline(club.id)
    ids, label = _audience(club, spec, saved, rsvps, pipeline)
    rsvp_any = set().union(*rsvps.values()) if rsvps else set()
    interested = set(saved) | rsvp_any

    students = []
    if ids:
        by_id = {s.id: s for s in c3.StudentProfile.fetchObjStream(
            filter=c3.Filter.intersects('id', ids), include=_RECIPIENT_FIELDS)}
        # Hidden students are only reachable by clubs they interacted with.
        students = [by_id[i] for i in ids if i in by_id and
                    (not by_id[i].hiddenFromRecruiters or i in interested or i in pipeline)]

    event = _event_for(club.id, spec.event) if spec.event and spec.event.id else None
    sender_name, sender_email, contact = _sender(club, spec)
    round_name = None
    if spec.interviewRound:
        round_name = _round_name(club, spec.interviewRound)
    elif _uses(spec, 'roundName'):
        round_name = 'next round'

    lines = dict(spec.personalLines or {})
    if _uses(spec, 'matchReasons') and students:
        missing = [s for s in students if s.id not in lines]
        if missing:
            matches = {m.studentId: m for m in c3.StudentProfile.clubMatchScores(this, missing)}
            ai = {}
            if spec.aiPersonalize:
                try:
                    ai = _ai_reasons(club, missing, matches)
                except Exception as e:  # fall back to the computed reasons rather than blocking the message
                    _log.error('AI personalization failed for club {}: {}', club.id, str(e))
            for s in missing:
                lines[s.id] = ai.get(s.id) or _fallback_reason(matches.get(s.id), s)

    base = {
        'clubName': club.name,
        'eventName': event.name if event else None,
        'eventTime': _event_time(event.startTime, event.endTime) if event else None,
        'eventLocation': (event.location or 'TBA') if event else None,
        'eventDescription': (event.description or '') if event else None,
        'applicationDeadline': _long_date(club.applicationDeadline) or 'soon',
        'applicationLink': club.applicationLink or '',
        'roundName': round_name,
        'senderName': sender_name,
        'senderEmail': sender_email or '',
    }
    recipients = []
    for s in students:
        values = dict(base, studentFirstName=(s.name or 'there').split()[0], studentName=s.name,
                      matchReasons=lines.get(s.id))
        status = _email_status(spec.messageKind, s, s.id in interested, bool(spec.sendEmail))
        recipients.append({'student': s, 'subject': _fill(spec.subject, values).strip(),
                           'body': _fill(spec.body, values).strip(), 'blocked': status})
    return {'club': club, 'event': event, 'label': label, 'contact': contact, 'recipients': recipients,
            'lines': {s.id: lines[s.id] for s in students if s.id in lines}, 'pipeline': pipeline}


def _email_settings():
    cfg = c3.Club.EmailConfig.inst()
    me = c3.User.myUser()
    my_email = getattr(me, 'email', None) or me.id
    delivery = cfg.delivery or c3.Club.EmailConfig.Delivery.TEST_INBOX
    return delivery, (cfg.testInbox or my_email), (cfg.fromAddress or my_email)


def previewOutreach(this, spec):
    composed = _compose(this, spec)
    delivery, inbox, _ = _email_settings()
    S = c3.StudentProfile.Notification.EmailStatus
    pending = {c3.Club.EmailConfig.Delivery.SIMULATE: S.SIMULATED, c3.Club.EmailConfig.Delivery.TEST_INBOX: S.TEST_INBOX,
               c3.Club.EmailConfig.Delivery.LIVE: S.SENT}[delivery]
    rows = [c3.Club.OutreachPreview.Recipient(
        studentId=r['student'].id, studentName=r['student'].name, subject=r['subject'], body=r['body'],
        emailAllowed=r['blocked'] is None, emailStatus=r['blocked'] or pending) for r in composed['recipients']]
    return c3.Club.OutreachPreview(recipients=rows, emailCount=sum(1 for r in rows if r.emailAllowed),
                                   personalLines=composed['lines'], emailDelivery=delivery, testInbox=inbox)


def _mail(sender, to, subject, content):
    c3.Mail.send(c3.Mail(**{'from': sender, 'to': [to], 'subject': subject, 'content': content,
                            'contentType': 'text/plain'}))


def _deliver(composed, message_id, delivery, inbox, sender):
    """Emails allowed recipients per {@link Club.EmailConfig}. Returns ({studentId: EmailStatus}, error or None)."""
    S = c3.StudentProfile.Notification.EmailStatus
    D = c3.Club.EmailConfig.Delivery
    allowed = [r for r in composed['recipients'] if r['blocked'] is None]
    statuses = {r['student'].id: r['blocked'] for r in composed['recipients'] if r['blocked'] is not None}
    if not allowed:
        return statuses, None
    if delivery == D.SIMULATE:
        statuses.update({r['student'].id: S.SIMULATED for r in allowed})
        return statuses, None
    if delivery == D.TEST_INBOX:
        first = allowed[0]
        names = '\n'.join('- {} <{}>'.format(r['student'].name, r['student'].email) for r in allowed)
        content = ('[WolverInvolved test email] Email delivery is in test-inbox mode, so this single copy came to you '
                   'instead of {} student(s):\n{}\n\nThis is {}\'s version:\n\n{}').format(
            len(allowed), names, first['student'].name, first['body'])
        try:
            _mail(sender, inbox, '[Test] ' + first['subject'], content)
            statuses.update({r['student'].id: S.TEST_INBOX for r in allowed})
            return statuses, None
        except Exception as e:
            _log.error('Test email for message {} failed: {}', message_id, str(e))
            statuses.update({r['student'].id: S.FAILED for r in allowed})
            return statuses, str(e)[:500]
    errors = []
    for r in allowed:
        try:
            _mail(sender, r['student'].email, r['subject'], r['body'])
            statuses[r['student'].id] = S.SENT
        except Exception as e:
            _log.error('Email to student {} for message {} failed: {}', r['student'].id, message_id, str(e))
            statuses[r['student'].id] = S.FAILED
            errors.append(str(e))
    return statuses, ('; '.join(dict.fromkeys(errors))[:500] if errors else None)


def _send(this, spec):
    """Sends the message; returns the Club.OutreachMessage, or None when the audience is empty."""
    import uuid
    composed = _compose(this, spec)
    if not composed['recipients']:
        return None
    club = composed['club']
    delivery, inbox, sender = _email_settings()
    message_id = 'msg_{}'.format(uuid.uuid4().hex)
    now = datetime.now(timezone.utc)
    statuses, error = (_deliver(composed, message_id, delivery, inbox, sender) if spec.sendEmail
                       else ({r['student'].id: c3.StudentProfile.Notification.EmailStatus.NOT_REQUESTED
                              for r in composed['recipients']}, None))
    emailed = (c3.StudentProfile.Notification.EmailStatus.SENT, c3.StudentProfile.Notification.EmailStatus.TEST_INBOX,
               c3.StudentProfile.Notification.EmailStatus.SIMULATED)
    message = c3.Club.OutreachMessage(
        id=message_id, club=c3.Club(id=club.id), messageKind=spec.messageKind, subject=spec.subject, body=spec.body,
        audience=spec.audience, audienceLabel=composed['label'],
        event=c3.Club.RecruitmentEvent(id=composed['event'].id) if composed['event'] else None,
        template=c3.Club.OutreachTemplate(id=spec.template.id) if spec.template and spec.template.id else None,
        senderContact=c3.Club.Contact(id=composed['contact'].id) if composed['contact'] else None,
        sendEmail=bool(spec.sendEmail), sentAt=now, recipientCount=len(composed['recipients']),
        emailedCount=sum(1 for s in statuses.values() if s in emailed), emailDelivery=delivery, emailError=error)
    message.create()
    c3.StudentProfile.Notification.createBatch([c3.StudentProfile.Notification(
        id='ntf_{}_{}'.format(message_id[4:16], r['student'].id), student=c3.StudentProfile(id=r['student'].id),
        club=c3.Club(id=club.id), outreachMessage=c3.Club.OutreachMessage(id=message_id),
        messageKind=spec.messageKind, title=r['subject'], body=r['body'],
        event=c3.Club.RecruitmentEvent(id=composed['event'].id) if composed['event'] else None,
        emailStatus=statuses.get(r['student'].id)) for r in composed['recipients']])

    if spec.messageKind == c3.Club.OutreachMessage.Kind.PROFILE_MATCH:
        pipeline = composed['pipeline']
        moved = [c3.Club.Candidate(id='cand_{}_{}'.format(club.id, r['student'].id), club=c3.Club(id=club.id),
                                   student=c3.StudentProfile(id=r['student'].id), stage=c3.Club.Candidate.Stage.CONTACTED)
                 for r in composed['recipients']
                 if r['student'].id not in pipeline or pipeline[r['student'].id].stage == c3.Club.Candidate.Stage.NEW]
        if moved:
            c3.Club.Candidate.mergeBatch(moved)
    _log.info('Club {} sent {} message {} to {} students ({} emailed, {})', club.id, spec.messageKind, message_id,
              message.recipientCount, message.emailedCount, delivery)
    return c3.Club.OutreachMessage.forId(message_id)


def sendOutreach(this, spec):
    if not (spec.subject or '').strip() or not (spec.body or '').strip():
        raise ValueError('Add a subject and a message before sending.')
    message = _send(this, spec)
    if message is None:
        raise ValueError('No students match this audience yet, so nothing was sent.')
    return message


_KIND_GUIDE = {
    'Event Announcement': 'an announcement inviting interested students to a club event',
    'Event Update': 'an update telling students who RSVP\'d that an event changed',
    'Event Cancellation': 'a notice that an event was cancelled',
    'Application Announcement': 'an announcement that the club\'s applications are open, with the deadline and link',
    'Application Round': 'a message inviting applicants to (or updating them on) an interview or application round',
    'Profile Match': 'personal outreach to a student whose profile matches the club, inviting them to apply or chat',
    'General': 'a general club announcement',
}


def draftOutreach(this, spec):
    club = this.getMissing(include='name, synopsis, clubTypes, genres, themes, recruitingStatus, applicationDeadline, '
                                   'applicationLink, meetingInfo, interviewRounds')
    event = _event_for(club.id, spec.event) if spec.event and spec.event.id else None
    facts = ['Club: ' + (club.name or ''), 'Description: ' + (club.synopsis or ''),
             'Tags: ' + ', '.join(list(club.clubTypes or []) + list(club.themes or []) + list(club.genres or [])),
             'Recruiting status: ' + (club.recruitingStatus or 'unknown'),
             'Application deadline: ' + (_long_date(club.applicationDeadline) or 'not set')]
    if club.meetingInfo:
        facts.append('Meetings: ' + club.meetingInfo)
    if event:
        facts.append('Event: {} ({}) — {}; location {}. {}'.format(
            event.name, event.eventKind or 'event', _event_time(event.startTime, event.endTime),
            event.location or 'TBA', event.description or ''))
    if spec.roundName:
        facts.append('Interview round: ' + spec.roundName)
    revising = bool((spec.currentBody or '').strip())
    prompt = (
        'You write recruiting messages for a University of Michigan student club. They are sent to many students '
        'through the WolverInvolved app and by email.\n'
        'Write ' + _KIND_GUIDE.get(spec.messageKind, 'a club message') + '. Tone: ' + (spec.tone or 'Friendly') + '.\n'
        'Use these placeholders exactly where they fit, instead of real values: {studentFirstName}, {clubName}, '
        '{eventName}, {eventTime}, {eventLocation}, {eventDescription}, {applicationDeadline}, {applicationLink}, '
        '{roundName}, {matchReasons} (a personal sentence about why this student fits; profile-match messages should '
        'include it), {senderName}, {senderEmail}. Only use event placeholders when an event is given, and only '
        'state facts from the club details below. Plain text, no Markdown. Never use emojis unless the recruiter\'s '
        'instructions explicitly ask for them. '
        'End with a sign-off using {senderName}.\n'
        'Reply with only JSON of the form {"subject": "...", "body": "..."}.\n\n'
        'Club details:\n' + '\n'.join(facts))
    if revising:
        prompt += ('\n\nRevise this current draft rather than starting over:\nSubject: ' + (spec.currentSubject or '') +
                   '\nBody:\n' + spec.currentBody)
    if (spec.prompt or '').strip():
        prompt += '\n\nThe recruiter\'s instructions (follow them; they take priority over the defaults above):\n' + \
            spec.prompt.strip()
    cfg = c3.Club.RecruiterAiConfig.inst()
    client = c3.GenaiCore.Llm.Completion.Client.forConfigKey(cfg.completionClientKey or 'default-completions')
    reply = client.completion(messages=[{'role': 'user', 'content': prompt}], options={'returnJson': True})
    draft = _json_object(_completion_text(reply))
    subject, body = str(draft.get('subject') or '').strip(), str(draft.get('body') or '').strip()
    if not body:
        raise ValueError('AI did not return a message. Try again or rephrase your prompt.')
    return c3.Club.OutreachDraft(subject=subject, body=body)


def eventRsvps(this, event):
    ev = _event_for(this.id, event)
    rows = list(c3.StudentProfile.EventAttendance.fetchObjStream(
        filter=c3.Filter.eq('recruitmentEvent.id', ev.id), include='status, confirmedByClub, student.id'))
    if not rows:
        return []
    students = {s.id: s for s in c3.StudentProfile.fetchObjStream(
        filter=c3.Filter.intersects('id', [r.student.id for r in rows]),
        include='id, name, uniqname, email, major, minor, classYear, graduationTerm, interests, bio')}
    matches = {m.studentId: m for m in c3.StudentProfile.clubMatchScores(this, list(students.values()))}
    pipeline = {c.student.id: c for c in c3.Club.Candidate.fetchObjStream(
        filter=c3.Filter.eq('club.id', this.id),
        include='id, stage, interviewRound, pushedStatus, pushedAt, club.id, student.id')}
    out = [c3.Club.RecruitmentEvent.Rsvp(
        student=students[r.student.id], status=r.status, confirmedByClub=bool(r.confirmedByClub),
        matchPercent=matches[r.student.id].matchPercent if r.student.id in matches else 0,
        candidate=pipeline.get(r.student.id)) for r in rows if r.student.id in students]
    out.sort(key=lambda x: (-x.matchPercent, x.student.name or ''))
    return out


_EVENT_UPDATE_BODY = ('Hi {studentFirstName},\n\n{clubName} updated {eventName}, which you RSVP\'d to. {changes}\n\n'
                      'When: {eventTime}\nWhere: {eventLocation}\n\nSee you there!\n\n{senderName}\n{clubName}')


def saveEvent(this, event, notifyStudents=False, sendEmail=False):
    if not (event.name or '').strip():
        raise ValueError('Give the event a title.')
    if event.startTime is None:
        raise ValueError('Pick when the event starts.')
    if event.endTime is not None and _ts(event.endTime) < _ts(event.startTime):
        raise ValueError('The event has to end after it starts.')
    if event.capacity is not None and event.capacity < 1:
        raise ValueError('Capacity must be at least 1, or leave it empty for no limit.')
    fields = {'name': event.name.strip(), 'eventKind': event.eventKind, 'startTime': event.startTime,
              'endTime': event.endTime, 'location': event.location, 'description': event.description,
              'rsvpLink': event.rsvpLink, 'capacity': event.capacity}
    changes = []
    if event.id:
        stored = _event_for(this.id, event)
        if stored.cancelled:
            raise ValueError('This event was cancelled and can no longer be edited.')
        if _ts(stored.startTime) != _ts(event.startTime) or _ts(stored.endTime) != _ts(event.endTime):
            changes.append('time')
        if (stored.location or '') != (event.location or ''):
            changes.append('location')
        c3.Club.RecruitmentEvent(id=event.id, **fields).merge({'include': ', '.join(fields.keys())})
        event_id = event.id
    else:
        import uuid
        event_id = 'event_{}_{}'.format(this.id.replace('club_', ''), uuid.uuid4().hex[:8])
        c3.Club.RecruitmentEvent(id=event_id, club=c3.Club(id=this.id),
                                 **{k: v for k, v in fields.items() if v is not None}).create()

    message = None
    K = c3.Club.OutreachMessage.Kind
    A = c3.Club.OutreachMessage.Audience
    if notifyStudents and not event.id:
        templates = [t for t in this.outreachTemplates() if t.templateKind == K.EVENT_ANNOUNCEMENT]
        subject = templates[0].subject if templates else '{clubName}: {eventName} on {eventTime}'
        body = templates[0].body if templates else ('Hi {studentFirstName},\n\nYou\'re invited to {eventName}.\n\n'
                                                     'When: {eventTime}\nWhere: {eventLocation}\n\n{senderName}')
        message = _send(this, c3.Club.OutreachSpec(
            messageKind=K.EVENT_ANNOUNCEMENT, subject=subject, body=body, audience=A.INTERESTED,
            event=c3.Club.RecruitmentEvent(id=event_id), sendEmail=bool(sendEmail),
            template=c3.Club.OutreachTemplate(id=templates[0].id) if templates else None))
    elif notifyStudents and changes:
        summary = ' and '.join(changes)
        message = _send(this, c3.Club.OutreachSpec(
            messageKind=K.EVENT_UPDATE, subject='Updated: {eventName} — new ' + summary,
            body=_EVENT_UPDATE_BODY.replace('{changes}', 'The {} changed.'.format(summary)),
            audience=A.EVENT_RSVPS, event=c3.Club.RecruitmentEvent(id=event_id), sendEmail=bool(sendEmail)))
    saved = c3.Club.RecruitmentEvent.fetch(
        filter=c3.Filter.eq('id', event_id), include=_EVENT_FIELDS + ', rsvpCount', limit=1).objs[0]
    return c3.Club.EventSaveResult(event=saved, message=message,
                                   changeSummary='; '.join('{} changed'.format(c.capitalize()) for c in changes) or None)
