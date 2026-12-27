# WolverInvolved

A University of Michigan club recruitment app. Students discover clubs, track applications, RSVP to events and chat
with Maizy, an AI guide. Club recruiters manage candidates, their club profile, events and outreach.

The app was first built on the C3 AI platform (`pkg80246f5f/`) at the C3 AI mini-hackathon at the University of Michigan. This repository runs it **without C3**:

| Folder | What it is |
| --- | --- |
| `pkg80246f5f/ui/react/` | The original React UI, unchanged apart from a local `.env` |
| `server/` | A new Node.js backend that replaces the C3 platform and answers the same API calls |
| `pkg80246f5f/data/` | Seed data (26 clubs, 17 students, events, applications), loaded on first run |

The original C3 package, including its backend source (`pkg80246f5f/src/`), is on the
[`workspace/89ca87a4-…`](https://github.com/felipepmartin/WolverInvolved/tree/workspace/89ca87a4-b95d-40c1-8e8e-a94784970be2)
branch. Platform-neutral docs of the data model (`OVERVIEW.md`, `MODEL.md`, SQL, OpenAPI) are on the
[`export/portable-model`](https://github.com/felipepmartin/WolverInvolved/tree/export/portable-model) branch.

## Run it

You need Node.js 20.18 or later (`brew install node`).

```bash
./run.sh
```

Then open **http://localhost:9000/local/wolverinvolved/uiservice/**.

`./run.sh` installs dependencies on first run, then starts the API server (port 5555) and the UI dev server
(port 9000). Press Ctrl-C to stop both. To start over from the seed data, run `./run.sh --reset`.

To run the two halves yourself:

```bash
cd server && npm install && npm start                # API on http://localhost:5555
cd pkg80246f5f/ui/react && cp .env.sample .env && npm ci && npm run dev
```

### Turn on the AI features

Maizy, AI outreach drafting, the tag review and personal match lines use Claude. To enable them, sign in with
`ant auth login` or set `ANTHROPIC_API_KEY` before starting:

```bash
export ANTHROPIC_API_KEY=sk-ant-...
./run.sh
```

Without credentials the app still works. Maizy says she can't reach the AI, the tag check reports that it could not
run, and `{matchReasons}` uses a sentence built from shared interests. Set `WOLVERINVOLVED_AI=off` to skip AI calls
entirely.

The tag warnings students see are stored per club. To compute them for all clubs once, run
`cd server && npm run review-tags` (26 small Claude calls); after that, they refresh whenever a recruiter saves the profile.

## Using the demo

- **Student portal**: pick a demo student in the top-right switcher. Try *For you* on Discover Clubs, save clubs,
  RSVP on the Calendar, and ask Maizy (bottom-right) "what clubs fit me?".
- **Recruiter portal**: switch to *Club recruiter* at the top. You're signed in as Hack Blue (change the club in the
  top-right). Candidates, Calendar, Outreach and Club Profile all work. Messages you send appear in the students'
  notification bell.

There is no real sign-in. As in the original prototype, the student and club pickers stand in for accounts.

## Configuration

Environment variables read by `server/`:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `5555` | API port. If you change it, also change `VITE_C3_BASE_URL` in the UI's `.env` |
| `ANTHROPIC_API_KEY` | (none) | Claude credentials; an `ant auth login` profile also works |
| `WOLVERINVOLVED_MODEL` | `claude-opus-5-5` | Claude model for every AI feature |
| `WOLVERINVOLVED_AI` | `on` | `off` disables all AI calls |
| `WOLVERINVOLVED_EMAIL_DELIVERY` | `Test Inbox` | `Simulate`, `Test Inbox` or `Live` (see Email below) |
| `WOLVERINVOLVED_TEST_INBOX` | `test-inbox@localhost` | Recipient shown on test-inbox emails |

Data is saved to `server/var/db.json`, uploaded resumes to `server/var/storage/`, and emails to `server/var/outbox/`.
All of these are gitignored.

## How it differs from the C3 version

The business rules (matching, privacy, pipeline pushes, check-in, outreach audiences, email preferences, placeholders,
Maizy's tools and confirmation rules) are ported directly from the original C3 source. What changed is what the C3 platform
used to provide:

| C3 service | Replacement |
| --- | --- |
| Database, `fetch`/`merge`/`create`/`remove` REST API | `server/src/store.js`: in-memory store saved to a JSON file, same API shape |
| Hosted text embeddings (1536-d) for "meaning" matching | `server/src/embed.js`: local TF-IDF vectors with a small concept dictionary. Rankings are close but not identical; swap in a hosted embedding model by replacing `vectorize`/`similarity` |
| LLM completions (Claude Sonnet via Bedrock) | Claude through the official Anthropic SDK (`server/src/ai.js`), with server-side refusal fallbacks |
| Email via SendGrid | Emails are written as text files to `server/var/outbox/`. To send real mail, replace `writeEmail` in `server/src/domain.js` with your provider |
| File storage with presigned URLs | Files on disk, served through one-hour download links |

## Tests

```bash
cd server && npm test
```
