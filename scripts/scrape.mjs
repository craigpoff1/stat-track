// Fetch the season schedule, then any final games we don't have (or whose score changed).
//   node scripts/scrape.mjs            incremental
//   node scripts/scrape.mjs --all      re-fetch every final game
//   node scripts/scrape.mjs --recent=3 also re-fetch games played in the last 3 days (catches stat corrections)
import fs from 'node:fs/promises';
import path from 'node:path';
import { config, scheduleIcsUrl, gameUrl } from './config.mjs';
import { parseSchedule, parseGame, dropsPlayerDetail, divisionTeams } from './parse.mjs';
import { inferFromPage } from './recap.mjs';

const DATA = path.resolve(config.dataDir); // per division (DIVISION=<slug>, see config.mjs)
const GAMES = path.join(DATA, 'games');
const DELAY_MS = 800; // be polite to the league site
const UA = 'stat-track/1.0 (parent-run stats page; https://github.com/craigpoff1/stat-track)';
const RECENT_REFETCH_HOURS = 12; // re-check recent games for stat corrections at most this often

const args = process.argv.slice(2);
const refetchAll = args.includes('--all');
const recentDays = Number((args.find((a) => a.startsWith('--recent=')) || '--recent=2').split('=')[1]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (err) {
      if (attempt >= 3) throw new Error(`${url}: ${err.message}`);
      await sleep(2000 * attempt);
    }
  }
}

async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return null; }
}

await fs.mkdir(GAMES, { recursive: true });

// Team name -> id from the sheets we already have. HSL pages stopped carrying player links (the only
// place team ids appeared) in Nov 2026, so team-only pages are matched to a team by its exact name. A team with no
// saved sheet in this division is looked up in the page's own division menu (divisionTeams).
const teamIdByName = {};
const rosters = {}; // teamId -> Map(playerId -> { playerId, name, number }), from the same sheets
for (const f of await fs.readdir(GAMES)) {
  const g = f.endsWith('.json') ? await readJson(path.join(GAMES, f)) : null;
  for (const s of ['home', 'away']) if (g?.[s]?.name && g[s].teamId && !String(g[s].teamId).startsWith('n:')) teamIdByName[g[s].name] = g[s].teamId;
  for (const r of [...(g?.skaters || []), ...(g?.goalies || [])]) if (r.playerId && r.teamId) (rosters[r.teamId] ??= new Map()).set(r.playerId, { playerId: r.playerId, name: r.name, number: r.number });
}

const schedule = parseSchedule(await get(scheduleIcsUrl()), config.divisionName);
if (!schedule.length) throw new Error('Schedule came back empty — did the calendar URL or format change?');
await fs.writeFile(path.join(DATA, 'schedule.json'), JSON.stringify(schedule, null, 1));
console.log(`schedule: ${schedule.length} games, ${schedule.filter((g) => g.final).length} final`);

const cutoff = new Date(Date.now() - recentDays * 864e5).toISOString().slice(0, 10);
const failuresFile = path.join(DATA, 'failures.json');
const failures = (await readJson(failuresFile)) || {}; // id -> { firstSeen, lastError }
let fetched = 0, failed = 0, structural = 0;
for (const g of schedule.filter((g) => g.final)) {
  const file = path.join(GAMES, `${g.id}.json`);
  const have = await readJson(file);
  const recentAndDue = g.start.slice(0, 10) >= cutoff
    && (!have?.fetchedAt || Date.now() - Date.parse(have.fetchedAt) > RECENT_REFETCH_HOURS * 36e5);
  const stale = !have
    || have.home.score !== g.homeScore || have.away.score !== g.awayScore
    || recentAndDue
    || (config.primary && have.teamOnly && !have.inferred); // saved before recaps were read
  if (!refetchAll && !stale) continue;
  try {
    const html = await get(gameUrl(g.id));
    const game = parseGame(html, g.id, { ...config, teamIdByName: { ...divisionTeams(html, config.divisionId), ...teamIdByName } });
    // The page must be the game the calendar says it is (teams matched by exact name).
    if (game.home.name !== g.home || game.away.name !== g.away) throw new Error(`page shows ${game.home.name} vs ${game.away.name}, calendar says ${g.home} vs ${g.away}`);
    // A page that isn't the team-only format must still have a box score (catches partial strips).
    if (!game.teamOnly && !game.skaters.length) throw new Error('no box score found on page');
    if (dropsPlayerDetail(have, game)) {
      // Our saved copy has player detail the league no longer shows: keep it. If the calendar has
      // since corrected the score, record that rather than letting standings drift silently.
      const scoreMoved = have.home.score !== g.homeScore || have.away.score !== g.awayScore;
      if (scoreMoved) {
        failures[g.id] = { firstSeen: failures[g.id]?.firstSeen || new Date().toISOString(), lastError: `calendar score ${g.homeScore}-${g.awayScore} differs from the saved sheet (${have.home.score}-${have.away.score}); kept the saved box score` };
        console.error(`  ${g.id} kept saved box score, but the calendar score changed to ${g.homeScore}-${g.awayScore}`);
      } else {
        delete failures[g.id];
        console.log(`  ${g.id} kept saved box score (the league page no longer has it)`);
      }
      await sleep(DELAY_MS);
      continue;
    }
    // Only games the league no longer publishes player stats for. Official sheets are never touched.
    if (config.primary && game.teamOnly) game.inferred = inferFromPage(html, game, rosters, have);
    game.start = g.start;
    game.gameNumber = g.gameNumber;
    game.fetchedAt = new Date().toISOString();
    await fs.writeFile(file, JSON.stringify(game, null, 1));
    delete failures[g.id];
    fetched++;
    if (game.inferred) console.log(`  ${g.id} recap: ${game.inferred.goals.length + game.inferred.untimed.length} of ${game.home.score + game.away.score} goals credited${game.inferred.rejected ? ` (${game.inferred.rejected})` : ''}`);
    const w = game.warnings.length ? `  ⚠ ${game.warnings.join('; ')}` : '';
    console.log(`  ${g.id} ${game.home.name} ${game.home.score}-${game.away.score} ${game.away.name}${w}`);
  } catch (err) {
    failed++;
    if (/structure not recognized/.test(err.message)) structural++;
    failures[g.id] = { firstSeen: failures[g.id]?.firstSeen || new Date().toISOString(), lastError: err.message };
    console.error(`  ${g.id} FAILED: ${err.message}`);
  }
  await sleep(DELAY_MS);
}
await fs.writeFile(failuresFile, JSON.stringify(failures, null, 1));
console.log(`fetched ${fetched} game(s)${failed ? `, ${failed} failed` : ''}`);
// One odd game (forfeit, late game sheet) is recorded and shown on the site as score-only.
// Fail the run — and skip the deploy, keeping the last good site — only when the league
// site itself looks changed.
if (structural >= 2 || (failed >= 3 && !fetched)) {
  console.error('Multiple games failed to parse — the league site layout may have changed.');
  process.exitCode = 1;
}
