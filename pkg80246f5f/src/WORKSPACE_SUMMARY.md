# Workspace Summary

> Work-to-date map of this workspace, maintained by the agent. Read first each chat; update after meaningful changes.

## Current state

**WolverInvolved** — a University of Michigan club recruitment tracker for students (hackathon prototype).
All four PDF features built: Profile, Club Search, Application Tracker, Calendar. Multiple demo students
are simulated with a student switcher in the top bar (selected id in `localStorage['wolverinvolved.studentId']`).

**Club recruiter portal (MVP, routes under `/recruiter`)**: Student / Club recruiter toggle in the top bar
(`components/PortalSwitcher.tsx`; portal is derived from the route). Demo "sign in as a club" via `ClubSwitcher`
(`localStorage['wolverinvolved.recruiterClubId']`, default Hack Blue). Built: Candidates page, Club Profile editor,
student visibility settings. **Also built since (summary was stale until now):** `pages/Recruiter/RecruiterCalendarPage.tsx`
(+ `EventFormModal`, `EventRsvpList`) and `pages/Recruiter/OutreachPage.tsx` (+ `OutreachPreviewModal`). Recruiter
backend members on `Club`: `candidatePool(scope)`, `candidateResumeUrl`, `tagFitCheck`, `saveEvent(event, notifyStudents,
sendEmail)`, `eventRsvps`, `checkIn`, `outreachTemplates`, `draftOutreach(Club.OutreachDraftSpec)`, `previewOutreach` /
`sendOutreach(Club.OutreachSpec)`; `Club.RecruitmentEvent.cancel`; `Club.Candidate.pushToStudent`. Types:
`Club.OutreachMessage` (+ Kind, Audience), `Club.OutreachTemplate`, `Club.EmailConfig` (delivery/testInbox),
`Club.RecruiterAiConfig`, `StudentProfile.Notification`. `MaizyChat` is student-only (`student: !StudentProfile`);
`App.tsx` hides `MaizyLauncher` on recruiter routes. **Original plan (now built):** recruiter Calendar (event creation, RSVP list,
announcement notifications feed on the student side, Google export) and Outreach Templates (club-editable + AI-generated,
4 kinds: event announcement, application announcement, application rounds, profile-match outreach; delivered as
copy / pre-filled mailto, no real email). Later: apply directly through WolverInvolved.
User decisions: club pipeline is separate from the student tracker; recruiter must push a status for the student to see
it; all interview rounds show as "Interviewing" to students; resume visible only if the student applied (their own
tracker status ≠ Saved) or opted in; tag warning when many tags seem unrelated.

**Maizy (AI chat guide, student portal)**: round "Ask Maizy" launcher bottom-right on student pages
(`components/maizy/MaizyLauncher.tsx`) opens a right-side panel (`MaizyChatPanel.tsx`, avatar `MaizyAvatar.tsx`).
Built in-app (user chose option A over Agentix). Persona: friendly junior, light Michigan flavor, no emojis, short replies
ending with a next step; only uses tool data; asks before removals / Rejected / profile-interest edits or her own
suggestions, acts directly on explicit requests. Chats persist per student (latest shown, "New chat" starts another).

Parked for later (user's backlog): **Festifall map** (where target clubs will be at Festifall) and a **CRM** of people
the student has talked to in each club. Possible model: `Club.FestifallBooth` (club, booth/zone, lat/lng) and
`StudentProfile.ClubConnection` (student, club, name, role, metOn, notes).

**Recruiter Maizy (built, user accepted all 8 defaults):** same launcher/panel on `/recruiter/*`
(`MaizyLauncher mode='recruiter'`, `MaizyChatPanel mode` prop; shell docks both portals). Chats are per club
(`MaizyChat.club`). Persona: same Maizy, more businesslike. She edits the club profile, drafts outreach (never sends;
a draft card has "Open in Outreach", handed over via sessionStorage `lib/maizyDraft.ts` → `/recruiter/outreach?maizyDraft=<key>`),
creates/updates/cancels events, and searches/explains candidates (via `Club#candidatePool('all')`, so the same privacy
rules as the UI), adds private notes. **Confirm-required actions** (profile save, stage change, push to student,
cancel, events that notify students) only *propose*: stored in `MaizyChat.pendingActions` (JSON), carried out by
`confirm_actions` only in a later turn, and they expire after the recruiter's next message. Quiet event creation and
notes run right away. New events: she proposes with notify + email, then asks "announce to N (M by email) or quietly?".
UI refresh: `RecruiterContext.applyChanges({club, events, candidates})` → `refreshClubs()` / `eventsRevision` /
`candidatesRevision` (Candidates refetches pools and keeps showing the stale ones meanwhile; the Calendar and the
Outreach event picker reload). Recruiter Calendar supports `?event=<id>`. Known gap: a Maizy profile save resets
unsaved edits open on Club Profile (the page resets its draft when `club` changes).

## Backend types (`pkg80246f5f/src/`)

- `Club` (entity; `name` = club name): synopsis, `clubTypes`/`genres`/`themes` `[string]`, `schoolAffiliations [string]`
  (U-M schools/colleges, e.g. "Ross", "LSA"; empty = open to all), `recruitingStatus`
  (`Club.RecruitingStatus`: Open/Upcoming/Rolling/Closed), applicationOpens/Deadline, applicationLink, memberCount,
  meetingInfo, website/instagram/linkedin/maizePages URLs; inverse `contacts`, `events`.
  Method `Club.tagCatalog(): Club.TagCatalog` (distinct sorted tags; `schoolAffiliations` = fixed list of 19 U-M
  schools `UMICH_SCHOOLS` in `Club.js` ∪ any custom values) — `Club.js`. School names that would collide with a
  genre/theme use the full name ("College of Engineering", "School of Public Health").
  **School affiliations in matching:** a club affiliation counts toward tag score only when it's in the student's
  `schools` (or interests); a student's school only counts when it matches, so neither side is penalized
  (`_tag_match(interests, tags, club_schools, student_schools)` in `StudentProfile.py`). Student schools are also in the
  embedded student text. Club affiliations are in the club embedding text and in the source
  hash only when non-empty (so unaffiliated clubs didn't re-embed); excluded from the AI tag-fit check (UI `allTags`).
  UI highlight terms = interests + schools (`studentMatchTerms` in `lib/format.ts`); `ClubDetails` splits matched tags
  into "Affiliated with your school" vs "Shares your interests".
  Method `Club.refreshEmbeddings(force): int` (Python, `Club.py`) — embeds changed clubs via
  `GenaiCore.Embedder.Llm(client=GenaiCore.Llm.Embedding.Client.forConfigKey(key))` (Bedrock, 1536 dims) and stores
  `Club.TextEmbedding` rows (chunk 0 = name+tags+description, 1.. = sentences ≥5 words; `embedding` = JSON string;
  `sourceHash` = sha256 of client key + club text). Full run ≈ 24s for 26 clubs / 190 vectors.
- **Student-side tag warning:** `Club.tagReviewUnrelated [string]`, `tagReviewWarn`, `tagReviewHash`, `tagReviewedAt`
  store the AI tag review of the *saved* profile (derived, not in `data/`). `Club.refreshTagReviews(force, clubIds)`
  (Python, `Club.py`; shares `_ai_unrelated_tags` / `_should_warn` with `tagFitCheck`) reviews only clubs whose hash
  (client key + name + synopsis + types/themes/genres) changed; failed AI calls are skipped and retried next call.
  Triggered fire-and-forget after a recruiter profile save (`refreshTagReviews` in `lib/api.ts`); not on a schedule,
  so clubs edited elsewhere need a manual run. All 26 clubs backfilled (~1s each); only Maize Data Science Society warns.
  UI: `flaggedClubTags(club)` in `lib/format.ts` (drops tags no longer on the club, hides if < 2 remain);
  `ClubTags flagged=` shows dashed warning chips; `ClubDetails` warning Alert + note on flagged matched interests;
  `ClubListItem` triangle icon. Recruiter `tagFitCheck` warn message now says students will see a note.
- `Club.TextEmbedding` (entity, derived data — not in `data/`): club, chunkIndex, content, embedding, sourceHash.
- Embedding options found in this env: config keys `embedding-client-1` (works) and `default` (broken: no auth
  configured). A local Hugging Face embedder `GenaiCore.Embedder.Hf` id `mxbai-embed-large-v1` exists but needs a
  deployed `GenaiCore.Embedder.Engine`, so it isn't used.
- `MaizyChat` (entity): `student` **or** `club` (exactly one; recruiter chats set `club`), title, `pendingActions`
  (JSON, recruiter proposals), inverse `messages`. `sendMessage(text): MaizyChat.Reply` (**Python**,
  `MaizyChat.py`): shared loop `_converse(...)`; student path uses `TOOL_SPECS`/`_Session`, recruiter path
  `_send_recruiter` uses `RECRUITER_TOOL_SPECS`/`_RecruiterSession` (tools: get_club_profile, get_tag_options,
  update_club_profile, search_candidates, get_candidate, add_candidate_note, set_candidate_stage, push_status_to_student,
  list_club_events, get_event_rsvps, create_event, update_event, cancel_event, save_outreach_draft, confirm_actions,
  list_pending_actions; they call the existing `Club#saveEvent`/`previewOutreach`/`tagFitCheck`/`refreshTagReviews`,
  `Club.RecruitmentEvent#cancel`, `Club.Candidate#pushToStudent`). Tool times are Ann Arbor ISO (`2026-12-15T19:00`).
  Gotcha: platform DateTime overrides `==`, so never compare a datetime to `''`. OpenAI-format tool-calling over `GenaiCore.Llm.Completion.Client.forConfigKey(...)`
  (`options={'returnJson': True, 'tools': [...]}`; Claude Sonnet 4.6 returns `choices[0].message.tool_calls`). Student tools
  (all scoped to the chat's student): get_my_profile_and_tracker, recommend_clubs, search_clubs (`Club.semanticSearch`),
  get_club_details, list_events, save_club, set_application_status, add_note, remove_from_tracker,
  set_event_attendance, add_interests. Tool errors are returned to the model as `{error}`. ~8-15s per reply.
- `MaizyChat.Message` (entity): chat, sequence, role (`MaizyChat.Message.Role` User/Assistant/Tool), content,
  `internal` (tool plumbing, hidden; UI filter `internal != true`), `llmMessage` (raw JSON for replay), clubIds,
  `studentIds` (candidates mentioned, recruiter chats),
  `changes: [MaizyChat.Change]` (value type stored inline: summary, kind (`MaizyChat.Change.Kind` Tracker Updated /
  Tracker Removed / Event Attendance / Profile Interests / Club Profile / Club Event / Candidate / Outreach Draft),
  clubId, eventId, studentId, `outreach: MaizyChat.Change.Outreach` (draft: kind, subject, body, audience, eventId,
  stage, interviewRound, studentIds, recipientCount, emailCount)). The old `actions: [string]` field was
  migrated to `changes` and removed.
  Ids `maizy_msg_<uuid>`. `MaizyChat.Reply` (value): messages (user + reply), trackerChanged, profileChanged,
  clubChanged, eventsChanged, candidatesChanged.
- `MaizyChat.Config` (Singleton): completionClientKey `claude-sonnet-4.6`, maxToolRounds 6, historyMessages 60, maxTokens 1500.
- `Club.semanticSearch(query, limit): [Club.SearchHit]` (Python, `Club.py`): embeds the query and ranks clubs by
  0.6 × profile cosine + 0.4 × best sentence; `Club.SearchHit` = club, similarity, closestPassage.
- `Club.Contact` (entity): club, `contactKind` (`Club.Contact.Kind` General/Person), contactRole, email; `name` = person/inbox.
- `Club.RecruitmentEvent` (entity; `name` = title): club, `eventKind` (`Club.RecruitmentEvent.Kind`), startTime, endTime, location, description, rsvpLink.
- `StudentProfile` (entity; `name` = full name): uniqname, email, major, minor, `classYear` (`StudentProfile.ClassYear`),
  graduationTerm, `schools [string]` (U-M schools enrolled in, multi for dual degrees; Profile "School / college"
  MultiSelect, shown on recruiter candidate cards), `interests [string]` (club type/theme/genre tags), bio, linkedinUrl, resume fields. Members (`StudentProfile.js`):
  `recommendedClubs(limit): [Club.Recommendation]` (**Python**, `StudentProfile.py`) — blend of **tag match** (share of
  club tags in the student's interests) and **AI meaning match**: student text (interests, major, minor, bio) is embedded
  per call; similarity = 0.6 × cosine to the club's whole-profile vector + 0.4 × best sentence; min-max scaled across
  clubs (closest = 1). Weights/threshold/embedding client from `Club.Recommendation.Config` (Singleton config:
  `embeddingClientKey='embedding-client-1'`, `tagWeight=0.5`, `meaningWeight=0.5`, `minMeaningScoreWithoutTags=0.6`).
  +0.03 if recruiting. Returns `matchPercent`, `tagScore`, `meaningScore`, `matchedInterests`, `closestPassage`.
  Calls `Club.refreshEmbeddings(false)` first (no-op when nothing changed, ~0.02s). ~1s per call.
  `uploadResume(fileName, content: binary (base64 over REST), contentType)` → FileSystem `wolverinvolved/resumes/<id>/`,
  `resumeDownloadUrl()` (presigned GET), `calendarItems(rangeStart, rangeEnd, includeAllClubs): [StudentProfile.CalendarItem]`.
- `StudentProfile.ClubApplication` (entity): student, club, `status` (`…ClubApplication.Status` Saved/Applied/Interviewing/Offer/Accepted/Rejected), notes.
  Deterministic id `app_<studentId>_<clubId>`.
- `StudentProfile.EventAttendance` (entity): student, recruitmentEvent, `status` (`…EventAttendance.Status` Going/Attended/Not Attended).
  Deterministic id `att_<studentId>_<eventId>`.
- Value types: `Club.TagCatalog`, `Club.Recommendation` (see above; config `Club.Recommendation.Config`), `StudentProfile.CalendarItem` (+ `.Kind` Event/Deadline; now also cancelled, confirmedByClub, capacity, rsvpCount).
- **Recruiter calendar/outreach backend** (Python in `Club.py` § "Recruiter calendar and outreach", plus
  `Club.RecruitmentEvent.py`, JS in `Club.js`/`StudentProfile.js`):
  - `Club.RecruitmentEvent` + `capacity`, `cancelled`, inverse `attendees`, `rsvpCount: int calc count(attendees)`;
    `cancel(note, sendEmail)` (py) marks cancelled and messages RSVPs (returns null when none).
  - `StudentProfile.EventAttendance.confirmedByClub`. `Club#checkIn(event, student, status)` (js; Attended / Not
    Attended set confirmedByClub, Going undoes). `Club#eventRsvps(event): [Club.RecruitmentEvent.Rsvp]` (py, match % +
    candidate). `Club#saveEvent(event, notifyStudents, sendEmail): Club.EventSaveResult` (py; new → Event Announcement
    to Interested using the club's announcement template; time/location change → Event Update to RSVPs).
  - `Club.OutreachTemplate` (entity; `club` empty = starter, 4 starters in `data/Club.OutreachTemplate/`),
    `Club#outreachTemplates()` (js; copies starters to `tmpl_<clubId>_<key>` once, `Club.templatesCopiedAt`).
  - `Club.OutreachMessage` (entity; kind `Club.OutreachMessage.Kind`, audience `Club.OutreachMessage.Audience`
    Event RSVPs/Saved/Pipeline Stage/Interested/Selected Students, counts, emailDelivery, emailError).
    `Club.OutreachSpec` (value) → `Club#previewOutreach` (`Club.OutreachPreview` + `.Recipient`, personalLines) and
    `Club#sendOutreach` (creates message + `StudentProfile.Notification` per recipient, email, Profile Match → Contacted).
    Placeholders `{studentFirstName} {studentName} {clubName} {eventName} {eventTime} {eventLocation}
    {eventDescription} {applicationDeadline} {applicationLink} {roundName} {matchReasons} {senderName} {senderEmail}`
    (`_fill`; unknown left as-is). `{matchReasons}`: AI batch (`_ai_reasons`, 15/call) or tag-overlap fallback.
  - `Club#draftOutreach(Club.OutreachDraftSpec{messageKind, prompt, tone, event, roundName, currentSubject,
    currentBody}): Club.OutreachDraft` (LLM via `Club.RecruiterAiConfig.completionClientKey`; ~10 s).
  - `StudentProfile.Notification` (entity: student, club, outreachMessage, messageKind, title, body, event, readAt,
    emailStatus `StudentProfile.Notification.EmailStatus`), `StudentProfile#markNotificationsRead(ids)` (empty = all).
    `StudentProfile.clubEmailPreference` (`StudentProfile.ClubEmailPreference`, empty = All).
  - **Email**: `Mail.send` (platform `MailConfig` here = SendGrid, production mode). App safety switch
    `Club.EmailConfig` (Singleton): `delivery` Simulate / **Test Inbox (default)** / Live, `testInbox` and
    `fromAddress` (empty = signed-in user's email). Test Inbox sends ONE email per message to the inbox listing who would
    be emailed. Demo student addresses are fictional @umich.edu — do not switch to Live without the user's go-ahead.
    No email has been sent by the agent; whether SendGrid accepts the From address is unverified.
- Enum values are stored as their display strings (e.g. `'Not Attended'`).

## UI pages / routes (`ui/react/src/`)

- `/` → redirect `/clubs`. Nav in `config/navigation.ts`: Discover Clubs, Application Tracker, Calendar, My Profile.
- Deep links (any extra param such as `&at=` re-triggers): `/clubs?club=<id>` and `/tracker?club=<id>` select that club
  with filters cleared; `/calendar?event=<id>` selects the event and jumps to its month (switches to All clubs if it
  isn't on My clubs); `/profile?section=interests` scrolls to and briefly highlights Interests setup. Used by Maizy's
  club chips and the "View in tracker / View on calendar / View profile / View club" link on each change line
  (`changeLink()` in `MaizyChatPanel.tsx`).
- While Maizy's panel is open, `App.tsx` pads the shell (`sm:pr-[420px]`) so the page sits beside the panel instead of
  under it (`MaizyLauncher` is controlled: `open` / `onOpenChange`).
- `pages/ClubSearch/ClubSearchPage.tsx` — search + filters (status tabs, type/genre/theme/school MultiSelect), All/"For you" tabs.
- `pages/Tracker/TrackerPage.tsx` — saved clubs, status count filter tiles, sorted by deadline.
- `pages/Calendar/CalendarPage.tsx` — month grid, My/All clubs scope, .ics export, per-item Google link, confirm attendance rail.
- `pages/Profile/ProfilePage.tsx` — info form, interest chips (from `Club.tagCatalog`), resume upload/download, "New demo student".
- Recruiter: `pages/Recruiter/CandidatesPage.tsx` (Interested/All tabs, Saved/RSVP'd filter, stage filter, pools cached
  per club+scope), `components/recruiter/CandidateDetails.tsx` (match, interest signals, pipeline steps with dashed
  interview rounds, push-to-student, private notes, resume gate), `CandidateListItem`; `pages/Recruiter/ClubProfilePage.tsx`
  (about, recruiting dates, interview rounds editor, tag chips + custom tags + debounced AI check + save-confirm modal,
  links, contacts CRUD). `contexts/RecruiterContext.tsx` (`useRecruiter()`), `lib/pipeline.ts` (steps + stage→student
  status mapping, mirrors `Club.Candidate.js`). Nav: `recruiterNavigationConfig` in `config/navigation.ts`; SideNav
  picks the list by route.
- Recruiter calendar/outreach UI: `pages/Recruiter/RecruiterCalendarPage.tsx` (month grid, day "+" to add, deadline
  item, event panel: edit / announce / Google / cancel modal; `components/recruiter/EventRsvpList.tsx` check-in + CSV +
  link to `/recruiter/candidates?student=<id>`; `EventFormModal.tsx`). `pages/Recruiter/OutreachPage.tsx` (Templates /
  Sent tabs, composer with AI prompt + tone, placeholder chips inserted at cursor, audience/sender/email options;
  `OutreachPreviewModal.tsx` per-recipient preview + email status). Deep links: `/recruiter/outreach?kind=&event=&
  audience=&students=a,b&template=`. CandidateDetails has "Send outreach" (Profile Match). Student side:
  `components/NotificationsBell.tsx` (top bar, 60 s poll), `AttendanceControl` props cancelled/full/confirmedByClub,
  ProfilePage "Email from clubs" tabs.
- Shared: `components/clubs/ClubDetails.tsx` (right panel; `mode='tracker'` adds status pipeline, notes, attendance stats),
  `ClubListItem` (name and club-type line wrap, no truncation), `AttendanceControl` (RSVP → Going; past → Attended/Not
  Attended), `ClubBits` (tags/badges/LinkRow; tag chips use `CHIP_WRAP` so long tags wrap inside the chip),
  `MasterDetail` (two-pane frame + `EmptyPanel`), `components/StudentSwitcher.tsx` (TopNav actions).
- `contexts/StudentContext.tsx` — `useStudent()`: students, selected student, applications (+ by club), attendance (+ by event), refreshers.
- `lib/api.ts` — every `c3Call` wrapper. Its local `c3Call` wraps the canonical one: on a connection error (axios error
  with no response, e.g. dev server reloading) it retries safe actions twice (0.8s, 2s); `create`, `sendMessage`,
  `uploadResume`, `pushToStudent` are never retried. Final failure throws `ConnectionLostError` (`mayHaveSent`) with a
  readable message instead of "Network Error". `MaizyChatPanel` polls the chat for the saved reply when `sendMessage`
  loses its connection. `lib/format.ts` — date fmt (America/Detroit), status→badge appearance, Google Calendar URL, `.ics` builder.
- `src/c3Action.ts` and `vite.config.mts` are the canonical skill references (`c3Call` only).

## Styling notes

- **Theme (active):** light + dark with the switcher in the `SideNav` footer (`SHOW_THEME_TOGGLE = true`); first load
  follows the OS preference, then the user's choice (`localStorage['ui-theme']`, via `hooks/useTheme.ts`). Brand layer
  `src/styles/wolverine-theme.css` (imported last in `globals.css`): light-mode Michigan-blue accents, off-white page
  (`#f9fafc`), plus brand tokens `--wv-blue`, `--wv-blue-mid`, `--wv-blue-soft`, `--wv-maize`, `--wv-maize-soft`, `--wv-maize-ink`
  (with dark-mode values), and fixed `--wv-brand-blue/-maize/-cream` (same in both modes; Maizy avatar artwork).
- **Theme (archived, user may revert):** `src/styles/themes/light-blue.css` — light-only, very light blue page (#f4f8fd),
  white cards, blue-tinted borders. Not imported. To revert: point the `globals.css` import at it and set
  `SHOW_THEME_TOGGLE = false` in `SideNav.tsx` (which also forces light mode).
- **Dropdown/Popover triggers must forward refs**: the vendored `Button` assumes React 19 ref-as-prop but the app runs
  React 18, so a `Button` inside `DropdownMenuTrigger` renders the menu off-screen. Use `components/MenuButton.tsx`.
- Edit backend files under `src/` with the edit/write tools, not `sed -i` (an in-place sed replaced the file and the
  change did not sync to the app).
- **Contexts:** each context object + hook lives in its own lowercase file (`contexts/student-context.ts` →
  `useStudent`, `contexts/recruiter-context.ts` → `useRecruiter`); the `*Provider` components stay in
  `StudentContext.tsx` / `RecruiterContext.tsx`. Import hooks from the lowercase files. Keeping them together caused
  "useX must be used within a XProvider" after hot reloads.
- `npm run build` needs `VITE_C3_PKG=pkg80246f5f` in the agent shell (the UI service sets it itself).

## Seed / data (`pkg80246f5f/data/`)

- Originally generated by a script (not in repo); the JSON under `data/` is now the source of truth. 26 fictional Michigan-style clubs, 49 contacts, 49 events (Nov 2026 – Jan 2027),
  4 original demo students (Jordan Lee CS, Priya Shah BBA, Marcus Johnson MechE, Sofia Ramirez Public Health) + 13
  recruiter-demo students (Zoe Thompson and Ben Carter are `hiddenFromRecruiters`; Grace Kim and Arjun Patel share resumes),
  ~37 tracker rows, ~34 attendance rows, 6 `Club.Candidate` rows (Hack Blue richest; Maize Strategy, Wolverine Capital).
  Interview rounds set on Hack Blue, Maize Strategy Group, Wolverine Capital Partners, Diag Consulting Partners. Club links/emails are placeholders.
  14 clubs have `schoolAffiliations` (6 Ross, 4 College of Engineering, plus Ford School, LSA, SEAS, School of
  Information, Medical School). Every demo student has `schools` set from their major (LSA, Ross, College of
  Engineering, School of Information, School of Public Health, SMTD); no school names in interests.
  Club `synopsis` values are two-paragraph descriptions (~110-140 words: what they do, who fits, time commitment,
  recruiting process), split on a blank line and rendered as paragraphs in `ClubDetails`. Demo student bios are
  written to exercise the description matching.
- Runtime (not in `data/`): one in-app Hack Blue "Event Announcement" (Winter Mass Meeting) to its 8 interested
  students, so the Sent tab and bells have content; Mei Chen is checked in by Hack Blue at Tech Talk.
- Upsert: `App.State.inst().get().withFields({ pkgFingerprint: -1, seeded: false }).update(); C3.pkg().upsertAllSeed()`.

## Key decisions

- Recruiting status (club timeline) and application status (student timeline) are tracked separately.
- Club search filtering is client-side over a bounded fetch (≤200 clubs); recommendations are server-side.
- Matching moved from TF-IDF word overlap (removed) to AI embeddings, 50/50 tag/meaning by default. The weights
  are a judgment call, not tuned on data; tune via `Club.Recommendation.Config`.
- Google Calendar export uses .ics download + per-event template links (no Google OAuth).
- Playwright browser is not authenticated in this workspace (API calls 401), so UI checks use Playwright `page.route` with sample API responses; data paths are backend-verified via `runJsOnLiveApp`.
  Beware: routes registered in earlier sessions can persist (fake 200s) — `page.unrouteAll()` + `context().unrouteAll()` first.
  The app lives at `http://localhost:9000/gs656af897/liveapp/uiservice/#/<route>`; after `page.route`, call
  `page.reload()` (a hash-only `goto` doesn't refetch).
  The App MCP tool returns arrays as `{"0":…}` objects (and empty arrays as `{}`); convert before using as mock data.
- Format UI files with `npx prettier --write --print-width 120 --single-quote <files>` (no prettier config in repo;
  defaults would switch to 80 cols / double quotes).
