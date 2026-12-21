# WolverInvolved: portable export

WolverInvolved is a University of Michigan club recruitment app with two sides:

- **Students** discover clubs, track applications, RSVP to events, manage their profile and privacy, get club
  notifications, and chat with Maizy, an AI guide.
- **Club recruiters** sign in as their club and use these pages:
  - Candidates, to see and track students.
  - Club Profile, to edit what students see.
  - Calendar, to post events and check students in.
  - Outreach, to write and send messages, with AI help.

The app is built on the C3 AI platform; the source of truth is the C3 package in `pkg80246f5f/`. This `export/` folder
describes the same app in standard, platform-neutral formats, so it can be reviewed, integrated with, or rebuilt without
C3. Nothing in `pkg80246f5f/` is changed.

## What is in this folder

| Path | Format | Contents |
| --- | --- | --- |
| `MODEL.md` | Markdown | Generated reference: every type, field, enum value, relationship diagram, and backend action |
| `sql/schema.sql` | PostgreSQL DDL | 13 tables (one per entity type), CHECK constraints for enums, foreign keys, indexes, comments, a view for the computed RSVP count |
| `sql/seed.sql` | PostgreSQL | The seed data as INSERT statements (222 rows) |
| `data/*.csv` | CSV | The same seed data, one file per entity type |
| `json-schema/*.schema.json` | JSON Schema 2020-12 | 50 schemas: entities, value types (method inputs and results), enums, and config |
| `typescript/types.ts` | TypeScript | Interfaces and string-union types for everything above |
| `openapi/openapi.json` | OpenAPI 3.1 | 75 endpoints: the 23 custom backend actions plus fetch / create / merge / remove for each entity |
| `tools/generate_export.py` | Python 3 (standard library only) | The script that produced every file above from the C3 sources |

Everything except this overview is generated. To refresh it after changing the C3 types or seed data, run this from the
repository root:

```bash
python3 export/tools/generate_export.py
```

## Using it

**Database.** Load both files into PostgreSQL 13 or later:

```bash
createdb wolverinvolved
psql -d wolverinvolved -f export/sql/schema.sql -f export/sql/seed.sql
```

The CSV files hold the same rows, for spreadsheets or other databases. Their formatting:

- Lists of strings are joined with `|`, for example `Consulting|Business`.
- References are the referenced row's id, in a column named `<field>_id`.
- Nested objects are JSON.

**Types.** `typescript/types.ts` has no dependencies. Dotted C3 names drop the dots, so `Club.RecruitmentEvent` becomes
`ClubRecruitmentEvent`. A reference to another record is typed `Partial<Target> & Ref`, because the API returns only the
fields that were asked for.

**API.** Open `openapi/openapi.json` in Swagger UI, Redoc, Postman, or a client generator.

## Conventions

- **IDs** are strings and the primary key everywhere. Several are deterministic, and the app relies on that:

  | Record | ID format |
  | --- | --- |
  | Tracker row | `app_<studentId>_<clubId>` |
  | RSVP | `att_<studentId>_<eventId>` |
  | Pipeline record | `cand_<clubId>_<studentId>` |
  | Club's copy of a starter template | `tmpl_<clubId>_<starter>` |

- **Inherited fields.** Every entity has `id`, `name` (its meaning is in each type's description; for example, it is
  the club name or the event title), `version` (optimistic locking), and created/updated timestamps. In SQL these are
  `created_at` / `updated_at`; in JSON they are `meta.created` / `meta.updated`.
- **Enums** are stored as their display strings, for example `'Not Attended'`, `'Event RSVPs'`.
- **Times** are UTC timestamps. The UI and all generated messages show them in Ann Arbor time (`America/Detroit`).
- **Computed field:** `Club.RecruitmentEvent.rsvpCount` is the number of `StudentProfile.EventAttendance` rows for the
  event. In SQL it is the view `club_recruitment_event_rsvp_count`.
- **Derived data.** `Club.TextEmbedding` rows are regenerated from club text, so they are not in the seed data.

## API shape

Every backend call is `POST /api/8/{Type}/{action}` with the header `x-request-envelope: true` and this body:

```json
{ "thisArg": { "id": "club_hack-blue" }, "args": ["interested"], "kwargs": {} }
```

- `thisArg` is the record the action runs on, for member actions, or `null` for static ones.
- `args` are the parameters, in order.
- Errors come back with a `message`.

A rebuild can keep these routes, or map each action to its own REST route; `openapi.json` gives the inputs and output
for each.

| Area | Actions |
| --- | --- |
| Student | `StudentProfile.recommendedClubs`, `calendarItems`, `uploadResume`, `resumeDownloadUrl`, `markNotificationsRead`; `Club.tagCatalog`, `Club.semanticSearch` |
| Recruiter: candidates | `Club.candidatePool`, `Club.candidateResumeUrl`, `Club.Candidate.pushToStudent`, `StudentProfile.clubMatchScores` |
| Recruiter: profile | `Club.tagFitCheck`, `Club.refreshTagReviews`, `Club.refreshEmbeddings` |
| Recruiter: calendar | `Club.saveEvent`, `Club.eventRsvps`, `Club.checkIn`, `Club.RecruitmentEvent.cancel` |
| Recruiter: outreach | `Club.outreachTemplates`, `Club.draftOutreach`, `Club.previewOutreach`, `Club.sendOutreach` |
| AI guide | `MaizyChat.sendMessage` |

## Business rules that live in code, not in the schema

A rebuild has to carry these over. The C3 implementations are in `pkg80246f5f/src/*.py` and `*.js`.

**Matching** (`StudentProfile.recommendedClubs`, `StudentProfile.clubMatchScores`)

- Match = `tagWeight` × tag score + `meaningWeight` × meaning score. Both weights default to 0.5 (`Club.Recommendation.Config`).
- **Tag score:** the share of the club's tags that are in the student's interests. School affiliations count only when
  the student picked that school.
- **Meaning score:** the similarity of AI text embeddings.
  - The student's interests, major, minor, and bio are embedded together.
  - Similarity = 0.6 × similarity to the club's whole-profile vector + 0.4 × similarity to the club's closest sentence.
  - It is then min–max scaled across all clubs for that student, so their best club scores 1.
- Recommendations add a +0.03 boost for clubs that are recruiting. A club with no matching tags needs a meaning score
  of at least 0.6 to be recommended.
- Recruiters see the same match % the student sees.

**Recruiter pipeline** (`Club.Candidate`)

- The club's pipeline is separate from the student's own tracker. Club stages run New → Contacted → Applied → each of
  the club's interview rounds → Offer → Accepted / Rejected.
- The student sees a change only when a recruiter pushes it (`pushToStudent`). Pushing works like this:

  | Club stage | Student sees |
  | --- | --- |
  | Applied, Offer, Accepted, Rejected | The same status |
  | Any interview round | Interviewing |
  | New, Contacted | Cannot be pushed |

- A push sets `StudentProfile.ClubApplication.clubUpdatedAt`, and adds the club to the student's tracker if they had
  not saved it.

**Privacy**

- **Interested students** are those who saved the club or RSVP'd to any of its events.
- `StudentProfile.hiddenFromRecruiters` hides a student from the "All students" list. Clubs they are interested in, or
  that already have them in their pipeline, can still see them.
- A club can open a resume only when the student's own tracker status for that club is Applied or later, or the student
  set `resumeVisibleToRecruiters`.

**Events and check-in**

- A new event can be announced to interested students.
- Changing an event's time or location notifies the students who RSVP'd. Cancelling marks the event cancelled, keeps it
  on calendars, and notifies its RSVPs.
- Capacity is optional; a full event takes no new RSVPs.
- Recruiters can check students in from one hour before the event starts. A club check-in (Attended / Not Attended) sets
  `confirmedByClub`, and the student can no longer change it.

**Messages and email** (`Club.sendOutreach`)

- Every recipient gets a `StudentProfile.Notification`.
- Email goes only to students who meet all three conditions:
  1. They are interested in the club.
  2. Their `clubEmailPreference` allows it: All allows everything; Updates Only blocks profile-match outreach; None blocks
     all email.
  3. They have an email address.

  The reason a student was not emailed is stored on each notification (`emailStatus`).
- Email delivery is controlled by `Club.EmailConfig.delivery`:

  | Mode | Behavior |
  | --- | --- |
  | Simulate | Records who would be emailed, sends nothing |
  | Test Inbox (default) | Sends one copy per message to a test address, listing the intended recipients |
  | Live | Emails each student |

- Profile-match outreach moves students who are still New to Contacted.
- **Placeholders** are filled per student; unknown placeholders are left as written:
  `{studentFirstName}` `{studentName}` `{clubName}` `{eventName}` `{eventTime}` `{eventLocation}` `{eventDescription}`
  `{applicationDeadline}` `{applicationLink}` `{roundName}` `{matchReasons}` `{senderName}` `{senderEmail}`.
- `{matchReasons}` is written by AI per student when requested; otherwise it is a sentence listing the interests the
  student shares with the club.
- Every club starts with a copy of the four starter templates in `data/Club.OutreachTemplate.csv`.

**Tag review**

- AI flags club tags that do not fit the club's description.
- The app warns when at least 3 tags seem unrelated, or when at least 2 do and they make up 40% or more of the tags. The
  thresholds are in `Club.RecruiterAiConfig`.

**Maizy (AI guide)**

- A chat belongs to either a student or a club. Maizy works through a tool-calling loop whose tools act only on that
  chat's owner.
- She acts directly on explicit requests, and asks first before removals, a Rejected status, profile changes, or her own
  suggestions.
- In recruiter chats, changes she proposes wait for the recruiter's yes (`MaizyChat.pendingActions`).
- The persona and the tool definitions are in `pkg80246f5f/src/MaizyChat.py`.

## Platform services a rebuild needs

| Need | On C3 | Settings |
| --- | --- | --- |
| Text embeddings (1536 dimensions) for matching and semantic search | `GenaiCore.Embedder.Llm` with the embedding client `embedding-client-1` | `Club.Recommendation.Config.embeddingClientKey` |
| Chat-completion LLM for tag review, drafting, personalization, and Maizy | `GenaiCore.Llm.Completion.Client`; currently Claude Sonnet via Bedrock | `Club.RecruiterAiConfig.completionClientKey`, `MaizyChat.Config.completionClientKey` |
| Transactional email | Platform `Mail.send`, configured for SendGrid | `Club.EmailConfig` (delivery mode, test inbox, From address) |
| File storage for resumes, with short-lived download links | C3 FileSystem (object storage), presigned GET URLs | — |
| Sign-in and permissions | C3 platform session | The prototype has no per-user roles; the student and club pickers are demo stand-ins |

## Frontend map

The React UI lives in `pkg80246f5f/ui/react/src/`. Each page reads and writes only through the actions above.

| Route | Page |
| --- | --- |
| `/clubs` | Discover Clubs: search, filters, "For you" recommendations |
| `/tracker` | Application Tracker: saved clubs, status, notes, attendance |
| `/calendar` | Student calendar: deadlines, events, RSVP, export to Google Calendar |
| `/profile` | My Profile: info, interests, resume, recruiter visibility, email preference |
| `/recruiter/candidates` | Candidates: interested or all students by match, the club's pipeline, push to student |
| `/recruiter/profile` | Club Profile: description, dates, interview rounds, tags (with AI review), contacts |
| `/recruiter/calendar` | Club calendar: events, RSVP list, check-in, cancellations, export |
| `/recruiter/outreach` | Outreach: templates, AI drafting, audience, preview, send, sent history |

Students also have a notifications bell in the top bar and the Maizy chat panel.
