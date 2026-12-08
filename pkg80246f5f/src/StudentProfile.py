"""
StudentProfile Python implementations: meaning-based club recommendations and student-to-club match scores.
"""

import math
import json

# Share of the whole-profile similarity vs. the best single sentence in the club's meaning score.
PROFILE_SHARE = 0.6
RECRUITING_BOOST = 0.03
DEFAULT_LIMIT = 8


def _student_text(student, interests):
    parts = []
    if interests:
        parts.append('Interests: {}.'.format(', '.join(interests)))
    if student.schools:
        parts.append('University of Michigan school: {}.'.format(', '.join(student.schools)))
    if student.major:
        parts.append('Major: {}.'.format(student.major))
    if student.minor:
        parts.append('Minor: {}.'.format(student.minor))
    if student.bio:
        parts.append('About me: {}'.format(student.bio))
    return ' '.join(parts)


def _unit(vec):
    norm = math.sqrt(sum(x * x for x in vec)) or 1.0
    return [x / norm for x in vec]


def _dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def _settings():
    cfg = c3.Club.Recommendation.Config.inst()
    return {
        'tag_weight': cfg.tagWeight if cfg.tagWeight is not None else 0.5,
        'meaning_weight': cfg.meaningWeight if cfg.meaningWeight is not None else 0.5,
        'min_meaning': cfg.minMeaningScoreWithoutTags if cfg.minMeaningScoreWithoutTags is not None else 0.6,
        'key': cfg.embeddingClientKey or 'embedding-client-1',
    }


def _embedder(key):
    return c3.GenaiCore.Embedder.Llm(client=c3.GenaiCore.Llm.Embedding.Client.forConfigKey(key))


def _club_vectors():
    """Every club's stored embeddings as unit vectors: {clubId: [(chunkIndex, content, vector), ...]}."""
    # Make sure every club has up-to-date embeddings (a no-op when nothing changed).
    c3.Club.refreshEmbeddings(False)
    out = {}
    for e in c3.Club.TextEmbedding.fetchObjStream(include='club.id, chunkIndex, content, embedding'):
        out.setdefault(e.club.id, []).append((e.chunkIndex, e.content, _unit(json.loads(e.embedding))))
    return out


def _meaning_scores(student_vec, club_vectors):
    """
    The student's meaning score for every club, scaled so their closest club is 1 and furthest is 0, plus the club
    sentence closest to the student: ({clubId: score}, {clubId: passage}).
    """
    raw = {}
    passages = {}
    for cid, chunks in club_vectors.items():
        profile, best, passage = 0.0, -1.0, None
        for idx, content, vec in chunks:
            sim = _dot(student_vec, vec)
            if idx == 0:
                profile = sim
            elif sim > best:
                best, passage = sim, content
        if best < 0:
            best = profile
        raw[cid] = PROFILE_SHARE * profile + (1 - PROFILE_SHARE) * best
        passages[cid] = passage
    if not raw:
        return {}, {}
    lo, hi = min(raw.values()), max(raw.values())
    span = (hi - lo) or 1.0
    return {cid: (v - lo) / span for cid, v in raw.items()}, passages


def _club_tags(club):
    return list(club.clubTypes or []) + list(club.themes or []) + list(club.genres or [])


def _tag_match(interests, tags, club_schools=None, student_schools=None):
    """
    (tag score 0-1, the student's interests and schools that are club tags). A club's school affiliation counts only
    when it is one of the student's schools (or interests), and the student's schools only count when they match, so
    neither side's school lowers the score of a club or student it doesn't apply to.
    """
    wanted = {i.lower() for i in interests}
    matched = []
    for t in tags:
        if t.lower() in wanted and t not in matched:
            matched.append(t)
    mine = wanted | {s.lower() for s in (student_schools or [])}
    matched_schools = [s for s in (club_schools or []) if s.lower() in mine and s not in matched]
    matched += matched_schools
    # Matched schools that aren't also interests extend the student's side of the ratio.
    extra = sum(1 for s in matched_schools if s.lower() not in wanted)
    tag_count = len(tags) + len(matched_schools)
    return min(1.0, len(matched) / (min(len(interests) + extra, tag_count) or 1)), matched


def recommendedClubs(this, limit=None):
    me = this.getMissing(include='interests, schools, bio, major, minor')
    interests = list(me.interests or [])
    text = _student_text(me, interests)
    if not text:
        return []

    s = _settings()
    club_vectors = _club_vectors()
    if not club_vectors:
        return []
    student_vec = _unit(_embedder(s['key']).encode(text=text))
    meaning, passages = _meaning_scores(student_vec, club_vectors)

    scored = []
    for club in c3.Club.fetchObjStream(
            include='id, name, synopsis, clubTypes, genres, themes, schoolAffiliations, recruitingStatus, '
                    'applicationDeadline, memberCount'):
        if club.id not in meaning:
            continue
        tag_score, matched = _tag_match(interests, _club_tags(club), club.schoolAffiliations, me.schools)
        meaning_score = meaning[club.id]
        if tag_score == 0 and meaning_score < s['min_meaning']:
            continue
        blend = s['tag_weight'] * tag_score + s['meaning_weight'] * meaning_score
        recruiting = club.recruitingStatus and club.recruitingStatus != c3.Club.RecruitingStatus.CLOSED
        scored.append(c3.Club.Recommendation(
            club=club,
            score=blend + (RECRUITING_BOOST if recruiting else 0),
            matchPercent=int(round(100 * blend)),
            tagScore=tag_score,
            meaningScore=meaning_score,
            matchedInterests=matched,
            closestPassage=passages.get(club.id),
        ))

    scored.sort(key=lambda r: r.score, reverse=True)
    return scored[:limit or DEFAULT_LIMIT]


def clubMatchScores(cls, club, students):
    students = list(students or [])
    if not students:
        return []
    club = club.getMissing(include='clubTypes, genres, themes, schoolAffiliations')
    tags = _club_tags(club)
    schools = list(club.schoolAffiliations or [])
    s = _settings()
    club_vectors = _club_vectors()

    texts = []
    for st in students:
        interests = list(st.interests or [])
        texts.append(_student_text(st, interests))
    to_embed = [i for i, t in enumerate(texts) if t]
    vectors = {}
    if to_embed and club_vectors.get(club.id):
        embedded = _embedder(s['key']).encodeBatch(texts=[texts[i] for i in to_embed])
        for i, vec in zip(to_embed, embedded):
            vectors[i] = _unit(vec)

    out = []
    for i, st in enumerate(students):
        interests = list(st.interests or [])
        tag_score, matched = _tag_match(interests, tags, schools, st.schools)
        meaning_score, passage = 0.0, None
        if i in vectors:
            meaning, passages = _meaning_scores(vectors[i], club_vectors)
            meaning_score = meaning.get(club.id, 0.0)
            passage = passages.get(club.id)
        blend = s['tag_weight'] * tag_score + s['meaning_weight'] * meaning_score
        out.append(c3.StudentProfile.ClubMatch(
            studentId=st.id,
            matchPercent=int(round(100 * blend)),
            tagScore=tag_score,
            meaningScore=meaning_score,
            matchedInterests=matched,
            closestPassage=passage,
        ))
    return out
