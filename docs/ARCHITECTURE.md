# Retain architecture

## From the agent's tap to the final board

```mermaid
flowchart TD
  S["Save tally"] --> P["Preview personal totals"]
  S --> A["Vercel workspace API"]
  A --> V["Verify session and expected agent"]
  V --> R{"Existing retry receipt?"}
  R -->|Yes| D["Return confirmed day"]
  R -->|No| W["Update day, groups and receipt"]
  W --> G{"Admitted to a live game?"}
  G -->|Yes| C["Credit the player"]
  C --> D
  G -->|No| D
  C -.-> N["Signal the team"]
  N --> F["Read a shared team frame"]
  D --> P
```

The browser sends same-origin requests with an HttpOnly session cookie and the expected user ID. The server validates the action, origin, payload and role as applicable. It calls fixed Supabase RPCs with structured parameters. Tally session verification, daily totals, receipt and game credit share one database transaction. The dashboard can preview the draft immediately. A successful response supplies the confirmed day. A failure restores the last confirmed totals and preserves the retry token while the form is open. Refreshing reads confirmed history from Supabase.

An eligible entry can advance the current game only if its report date is today in Eastern time and the database admits its score before the round closes. Signaling coalesces score changes for a game in the same server second. Each browser groups refresh signals over one second and asks the API for its authorized view. An idle or disconnected client can catch up on refresh. A client seeing a round end requests its final frame by game ID. Finalization waits for admitted writes and moves, so players and the supervisor receive the same official standings even if their screens refresh at different times.

## Database relationships

```mermaid
erDiagram
  USERS ||--o{ SESSIONS : has
  USERS ||--o| TEAMS : supervises
  USERS ||--o{ USERS : supervises
  USERS ||--o{ TALLY_DAYS : logs
  TALLY_DAYS ||--o{ TALLY_GROUPS : contains
  TALLY_DAYS ||--o| LATEST_TALLY : locates
  USERS ||--o{ TALLY_RECEIPTS : owns
  TEAMS ||--o{ BINGO_GAMES : schedules
  BINGO_GAMES ||--o{ BINGO_SCORES : credits
  USERS ||--o{ BINGO_SCORES : earns
  BINGO_GAMES ||--o| TEAM_BOARD_FRAMES : snapshots
  TEAMS ||--o{ TEAM_BOARD_FRAMES : scopes
```

The SQL schema also stores game grants, sign-up and password-change requests, one-use reset digests, authentication rate limits and aggregate daily technical measurements. The private frame contains the server's game state. The API projects leaders and the requesting player's view. Only the supervisor receives the full standings. Roster changes clear cached team frames. The schema guide covers privileges, foreign keys, credential handling and deletion behavior. [Database schema](SCHEMA.md)

## Workspace API

The HTTP entry point is `/api/workspace`. Named GET actions use the `action` query parameter. POST actions identify themselves in the JSON body. Ordinary authenticated reads verify the session before calling their business RPC. The tally uses a combined RPC. Technical measurements flush after the response.

| Method | Action | Result or database operation |
| --- | --- | --- |
| GET | No action | Session identity or null via `auth_session`. |
| POST | `signup`, `login`, `logout` | Request sign-up, verify a salted password hash and issue a session, or revoke the session. |
| POST | `requestPasswordChange`, `completePasswordChange` | Request admin review or redeem an approved single-use reset code. |
| GET | `state` | `workspace_tally_state` returns the caller’s days, grouped history and assigned goals. |
| POST | `tally` | `workspace_session_tally` authenticates and applies the day, grouped contribution and retry ID. |
| GET | `lastCall` | Returns the date and revision for the signed-in agent’s latest submission, or null for ambiguous grouped history. |
| POST | `addGroupAccount` | Increments a selected existing group, including a matching partner for a wash. Retries reuse the same receipt. |
| POST | `moveLastCall` | Reads the latest contribution, computes both date totals and verifies the revision under the agent lock before moving it. |
| POST | `correctCall`, `editDay` | Atomically correct a contribution or replace a day after checking the expected original values. A same-day service correction may set `preserveSales` to keep all three daily sales counters while replacing the call’s account outcomes. Moving or removing a call requires the original sales contribution. |
| POST | `goal` | Compatibility endpoint. Personal goal changes are restricted. |
| GET | `teamContext`, `teamReport` | Role and roster, or the supervisor's combined team report. |
| POST | `agentState`, `teamGoals` | Read an assigned agent’s report or apply the configured metrics to the selected roster. |
| GET | `adminPerformance`, `adminStats`, `adminAccounts` | Activity charts, compatibility summary, or account directory and requests. |
| POST | `adminCreateAccount`, `adminReviewSignup`, `adminReviewPasswordChange` | Create an approved account or resolve a pending request. |
| POST | `adminAssignAccount`, `adminSaveTeamDetails` | Apply role, assignment, team name, supervisor and roster changes with stale-edit checks. |
| POST | `adminSaveTeam`, `adminAddTeamMembers` | Compatibility team creation, rename and membership entry points. |
| POST | `adminDeleteTeam`, `adminDeleteAccount` | Confirm target identity and expected roster before permanent deletion. |
| GET | `gameLibrary` | Admin grants or the supervisor’s enabled games. |
| POST | `arcadeAccess`, `arcadeLaunch`, `gameSchedule` | Change a grant or schedule a team round. The last action supports the original Bingo interface. |
| GET | `arcadeState`, `gameState` | Project the authorized team frame or serve the original Bingo view. `arcadeState` accepts an optional `finishedGame` ID for a round that has ended. |
| POST | `arcadeMove` | Read current authoritative state, validate the choice and commit at the expected revision. |

The route definitions and request validation are in the [workspace handler](../server/workspace-handler.js). The [reporting model](../dist/model.js), [aggregate tally math](../dist/tally.js), [game rules](../dist/game-rules.js) and [arcade engine](../server/arcade-engine.js) define the calculations. The [README](../README.md) describes the eleven metrics, wash treatment, team roles and game catalog. The [capacity report](PERFORMANCE.md) explains measured burst behavior.
