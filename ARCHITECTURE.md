# Architecture

A developer reference for how the pieces fit together: the data model, the REST API, and the Socket.io event protocol that drives the game in real time. If you're setting up or hosting a game, see [README.md](README.md) and [SETUP.md](SETUP.md) instead — this doc is for anyone changing or extending the code.

---

## Table of Contents

1. [Overview](#overview)
2. [Data Model](#data-model)
3. [Storage Layout](#storage-layout)
4. [REST API](#rest-api)
5. [Real-Time Protocol (Socket.io)](#real-time-protocol-socketio)
6. [State Machines](#state-machines)
   - [Buzzer](#buzzer)
   - [Daily Double](#daily-double)
   - [Final Jeopardy](#final-jeopardy-finalstage)
   - [Rounds](#rounds)
   - [Phase / end-game](#phase--end-game)

---

## Overview

There is one backend process (Express + Socket.io) and one frontend build (React SPA). Boards are edited and games are administered over plain REST; everything that happens *during* a live game — buzzing in, scoring, Daily Double wagers, Final Jeopardy — happens over Socket.io, because every connected client (host, board/TV, each player's phone) needs to see state changes the instant they happen.

```
frontend/src/pages/*        REST calls (boards, media)  ──►  backend/src/routes/*
frontend/src/socket.ts      Socket.io client            ──►  backend/src/socket/*
```

Game sessions are **in-memory only** (`backend/src/socket/gameManager.ts`), keyed by room code — restarting the server ends all live games. Boards, by contrast, are persisted to disk as JSON (`backend/src/storage/boardStorage.ts`), so editor content survives restarts.

---

## Data Model

Canonical types live in `backend/src/shared/types.ts`, imported by the frontend through `@shared/types` and re-exported by `backend/src/types.ts`.

| Type | Purpose |
|---|---|
| `Board` | A saved board: a list of `rounds`, optional Final Jeopardy config. Persisted to disk. |
| `Round` | One grid: `{ id, name?, categories, pointValues }`. A board plays through `rounds` in order (Jeopardy!, Double Jeopardy!, ...). |
| `Category` / `Question` | A round's grid content. A `Question` may be flagged `isDailyDouble`. Question ids are UUIDs, unique across the whole board (not just within a round) — this is what lets `answeredQuestions` stay a single flat list while still being able to tell whether a *specific round* is complete. |
| `GameState` | The full state of one live session: `mode` (`individual` or `teams`), `teams`, players, buzzer state (incl. `buzzLockouts` and the configurable `settings.lockoutMs`), active question, `currentRoundIndex`, Daily Double sub-state, Final Jeopardy public sub-state, `phase`. Broadcast to the authenticated host and joined players of the room on changes via `game:state`. |
| `Player` | `{ id, name, score, color, teamId?, stats? }`. `stats` (`correct`/`wrong`/`buzzes`/`earlyBuzzes`) is populated lazily on first use. |
| `DailyDoubleState` | Sub-state while a Daily Double wager is being collected (see [Daily Double](#daily-double)). |
| `FinalPublicState` | The *public* Final Jeopardy state broadcast to all clients. Wagers and answers are hidden here until revealed — see [Final Jeopardy](#final-jeopardy). |

`GameState` is intentionally broadcast in full rather than diffed — sessions are small (a handful of players), so simplicity wins over bandwidth.

### Team competitors

Sessions default to individual mode. `Team` holds `{ id, name, color, score, captainPlayerId, stats? }`. Team setup belongs to live session state, so boards need no migration. Shared helpers in `backend/src/shared/competitors.ts` resolve a player to their scoring competitor and produce team standings without duplicating scores onto members. Team stats store Final Jeopardy outcomes; member stats are aggregated for standings.

Mode, teams and membership are editable only in the lobby. Starting or opening the first clue validates every player's assignment and every team's captain, then changes the phase to `playing`. New players cannot join team games after this point; reconnects retain their identity and membership. Captains can change between clues, during Daily Double wagering, and throughout Final Jeopardy.

Regular buzzes and stats retain the actual player's ID; displayed buzz names include the team. An early buzz penalizes only that player. A wrong answer applies a permanent lockout to every member until the next clue. Daily Doubles resolve the last correct player's team, use the team's score for the wager limit, and assign wagering to its current captain (`DailyDoubleState.playerId`). Captain changes during wagering update this ID and device availability.

Final Jeopardy's legacy `playerId` fields contain **competitor IDs**: team IDs in team mode, player IDs in individual mode. Public contestants and private wager/answer/draft maps therefore have one entry per team. Player submissions resolve their socket-bound player identity to a team and require the current captain. Changing captains preserves submissions and reveal order. Host Final Jeopardy controls use the competitor ID directly; judgment and undo update the shared score and team-level stats. Secrets remain outside the public game state.

### Legacy board migration

Boards saved before multi-round support (a single top-level `categories`/`pointValues` instead of `rounds`) are transparently normalized into a one-round `Board` by `boardStorage.normalizeBoard()` on every read (`getBoard`, `listBoards`, `createBoard`, `updateBoard`), and rewritten in the new shape the next time they're saved. There is no separate migration step or script to run.

### Secrets are kept out of `GameState`

Two things are deliberately **not** in the broadcast `GameState`, to avoid leaking answers or wagers to players before a reveal:

- **Final Jeopardy wagers/answers/drafts** live server-side in a private `Map` inside `backend/src/socket/finalJeopardy.ts` (the `secrets` map), pushed to the host panel only via a separate `fj:host-state` event.
- **The Final Jeopardy countdown timer** (`NodeJS.Timeout`) can't be serialized over Socket.io anyway, so it also lives in that private map.

---

## Storage Layout

```
$DATA_DIR/
├── boards/
│   └── <board-id>.json     # one file per board, see Board type above
└── media/
    └── <uuid>.<ext>        # authenticated uploads, served at /media/<filename>
```

`DATA_DIR` defaults to `./data` and is overridden via the `DATA_DIR` env var (see [SETUP.md](SETUP.md#environment-variables)). There is no database — `boardStorage.ts` reads/writes these JSON files directly, and `listBoards()` parses every file's metadata on each call (fine at the scale of a handful of local boards).

---

## REST API

Base path: `/api`. Board request bodies are JSON (`Content-Type: application/json`); media uploads use multipart form data. The backend defaults to `http://localhost:3001`; use the deployed origin when editing a remote instance.

### Authentication

Board reads/writes and media uploads/deletions require host authentication.
Uploaded media delivery remains public. In standalone mode the `X-Host-Passcode`
request header must match `HOST_PASSCODE` when configured. Invalid credentials
return `401` with `{ "error": "Host authentication required", "authMode": "passcode" }`.
Development permits the shared local account when no passcode is configured;
production requires a passcode or proxy SSO configuration.

Host socket entry points (`host:create` and `host:join`) require the passcode
in their payload in standalone mode. `GET /api/host-auth` checks HTTP authorization
before the frontend sends those events. Per-room host membership gates subsequent
host actions, and ownership checks restrict which rooms can be joined.

With `PROXY_AUTH_TOKEN` configured, the matching `X-Jeopardy-Admin` header plus
verified identity in `X-Auth-Request-User` replaces passcode authorization.
`SSO_ISSUER` namespaces that identity. Missing SSO identity returns a 401 with
`authMode: "sso"`; passcodes cannot bypass it. The protected proxy adds verified
headers after SSO; the public router removes them. See
[Container deployment](docs/containers.md) for routing and trust requirements.

Keep the passcode in a private environment variable or credential store; do not put its value in board JSON, documentation, or committed scripts.

### Boards — `backend/src/routes/boards.ts`

| Method | Path | Body | Response | Notes |
|---|---|---|---|---|
| `GET` | `/api/boards` | — | `BoardSummary[]` | Summaries for owned and shared boards, including `isOwner` and `shared`. |
| `GET` | `/api/boards/:id` | — | `Board` | 404 if not found. Legacy files are normalized to `rounds[]` on the way out (see [Legacy board migration](#legacy-board-migration)). |
| `POST` | `/api/boards` | `Partial<Board>` (accepts either `rounds` or legacy `categories`/`pointValues`) | `201` + `Board` | Missing fields get defaults (one empty round, `[200,400,600,800,1000]` point values). |
| `PUT` | `/api/boards/:id` | `Partial<Board>` | `Board` | Shallow-merges content. A stale `X-Board-Version` header (the last read `updatedAt`) returns 409. |
| `PATCH` | `/api/boards/:id/sharing` | `{ shared: boolean }` | `{ shared: boolean }` | Only the SSO owner can change sharing. |
| `DELETE` | `/api/boards/:id` | — | `204` | Only the owner can delete a board. |

#### Content payloads and updates

Questions use `clue` for the prompt and `response` for the correct answer. The following is a minimal creation payload with one category and one question (a full round normally has more):

```json
{
  "name": "Geography Night",
  "rounds": [
    {
      "id": "be648575-7ec4-441c-8412-bd3053da37fe",
      "name": "Jeopardy!",
      "pointValues": [200],
      "categories": [
        {
          "id": "07dc12fa-c4a4-49b1-a084-90c7d580dbb8",
          "name": "European Capitals",
          "questions": [
            {
              "id": "541bd1a4-956b-48b5-8561-114a87583698",
              "value": 200,
              "clue": "This city is the capital of Denmark.",
              "response": "What is Copenhagen?"
            }
          ]
        }
      ]
    }
  ]
}
```

`POST` generates the board ID and timestamps, but callers must supply IDs for nested rounds, categories, and questions. Generate fresh UUIDs for new items; preserve IDs when editing existing items. Question IDs must be unique across the board. In a normal grid, every category has one question for each entry in its round's `pointValues`, in the same order and with matching `value` fields.

Optional answer fields on both questions and `finalJeopardy` are `responseMediaType` (`image`, `video`, or `youtube`) and `responseMediaUrl`. These are independent of clue media and accompany the correct answer on reveal; text remains optional in practice (use an empty `response` string for a media-only answer). Upload answer files through the same `/api/media/upload` endpoint, then store its `mediaType` and `url` in these answer fields. To remove answer media via JSON, send both fields as `null` (runtime accepts nulls although the TypeScript interfaces use optional fields); when updating a question, include its full containing `rounds` array. Final Jeopardy answer media is added to public game state only when the host reveals the correct response. Existing boards without these optional fields keep their text-only answers.

Optional question fields are `isDailyDouble`, `mediaType` (`image`, `video`, or `youtube`), and `mediaUrl`. Optional top-level `finalJeopardy` contains `category`, `clue`, `response`, and optional `mediaType`, `mediaUrl`, and `timerSeconds`. See the canonical shared types for the complete schema.

Regular questions also accept `openBuzzersAfterAudio: true`. When the clue has audio media, buzzers stay closed until that audio finishes on the board. The default preserves immediate buzzing during music. Optional spoken narration plays first; when both are present, narration completion starts the music without opening buzzers. Playback errors and pauses leave buzzers closed. The host can explicitly skip audio and open buzzers. Answer media never opens buzzers. For Daily Doubles, completion starts the contestant's timer instead of opening buzzers.

The server issues a `clueAudioPlaybackId` for each gated playback. The authenticated board reports `host:clue-audio-ended` with `{ roomCode, questionId, playbackId }` from the audio element's `ended` event. Only the matching active playback can open buzzers and start question timing. Closing/replacing the clue, showing its answer, locking/opening buzzers manually, and ending the game invalidate that playback; duplicate or stale completions have no effect.

`PUT` merges only top-level properties: sending `rounds` replaces the entire rounds array, including all categories and questions. There are no individual category/question endpoints. Fetch the full board, change the intended items, and send the complete modified `rounds` array while preserving unrelated content. Omitted top-level properties are retained; send `"finalJeopardy": null` to remove Final Jeopardy (runtime storage accepts this although the TypeScript interface models only an optional object).

The API has no schema validation or conditional update support (such as `If-Match`). Validate payloads before writing, and avoid concurrent edits: re-read the board before saving and reconcile if `updatedAt` changed. Read it back after saving to verify the intended content persisted. A successful response alone does not prove the board has a playable shape. If a creation request times out, check the board list before retrying to avoid creating duplicates.

### Media — `backend/src/routes/media.ts`

| Method | Path | Body | Response | Notes |
|---|---|---|---|---|
| `POST` | `/api/media/upload` | `multipart/form-data`, field `file` | `{ filename, url, mediaType }` | Accepts JPEG/PNG/GIF/WebP and MP4/WebM/Ogg, 200 MB max. `url` is a relative path (`/media/<filename>`) and requires host access. File signatures are checked before publication. |
| `DELETE` | `/api/media/:filename` | — | `204` | A host can delete only a file they own. |

### Health

| Method | Path | Response |
|---|---|---|
| `GET` | `/api/health` | `{ status: 'ok', timestamp }` |

In production, any other route falls through to the built React app (`frontend`'s build output) for client-side routing.

---

## Real-Time Protocol (Socket.io)

### Rooms

Every socket that's part of a game joins the room named by the **room code** (e.g. `ABC123`). Two extra rooms scope host-only broadcasts:

| Room | Who's in it | Used for |
|---|---|---|
| `<roomCode>` | Everyone in the game (host, board, all players) | `game:state` and other game-wide broadcasts |
| `host:<roomCode>` | The host's own socket | Reserved for host-only events (currently unused directly, kept for future host-specific messages) |
| `hostpanel:<roomCode>` | The host's own socket | Final Jeopardy's private `fj:host-state` / `fj:host-log` events — never sent to players' phones |

### Core Game Events — `backend/src/socket/socketHandler.ts`

Convention: `host:*` and `player:*` (and bare verbs like `buzz`) are **client → server**; everything else is **server → client** unless noted. Most host actions simply mutate `gameManager` state and then re-broadcast `game:state` to the whole room — that pattern isn't repeated per row below.

| Event | Direction | Payload | Effect |
|---|---|---|---|
| `host:create` | → server | `{ boardId }` | Creates a session, generates a room code, joins host to `<room>`, `host:<room>`, `hostpanel:<room>`. Replies `host:created` with `{ roomCode, state }`. |
| `host:join` | → server | `{ roomCode }` | Rejoin as host after a refresh. Replies with `game:state`, or `error` if the room's gone. |
| `player:join` | → server | `{ roomCode, name, color }` | Adds a new player. Replies `player:joined` with the reconnect credential to the caller, then `game:state` to the room. |
| `host:add-player` | → server | `{ roomCode, name, color }` | Host adds a player who has no phone of their own (see [Daily Double](#daily-double) for why this matters). |
| `host:buzz-player` | → server (ack) | `{ roomCode, playerId }` | Host-only test buzz for a player in this room. Uses the same rate limit, game-manager buzz logic, broadcasts, and collection timer as phone buzzes. Ack: `{ ok, outcome?, error? }`; outcome is `won`, `early`, `locked-out`, `recorded`, or `ignored`. Does not bind the host socket to the player or mark a wagering device as connected. |
| `player:rejoin` | → server | `{ roomCode, playerId, reconnectToken }` | Restores a player session using the private credential returned on join. The credential expires when the host removes the player or the room closes. |
| `buzz` | → server | — | Records a buzz for the calling socket's player. Rate-limited server-side to ~10 presses/sec per socket. Outcome depends on state — see [Buzzer](#buzzer) below. `won` broadcasts `buzz:winner` + `game:state`; `early`/`locked-out` reply `buzz:locked-out` to the caller (and push a stats-only `game:state` to the host panel); `ignored` replies `buzz:too-late`. |
| `host:enable-buzzer` | → server | `{ roomCode }` | Opens the buzzer. Broadcasts `buzzer:open`. |
| `host:reset-buzzer` | → server | `{ roomCode }` | Re-opens the buzzer after a wrong answer, clearing the previous winner. Broadcasts `buzzer:open`. |
| `host:lock-buzzer` | → server | `{ roomCode }` | Closes the buzzer without a winner selected. Broadcasts `buzzer:locked`. |
| `host:set-lockout` | → server | `{ roomCode, ms }` | Sets the early-buzz lockout duration (`0`, `250`, `500`, or `1000`); invalid values are ignored. |
| `host:open-question` | → server | `{ roomCode, questionId, isDailyDouble, boardHighValue? }` | Sets the active question and clears any buzz lockouts left over from the previous one. If `isDailyDouble`, also kicks off the Daily Double wager flow (see below). |
| `host:dd-pick-player` | → server | `{ roomCode, playerId }` | Manual contestant pick when no player has a tracked "last correct" (see [Daily Double](#daily-double)). |
| `host:dd-override-wager` | → server (ack) | `{ roomCode, amount }` | Host sets/corrects the Daily Double wager. Ack: `{ ok, error? }`. |
| `dd:wager` | → server (ack) | `{ amount }` | Player submits their own Daily Double wager. Ack: `{ ok, error? }`. |
| `host:reveal-dd` | → server | `{ roomCode }` | Reveals the Daily Double clue after the wager is locked and the splash has played. |
| `host:show-response` | → server | `{ roomCode }` | Reveals the answer on the board view. |
| `host:close-question` | → server | `{ roomCode }` | Marks the active question answered and clears per-question state. If this closed the last clue of the last round and the board has no Final Jeopardy, also ends the game (see [Phase / end-game](#phase--end-game)). |
| `host:score` | → server | `{ roomCode, playerId, delta, outcome?, isDailyDouble? }` | Applies a score delta (to the team in team mode; manual adjustments also accept team IDs). Optional ack: `{ ok, error? }`. If `outcome` is given, also updates that player's stats and, for a non-Daily-Double correct answer, records them as `lastCorrectPlayerId` (who gets offered the next Daily Double). Broadcasts `score:result`. |
| `host:set-score` | → server | `{ roomCode, playerId, score }` | Absolute score override (manual correction). In team mode, resolves a player ID or team ID to the shared team score. |
| `host:remove-player` | → server | `{ roomCode, playerId }` | Removes a player from the session. |
| `host:start` | → server (ack) | `{ roomCode }` | Validates team setup and moves `phase` from `lobby` to `playing`. Ack: `{ ok, error? }`. |
| `host:set-mode` | → server (ack) | `{ roomCode, mode }` | Lobby only: `individual` or `teams`. |
| `host:save-team` | → server (ack) | `{ roomCode, id?, name, color }` | Lobby only: create a team or update its name/color. |
| `host:remove-team` | → server (ack) | `{ roomCode, teamId }` | Lobby only: remove a team and unassign its members. |
| `host:assign-team` | → server (ack) | `{ roomCode, playerId, teamId }` | Lobby only: assign a member; `teamId: null` unassigns them. |
| `host:auto-assign-teams` | → server (ack) | `{ roomCode }` | Lobby and team mode only: shuffle all players into existing teams with sizes differing by at most one and select captains. Requires at least two teams and at least as many players as teams; replaces prior assignments. Ack: `{ ok, error? }`. |
| `host:set-captain` | → server (ack) | `{ roomCode, teamId, playerId }` | Choose a member as captain between clues or during wagering/Final Jeopardy. |
| `host:next-round` | → server (ack) | `{ roomCode }` | Advances `currentRoundIndex`, carrying players/scores/stats/`lastCorrectPlayerId` forward and clearing per-question/buzzer/lockout state. Rejects (ack `{ ok: false, error }`) if a question/Daily-Double/Final-Jeopardy is active, or this is already the last round. Broadcasts `round:changed` then `game:state`. |
| `host:end-game` | → server | `{ roomCode }` | Sets `phase` to `finished` (see [Phase / end-game](#phase--end-game)), tearing down any in-progress Final Jeopardy secrets. Valid at any point, including mid-Final-Jeopardy. |
| `host:resume-game` | → server | `{ roomCode }` | Moves `phase` back to `playing` — undoes an accidental `host:end-game`. |
| `host:end` | → server | `{ roomCode }` | Broadcasts `game:ended`, tears down Final Jeopardy secrets, deletes the session entirely. Irreversible — this is "Close Room" in the host UI, distinct from `host:end-game`. |
| `get:state` | → server | `{ roomCode }` | A joined player or host can request a state resync for their room. The server replies only to the caller. |
| `game:state` | ← server | `GameState` | The full session state. Sent after nearly every mutation — this is the one event every client type listens to. |
| `buzz:winner` | ← server | `{ playerId, playerName, timestamp }` | Broadcast the moment someone wins the buzz. |
| `buzz:too-late` | ← server | — | Sent to a socket whose buzz was `ignored` (no active question, or the game has ended). |
| `buzz:locked-out` | ← server | `{ until }` | Sent to a socket whose buzz was early or still inside its lockout window. `until` is the epoch ms the lockout clears. |
| `round:changed` | ← server | `{ index, name }` | Broadcast after `host:next-round` succeeds; drives the board view's round splash. |
| `buzzer:open` / `buzzer:locked` | ← server | — | Convenience events for sound effects / UI, alongside the `game:state` that carries the same info. |
| `score:result` | ← server | `{ playerId, correct }` | Drives the correct/wrong sound effect. |
| `game:ended` | ← server | — | Tells all clients the host closed the room (`host:end`) — distinct from the game merely being `finished`, which clients read off `game:state.phase` instead. |
| `error` | ← server | `{ message }` | Generic error reply (bad room code, etc.) for events without an ack callback. |
| `disconnect` | (socket.io built-in) | — | Un-tracks the socket from `socketPlayers` but does **not** remove the player from the game, so a phone can reconnect (via `player:rejoin`) without losing its score. |

### Final Jeopardy Events — `backend/src/socket/finalJeopardy.ts`

All host-triggered events below broadcast the updated `FinalPublicState` via the room's regular `game:state` (it's nested at `GameState.finalJeopardy`), plus an `fj:host-log` breadcrumb to the host panel. Player-submitted events use an ack callback instead of a broadcast-only reply.

| Event | Direction | Payload | Effect |
|---|---|---|---|
| `host:fj-start` | → server | `{ roomCode }` | Validates the board has Final Jeopardy configured, snapshots the reveal order (ascending score), auto-locks a $0 wager for any player already at $0, sets stage to `intro`. |
| `host:fj-reveal-category` | → server | `{ roomCode }` | `intro` → `wagering`; reveals the category to all clients. |
| `host:fj-reveal-clue` | → server | `{ roomCode, force? }` | `wagering` → `clue`. Refuses unless every contestant has wagered, unless `force: true` (then missing wagers default to $0). |
| `host:fj-start-timer` | → server | `{ roomCode }` | `clue` → `answering`; sets `deadline` (server timestamp) using the board's `timerSeconds` (default 30s) and schedules an automatic `lockAnswers` ~750ms after it elapses. |
| `host:fj-begin-reveal` | → server | `{ roomCode }` | `locked` → `reveal`, starting at the first (lowest-score) contestant. |
| `host:fj-reveal-step` | → server | `{ roomCode }` | Advances `revealStep`: `name` → `wager` → `answer`. (`answer` → `judged` happens via `host:fj-judge`, not this event.) |
| `host:fj-judge` | → server | `{ roomCode, playerId, correct }` | Applies (or re-applies, idempotently) the score delta for the currently-revealed contestant, records their stats, sets `revealStep: 'judged'`. |
| `host:fj-undo` | → server | `{ roomCode }` | Reverts the last judgment's score delta and stats, moves `revealStep` back to `answer`. Only valid immediately after a judge. |
| `host:fj-next` | → server | `{ roomCode }` | Advances to the next contestant in reveal order (`revealStep` resets to `name`). No-op on the last contestant — the host proceeds via `host:fj-show-response` instead. |
| `host:fj-show-response` | → server | `{ roomCode }` | Reveals the correct response text. |
| `host:fj-scoreboard` | → server | `{ roomCode }` | Final stage: shows the podium/stats scoreboard. |
| `host:fj-exit` | → server | `{ roomCode }` | Clears Final Jeopardy secrets and public state (e.g. after the game ends). |
| `host:fj-set-for-player` | → server | `{ roomCode, playerId, wager?, answer? }` | Host enters a wager and/or answer on behalf of a player with no phone. |
| `fj:wager` | → server (ack) | `{ amount }` | Player submits their wager during `wagering`. Validated against `0 ≤ amount ≤ maxWager` and integer-only. |
| `fj:draft` | → server (ack) | `{ text }` | Live-syncs the player's in-progress answer to the host panel (`fj:host-state`) without locking it in. |
| `fj:answer` | → server (ack) | `{ text }` | Locks in the player's final answer. |
| `fj:host-state` | ← server | `{ wagers, answers, drafts }` (keyed by `playerId`) | **Host panel only** (`hostpanel:<room>`). The one place secret wager/answer/draft data is ever sent over the wire. |
| `fj:host-log` | ← server | `{ msg, ts }` | **Host panel only.** Human-readable breadcrumb trail of Final Jeopardy actions, shown in the host's log. |

---

## State Machines

### Buzzer

```
idle ──host:enable-buzzer──► open ──buzz (first in, not locked out)──► locked ──host:close-question──► idle
                               │                                                          ▲
                               └───────────────────host:reset-buzzer─────────────────────┘
```

`gameManager.recordBuzz` checks and flips state in one synchronous step, so ties are impossible. It returns one of four outcomes, checked in this order:

1. **`ignored`** — no active question, or the game has ended (`phase === 'finished'`). No penalty; this is what makes buzzing between clues harmless.
2. **`early`** — the buzzer is `idle` or `locked` (i.e. not yet open) and a question is active. If `settings.lockoutMs > 0`, sets `buzzLockouts[playerId] = now + lockoutMs` (re-arming any existing lockout) and increments `stats.earlyBuzzes`.
3. **`locked-out`** — the buzzer is `open`, but this player is still inside a lockout window from an earlier early press. Doesn't re-arm further.
4. **`won`** — the buzzer is `open` and this player isn't locked out. Flips `buzzerState` to `locked`, as before.

`buzzLockouts` is keyed by `playerId` (not socket id), so a lockout survives a reconnect. It's cleared only in `openQuestion` and `closeQuestion` — `enableBuzzer`/`resetBuzzer` deliberately leave it alone, since a press in the final `lockoutMs` before the buzzer opens still has to count as early.

The lockout duration lives in `GameState.settings.lockoutMs` (default `250`, one of `0/250/500/1000`), set via `host:set-lockout` and changeable mid-game.

### Daily Double

```
(no lastCorrectPlayerId) ──► picking ──host:dd-pick-player──► wagering ──► ready
        │
(has lastCorrectPlayerId) ──────────────────────────────────► wagering ──► ready
```

- `wagering → ready` happens via `dd:wager` (player, if they have a device) or `host:dd-override-wager` (host).
- The host's override field is normally disabled until the assigned player has submitted their own wager — the one exception is a player added via `host:add-player` (`hasDevice: false`), whose *only* path to a wager is the host override.
- `maxWager` is `max(player's current score, board's highest point value)`, floored at $0, per standard Jeopardy rules.

### Final Jeopardy (`FinalStage`)

```
intro ──reveal-category──► wagering ──reveal-clue──► clue ──start-timer──► answering
                                                                                │
                                                                    (timer expires / all answered)
                                                                                ▼
final ◄──scoreboard── response ◄──show-response── reveal ◄──begin-reveal── locked
```

Within `reveal`, each contestant (lowest score first) steps through `revealStep`: `name → wager → answer → judged`, with `host:fj-undo` allowed to rewind `judged → answer` before `host:fj-next` moves to the following contestant.

### Rounds

```
round 0 ──host:next-round──► round 1 ──host:next-round──► round 2 ──► ...
```

`GameState.currentRoundIndex` tracks which of `board.rounds` is live. `gameManager.advanceRound` rejects the transition (via the `host:next-round` ack) if a question, Daily Double, or Final Jeopardy is currently active, or if the board is already on its last round — otherwise it increments the index and clears per-question/buzzer/lockout state, while leaving players, scores, stats, and `lastCorrectPlayerId` untouched. A round is "complete" (`isRoundComplete`) when every question id in `rounds[currentRoundIndex]` appears in `answeredQuestions` — this is what the host UI uses to highlight "Next Round" and what `host:close-question` uses for the auto-end check below.

> **Keep in sync:** `isRoundComplete`/`countRoundQuestions` are implemented twice — once server-side in `boardStorage.ts` (used for the auto-end check) and once client-side in `frontend/src/utils/rounds.ts` (used to render round-progress UI without waiting on a round trip). There's no shared package between the two workspaces, so a change to the completion rule has to be made in both places.

### Phase / end-game

```
lobby ──host:start──► playing ──host:end-game (or auto-end)──► finished ──host:resume-game──► playing
                          │                                                                      
                          └───────────────────────host:end (Close Room, any phase)──► session deleted
```

`phase` starts at `lobby`. Clicking **Start game**, opening the first clue, or starting Final Jeopardy validates setup and moves the session to `playing`. `host:close-question` checks, after closing, whether the just-completed round was the board's *last* round and is now complete:

- **Not the last round** — nothing happens server-side; the client-side "round complete" state just enables the host's "Next Round" button.
- **Last round, board has Final Jeopardy** — nothing happens server-side either; the host panel prompts "Start Final Jeopardy" or "End Game" instead.
- **Last round, no Final Jeopardy configured** — the server calls `endGame` itself, setting `phase: 'finished'` and broadcasting the update; every client (host, board, each phone) switches to the shared `Leaderboard` the moment they receive it.

`endGame`/`resumeGame` (via `host:end-game`/`host:resume-game`) let the host do the same thing manually at any time, including mid-Final-Jeopardy (which also tears down the FJ secrets). This is distinct from `host:end`, which deletes the session outright ("Close Room" in the UI) and is irreversible.


## SSO account ownership

In proxy mode, host authentication requires `X-Jeopardy-Admin` matching
`PROXY_AUTH_TOKEN`, a verified stable subject in `X-Auth-Request-User`, and
`SSO_ISSUER`. The owner ID is `JSON.stringify([issuer, subject])`. Optional
`X-Auth-Request-Preferred-Username` and `X-Auth-Request-Email` are display fields.
The proxy must strip client identity headers before adding verified values.
Standalone passcode/development mode uses owner `local`.

All `/api/boards` operations require host authentication. Boards are private by
default. An SSO owner can share a board with all signed-in hosts, who can then
find, read, and edit it. Inaccessible board IDs return 404. Creation sets
ownership server-side, and only the owner can change sharing or delete the board.
Legacy boards without `ownerId` belong to the local account in standalone mode.
The first authenticated SSO host automatically claims all legacy/unowned boards
and uploads before a protected request proceeds. `storage/legacyOwnership.ts`
reserves the first owner atomically in `DATA_DIR/legacy-ownership.json`, serializes
concurrent requests, and persists completion. Failed/interrupted claims retry for
the recorded owner, preserving already-owned SSO resources. Public/player traffic
never triggers claiming.

`GET /api/host-auth` returns `{ ok, user: { id, name, email?, sso }, games }`,
where `games` contains only owned `{ roomCode, boardId, phase }` summaries.
Responses containing account/board data use `Cache-Control: no-store`.
`host:create` checks board access before creating or resuming; `host:join`
checks room ownership before granting host socket membership. Room ownership is
kept outside broadcast game state. Rooms remain ephemeral and single-process.
Uploads record deletion ownership under `DATA_DIR/media-owners`; media delivery
remains public. Board backup exports require board access and omit ownership and
sharing metadata. Backup imports create a private board and assign both the board
and its restored uploads to the importing account. See `docs/containers.md` for proxy setup and legacy migration.
