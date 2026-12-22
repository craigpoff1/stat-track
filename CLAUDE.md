# CLAUDE.md — stat-track

Briefing for Claude sessions working on this repo. Read README.md for the product/architecture
overview; this file is the working knowledge: conventions, decisions, and traps.

## Who / what
- Owner: Craig (parent; product background, not a line-by-line coder). Son Elias plays for
  **Stars Hockey Academy** (HSL 2019 Major, team id `402384`). The coach and team parents use the site.
- Site: https://craigpoff1.github.io/stat-track/ — password-protected (`SITE_PASSWORD` secret).
- Repo: github.com/craigpoff1/stat-track (public). Deploys from `main` via `.github/workflows/update.yml`.

## Workflow rules
- **The bot commits `data/`** on every run (push, manual, /update) ("Update game data"). Always `git pull --rebase` before pushing;
  commit first if you have changes (`pull --rebase` refuses with a dirty tree). Never force-push.
- If a rebase conflicts on a `data/` file, regenerate it (`node scripts/events.mjs` / `scrape.mjs`)
  rather than hand-merging JSON.
- Pushing to `main` with changes under `site/`, `scripts/`, `test/` or the workflow triggers a deploy.
  Watch it: `gh run watch $(gh run list --branch main --event push --limit 1 --json databaseId -q '.[0].databaseId')`.
- Run `npm test` before pushing. Other Claude sessions may push to `main` too — rebase, don't clobber.
- Owner-facing changes ship the same session; explain what changed in plain language.

## Code map (site/app.js — one IIFE, hash router)
- **Views** return HTML strings; DOM work after render goes in `after(() => …)` hooks.
- Helpers: `panel()`, `sortable()` (FLIP-animated sortable tables), `mount()` (resize-aware SVG
  charts), `gameCards()`, `weekendGroups()`, `leaderRows()`, `hero()`, `tn()`/`teamLink()`/`logo()`.
- **Escaping:** everything scraped goes through `esc()`. Tooltips must use `tip(title, body)` — it
  double-escapes (attribute + innerHTML). Never write `data-tip="…"` by hand.
- **Data:** `S` = decrypted stats.json. `teamById` also holds tournament teams (`eventId`, `href`) and
  external-league teams (`ext`, e.g. `hpl:148550`). `gameById` holds league + tournament games.
- **Datasets:** the "Include tournament games" toggle must change *every* stat/insight, so read
  through `D()`: `D().games`, `D().players`, `D().skaters`, `D().playerOf(id)`, `D().goalies`,
  `D().goalieOf(id)`, `D().finalsOf(teamId)` (results lists), and `D().teamOf(team)` for team totals
  incl. W-L-T, home/away, `results`, streak (ranks/averages via `S.teams.map(D().teamOf)`). Standings follow it
  too: `divRows()`/`divOf(id)` re-rank on records incl. tournaments (with a "not official" note) and team
  pages/scouting take rank + points from there. Only weekend recaps and firsts stay league-only. Tournament goalie totals are built
  server-side (`goaliesInclTournaments`, same sheet checks) because goalie validation lives in build.
- Team/league separation: Team section = selected team only; League tabs = league-wide; Tournaments =
  its own section. Ask before mixing.

## 2018 Major gallery (site/2018/)
- Simple companion page: standings, scoring leaders + goalies for HSL **2018 Major (division 32765)** and
  **2018 Minor (division 32764**, listed on HSL as plain "2018"), behind a Major / Minor switch (`#major` /
  `#minor` deep links; team filter remembered per division). Own small `site/2018/gallery.js`, shares
  `style.css`. Linked subtly from the main footer ("2018 Major & Minor stats").
- `scripts/config.mjs` has `divisions`; `DIVISION=2018 node scripts/scrape.mjs|build.mjs` uses
  `data/divisions/2018/` → `site/2018/data/`; `DIVISION=2018minor` uses `data/divisions/2018minor/` →
  `site/2018/data/minor/`. Minor's 55-minute game length is assumed (same as Major) — confirm from goalie notes. Secondary divisions skip tournaments/identity.
- Four teams swapped divisions mid-season (late Nov 2026, ids unchanged): YYC Jays + Northern Hockey Club Minor → Major, North Stars
  Hockey Academy + O2 Grizzlies Major → Minor. `divisionTeams()` reads new teams' ids from the page menu. Each division's table counts
  only games played in that division, so these four appear in both with partial records
  and a "Moved" note (`scripts/moves.mjs` finds them by team id; owner kept the records split, 2026-12-22).
- Same `SITE_PASSWORD` + salt, so the key a device saved on the main site decrypts it; no own gate
  (locked visitors are sent to the main site). CI steps for 2018 are non-fatal by design.

## Build (scripts/build.mjs)
- HSL aggregation → standings, players, goalies (validated by `checkGoalieSheet`, shared with events),
  then events (per-event teams/games/players, ids namespaced `"<event>:<id>"`), team links (roster
  overlap ≥60%, name fallback), player identity (exact name, else # + last name; unresolved →
  `identityReview`, confirmed in `identity.config.mjs`), then encryption.
- No `SITE_PASSWORD` locally → plain `site/data/stats.json`; CI without it fails on purpose.
- `parseGame(…, { lenientTeamIds: true })` only for tournament sheets; HSL stays strict so a league
  layout change fails the run instead of publishing hollow data.

## Traps we've hit (read these)
- **Shell heredocs mangle backslashes** on this Windows/Git Bash setup: `\d`, `\b`, `\n` inside
  `node - <<'EOF'` patch scripts arrive wrong (even with a quoted delimiter; `\b` became a literal
  backspace once). For any edit containing regex or escapes, use the Edit tool, or build the
  character with `String.fromCharCode(92)`. After patching, `node --check` and grep for `$'\b'`.
- **The Claude Browser pane is usually hidden**: `requestAnimationFrame` doesn't fire, CSS
  transitions freeze, screenshots come back stale or cropped. Verify with DOM measurements
  (`getBoundingClientRect`, scrollWidth checks at 375px) instead of screenshots; to test animations,
  temporarily replace `requestAnimationFrame` with a `setTimeout` shim in the page.
- Local preview: `.claude/launch.json` defines `site` (python http.server on 8765, serves `site/`).
  After edits, `fetch('app.js',{cache:'reload'})` then reload, or the browser keeps the old file.
- GitHub scheduled runs can start hours late; `gh workflow run update.yml` for an immediate update.
- RAMP tournament calendars keep placeholder names ("Seed 1 vs Seed 4") after games are played —
  real teams come from the game sheets; `events.mjs` remembers which games were playoffs.
- Kreezee (HPL) roster API returns contact/birthday/address fields — the adapter whitelists
  name/number/goalie only. Never widen that.

## Decisions log (owner)
- Primetime theme; dark; jersey colours: home **white**, away **Stars green #006847**.
- Team-level and individual PIM/goalie stats shown (site is password-gated).
- Goalie validation rules: GA must equal opponent score; shots ±25%/3 of shots table; blank minutes
  for a lone goalie = full game; minutes over game length count as entered (flagged); under = excluded.
- **Player stats have two periods** (owner, 2026-12-19): *confident* = official box scores (through Oct 18), *inferred* =
  goals/assists read from the league's recaps, **only** for games after box scores stopped (2019 Major only). "Directional" is fine.
  `scripts/recap.mjs` credits a claim only if the player is on that team's saved roster and the goal exists in the timeline on that
  side; recaps whose score doesn't match are rejected (2020471 describes another game). Measured against official sheets: 93% of
  credited goals right on 2019 (tuned on it), 96% on 2018 Major and 93% on 2018 Minor (both held out), covering ~64-74% of goals. Saved as `game.inferred`, built
  into `player.inferred` and `meta.playerStatPeriods`. Player goals/assists/points show **combined** totals by
  default (owner, 2026-12-19), done only in `withInferred()` in app.js; `p.off` is the official part, the split stays visible and
  "Show official only" switches it off. The build never merges them; GP, P/GP, logs, streaks and firsts stay official. No PIM or goalie stats: recaps name too few.
- Rolling windows are "last 4 games" (≈ one showcase weekend). Standings keep "L5".
- **HSL stopped publishing player names (mid-Nov 2026)**, old pages included (hslstats.com scraped the same source and froze too). Game pages keep scores + shots by period and a goal/penalty timeline (goals untitled, penalties "Bench Penalty"). `parseGame(..., { teamIdByName })` parses these as **team-only** games (`teamOnly: true`): team ids by exact name from saved games, no player ever credited, strict (timeline must add up, named cards = layout change → throw). `dropsPlayerDetail()` keeps saved box scores per side; never weaken it (`--all` would otherwise wipe Sept–Oct player stats). Player stats frozen at `meta.playerStatsThrough` (Oct 18) with a site note. Scheduled pulls removed 2026-11-16; run manually or `/update`.
- Tournaments: owner names events; "Include tournament games" toggle **off by default everywhere**,
  changes every record/stat/insight incl. standings (flagged "not official") except weekend recaps and firsts (ⓘ explains);
  Stars' tournaments shown as a separate team-page section.
- Weekend recap tone rules: first name + last initial, opponents by team only, no negative framing,
  goalies thanked never graded, no penalties by name, every scorer + goalies mentioned.

## Backlog
See `docs/ideas.md` → "Status" for what's built and what's queued.
