// Aggregate data/games/*.json + data/schedule.json into site/data/stats.json.
import fs from 'node:fs/promises';
import path from 'node:path';
import { config, divisions } from './config.mjs';
import { findMoves } from './moves.mjs';
import { encryptJson } from './crypto.mjs';
import { events as eventsConfig, externalLeagues } from './events.config.mjs';
import { playerLinks } from './identity.config.mjs';

// per division (DIVISION=<slug>, see config.mjs); tournaments/identity only for the main site
const DATA = path.resolve(config.dataDir);
const OUT = path.resolve(config.outDir);
const eventsList = config.primary ? eventsConfig : [];
const leagueSources = config.primary ? externalLeagues : [];

const schedule = JSON.parse(await fs.readFile(path.join(DATA, 'schedule.json'), 'utf8'));
const games = [];
for (const f of await fs.readdir(path.join(DATA, 'games'))) {
  if (f.endsWith('.json')) games.push(JSON.parse(await fs.readFile(path.join(DATA, 'games', f), 'utf8')));
}
games.sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));

const regSec = config.regulationMinutes * 60;
const other = (side) => (side === 'home' ? 'away' : 'home');
// Penalties that give the other team a power play (misconducts don't).
const isPowerPlayPenalty = (e) => e.minutes != null && e.minutes > 0 && e.minutes <= 5;

// ---------------------------------------------------------------- teams
const teams = new Map();
const teamIdByName = new Map();
function team(id, name, logo) {
  if (!teams.has(id)) {
    teams.set(id, {
      id, name, logo: logo || null,
      gp: 0, w: 0, l: 0, t: 0, pts: 0, gf: 0, ga: 0, pim: 0,
      home: { w: 0, l: 0, t: 0 }, away: { w: 0, l: 0, t: 0 },
      ppg: 0, ppo: 0, ppga: 0, tsh: 0, shg: 0, shga: 0,
      sf: 0, sa: 0,
      svShots: 0, svGa: 0, // shots/GA from games that have a Shots table, for team save %
      gfByPeriod: {}, gaByPeriod: {},
      results: [], // 'W' | 'L' | 'T', chronological
    });
    teamIdByName.set(name, id);
  }
  const t = teams.get(id);
  if (logo && !t.logo) t.logo = logo;
  return t;
}

// ---------------------------------------------------------------- players
const players = new Map();
function player(row, teamId, teamName) {
  if (!players.has(row.playerId)) {
    players.set(row.playerId, {
      id: row.playerId, name: row.name, number: row.number, teamId, team: teamName,
      gp: 0, g: 0, a: 0, pts: 0, pim: 0,
      ppg: 0, ppa: 0, shg: 0, sha: 0, gwg: 0, firstGoals: 0,
      isGoalie: false, goalieGames: 0,
      log: [],
    });
  }
  const p = players.get(row.playerId);
  p.number = row.number || p.number; // keep most recent
  p.teamId = teamId; p.team = teamName;
  return p;
}

const goalies = new Map();
function goalie(row, teamId, teamName) {
  if (!goalies.has(row.playerId)) {
    goalies.set(row.playerId, {
      id: row.playerId, name: row.name, number: row.number, teamId, team: teamName,
      gp: 0, seconds: 0, ga: 0, shots: 0, saves: 0, w: 0, l: 0, t: 0, so: 0, log: [],
      gpSv: 0, gpGaa: 0, gaaGa: 0, gaaSec: 0, flags: [], // see goalie-sheet checks below
    });
  }
  return goalies.get(row.playerId);
}

function addResult(t, s, gf, ga, oppId, gameId, date) {
  const r = gf > ga ? 'W' : gf < ga ? 'L' : 'T';
  t.gp++; t.gf += gf; t.ga += ga;
  t[r.toLowerCase()]++; t[s][r.toLowerCase()]++;
  t.pts += r === 'W' ? 2 : r === 'T' ? 1 : 0;
  t.results.push({ gameId, date, r, gf, ga, opp: oppId, home: s === 'home' });
}

// Check one team's goalie lines against the rest of the sheet (shared by league and event games).
function checkGoalieSheet(g, s, gs, oppName) {
  const o = other(s), oppScore = g[o].score;
  const gaSum = gs.reduce((n, x) => n + x.ga, 0), saSum = gs.reduce((n, x) => n + x.shots, 0), secSum = gs.reduce((n, x) => n + x.seconds, 0);
  const shotsTable = g.shotsByPeriod?.length ? g.shotsByPeriod.reduce((n, p) => n + p[o], 0) : null;
  const regulation = g.periods.length <= 3;
  const notes = []; // { text, kind: 'excluded' | 'assumed' | 'flag' }

  const gaOk = gaSum === oppScore;
  if (!gaOk) notes.push({ kind: 'excluded', text: `Goalie goals-against add up to ${gaSum}, but ${oppName} scored ${oppScore} — left out of save % and GAA` });
  let svOk = gaOk;
  if (gaOk) {
    if (saSum < gaSum) { svOk = false; notes.push({ kind: 'excluded', text: `Fewer shots (${saSum}) than goals (${gaSum}) recorded — left out of save %` }); }
    else if (shotsTable != null && Math.abs(saSum - shotsTable) > Math.max(3, 0.25 * shotsTable)) { svOk = false; notes.push({ kind: 'excluded', text: `Goalie shots (${saSum}) don't match the sheet's shots table (${shotsTable}) — left out of save %` }); }
    else if (saSum === 0 && shotsTable == null) { svOk = false; notes.push({ kind: 'excluded', text: 'No shots recorded for this game — left out of save %' }); }
  }
  // minutes: blank for one goalie -> assume the full game; blank for two -> split unknown
  let secs = gs.map((x) => x.seconds), minutesOk = true;
  if (secSum === 0) {
    if (gs.length === 1) { secs = [regSec]; notes.push({ kind: 'assumed', text: 'Minutes left blank — assumed the full game' }); }
    else { minutesOk = false; notes.push({ kind: 'excluded', text: `Minutes left blank for ${gs.length} goalies — split unknown, left out of GAA and no win/loss credited` }); }
  } else if (regulation && secSum - regSec > 60) {
    // too many minutes: usually a mid-game change entered loosely — counted as entered (owner call)
    notes.push({ kind: 'assumed', text: `Minutes add up to ${Math.round(secSum / 60)} in a ${regSec / 60}-minute game (likely a mid-game change) — counted as entered` });
  } else if (regulation && regSec - secSum > 60) {
    minutesOk = false;
    notes.push({ kind: 'excluded', text: `Minutes add up to only ${Math.round(secSum / 60)} in a ${regSec / 60}-minute game — left out of GAA` });
  }
  // decision: most minutes, only when minutes can be trusted to rank goalies (a single goalie always can)
  const canDecide = gs.length === 1 || secSum > 0;
  const starterIdx = canDecide ? secs.indexOf(Math.max(...secs)) : -1;
  const result = g[s].score > oppScore ? 'W' : g[s].score < oppScore ? 'L' : 'T';
  return { notes, gaOk, svOk, minutesOk, secs, starterIdx, result, oppScore, o };
}

// Add one checked goalie line to a goalie's totals (league games, and tournament games for the
// "Include tournament games" dataset). `at` = { gameId, date, opp, home, eventId?, eventName? }.
function creditGoalie(gl, row, i, { notes, gaOk, svOk, minutesOk, secs, starterIdx, result, oppScore }, at) {
  const isStarter = i === starterIdx;
  gl.gp++;
  gl.seconds += secs[i];
  if (gaOk) gl.ga += row.ga;
  if (svOk) { gl.gpSv++; gl.shots += row.shots; gl.saves += Math.max(0, row.saves); }
  if (gaOk && minutesOk) { gl.gpGaa++; gl.gaaGa += row.ga; gl.gaaSec += secs[i]; }
  const r = isStarter ? result : null;
  if (r) gl[r.toLowerCase()]++;
  if (isStarter && oppScore === 0) gl.so++;
  if (notes.length) gl.flags.push({ ...at, notes: notes.map((n) => n.text), kinds: [...new Set(notes.map((n) => n.kind))] });
  gl.log.push({ ...at, seconds: secs[i], rawSeconds: row.seconds, ga: row.ga, shots: row.shots, saves: Math.max(0, row.saves), decision: r, usedSv: svOk, usedGaa: gaOk && minutesOk, notes: notes.map((n) => n.text) });
}
function finishGoalie(gl) {
  gl.svPct = round(gl.shots ? gl.saves / gl.shots : null);
  gl.gaa = round(gl.gaaSec ? (gl.gaaGa * regSec) / gl.gaaSec : null, 2);
  gl.minutes = Math.round(gl.seconds / 60);
}

const gameSummaries = [];
const dataWarnings = [];

for (const g of games) {
  // "Final", "Final OT", "Final SO" — scorekeepers mark overtime/shootout games this way
  if (!/^Final\b/.test(g.status || '') || !g.home.teamId || !g.away.teamId) {
    dataWarnings.push({ gameId: g.id, message: `skipped: status ${g.status}, teams ${g.home.teamId}/${g.away.teamId}` });
    continue;
  }
  for (const w of g.warnings) dataWarnings.push({ gameId: g.id, message: w });
  // Saved sheets are kept when the league page loses its box score; flag a later calendar correction.
  const cal = schedule.find((s) => s.id === g.id);
  if (cal?.final && (cal.homeScore !== g.home.score || cal.awayScore !== g.away.score)) {
    dataWarnings.push({ gameId: g.id, message: `calendar now says ${cal.homeScore}-${cal.awayScore}; the saved game sheet says ${g.home.score}-${g.away.score} (sheet kept)` });
  }
  const date = g.start.slice(0, 10);
  const side = {
    home: team(g.home.teamId, g.home.name, g.home.logo),
    away: team(g.away.teamId, g.away.name, g.away.logo),
  };

  // Map (side, jersey #) -> playerId so timeline events can be attributed.
  const bySideNumber = new Map();
  // Some timeline entries omit the jersey number, so fall back to the name.
  for (const s of g.skaters) {
    bySideNumber.set(`${s.side}#${s.number}`, s.playerId);
    bySideNumber.set(`${s.side}@${s.name.toLowerCase()}`, s.playerId);
  }
  const pid = (s, who) => (who?.number && bySideNumber.get(`${s}#${who.number}`))
    || (who?.name && bySideNumber.get(`${s}@${who.name.toLowerCase()}`)) || null;

  // --- team results
  for (const s of ['home', 'away']) {
    const t = side[s];
    addResult(t, s, g[s].score, g[other(s)].score, side[other(s)].id, g.id, date);
    for (const p of g.periods) {
      t.gfByPeriod[p.label] = (t.gfByPeriod[p.label] || 0) + p[s];
      t.gaByPeriod[p.label] = (t.gaByPeriod[p.label] || 0) + p[other(s)];
    }
    // Team-only sheets (HSL since Nov 2026) have no box score: team PIM comes from the penalty timeline.
    t.pim += g.teamOnly
      ? g.events.filter((e) => e.type === 'penalty' && e.side === s).reduce((n, e) => n + (e.minutes || 0), 0)
      : g.skaters.filter((x) => x.side === s).reduce((n, x) => n + x.pim, 0);
    // Shots: the "Shots" by-period table when present; goalie reports are far less complete.
    if (g.shotsByPeriod?.length) {
      t.sf += g.shotsByPeriod.reduce((n, p) => n + p[s], 0);
      t.sa += g.shotsByPeriod.reduce((n, p) => n + p[other(s)], 0);
      // Fewer shots than goals means the scorekeeper stopped tracking shots; leave it out of SV%.
      const shotsAgainst = g.shotsByPeriod.reduce((n, p) => n + p[other(s)], 0);
      if (shotsAgainst >= g[other(s)].score) { t.svShots += shotsAgainst; t.svGa += g[other(s)].score; }
      else dataWarnings.push({ gameId: g.id, message: `${t.name}: ${shotsAgainst} shots against but ${g[other(s)].score} goals — excluded from save %` });
    } else {
      t.sa += g.goalies.filter((x) => x.side === s).reduce((n, x) => n + x.shots, 0);
      t.sf += g.goalies.filter((x) => x.side === other(s)).reduce((n, x) => n + x.shots, 0);
    }
  }
  for (const e of g.events) {
    if (e.type === 'penalty' && isPowerPlayPenalty(e)) {
      side[e.side].tsh++;
      side[other(e.side)].ppo++;
    }
    if (e.type === 'goal') {
      if (e.tags.includes('PPG')) { side[e.side].ppg++; side[other(e.side)].ppga++; }
      if (e.tags.includes('SHG')) { side[e.side].shg++; side[other(e.side)].shga++; }
    }
  }

  // --- skaters
  const perGame = new Map(); // playerId -> game-log entry, so timeline extras land on it
  for (const s of g.skaters) {
    if (!s.playerId) continue;
    const t = side[s.side];
    const p = player(s, t.id, t.name);
    p.gp++; p.g += s.g; p.a += s.a; p.pts += s.g + s.a; p.pim += s.pim;
    const entry = { gameId: g.id, date, opp: side[other(s.side)].id, home: s.side === 'home', g: s.g, a: s.a, pts: s.g + s.a, pim: s.pim, ppg: 0, shg: 0, gwg: 0 };
    p.log.push(entry);
    perGame.set(s.playerId, entry);
  }
  let firstGoal = true;
  for (const e of g.events.filter((x) => x.type === 'goal')) {
    const scorer = players.get(pid(e.side, e.scorer));
    const entry = perGame.get(scorer?.id);
    if (scorer) {
      if (firstGoal) scorer.firstGoals++;
      if (e.tags.includes('PPG')) { scorer.ppg++; entry.ppg++; }
      if (e.tags.includes('SHG')) { scorer.shg++; entry.shg++; }
      if (e.tags.includes('GWG')) { scorer.gwg++; entry.gwg++; }
    }
    firstGoal = false;
    for (const a of e.assists) {
      const ap = players.get(pid(e.side, a));
      if (!ap) continue;
      if (e.tags.includes('PPG')) ap.ppa++;
      if (e.tags.includes('SHG')) ap.sha++;
    }
  }

  // --- goalies. Volunteer-entered goalie lines are checked against the rest of the sheet before
  // they count: goals against must match the score, shots must roughly match the shots table,
  // and minutes must be usable. Anything left out or assumed is recorded per game (gl.flags).
  const goalieNotes = {};
  for (const s of ['home', 'away']) {
    const gs = g.goalies.filter((x) => x.side === s && x.playerId);
    if (!gs.length) continue;
    const t = side[s], oppName = side[other(s)].name;
    const { notes, gaOk, svOk, minutesOk, secs, starterIdx, result, oppScore, o } = checkGoalieSheet(g, s, gs, oppName);
    goalieNotes[t.id] = notes.map((n) => n.text);

    gs.forEach((row, i) => {
      creditGoalie(goalie(row, t.id, t.name), row, i, { notes, gaOk, svOk, minutesOk, secs, starterIdx, result, oppScore }, { gameId: g.id, date, opp: side[o].id, home: s === 'home' });
      const p = players.get(row.playerId);
      if (p) p.goalieGames = (p.goalieGames || 0) + 1;
    });
  }

  // --- inferred scoring (team-only games): read from the league's recap and checked against the
  // timeline (recap.mjs). Kept in p.inferred, never added to the official totals above.
  const inferredBy = new Map(); // event index -> recap goal
  if (g.teamOnly && g.inferred) {
    const credit = (s, who, key) => {
      const p = players.get(who.playerId);
      if (!p) return;
      const inf = (p.inferred ??= { g: 0, a: 0, pts: 0, games: 0, log: [] });
      let entry = inf.log.find((l) => l.gameId === g.id);
      if (!entry) { entry = { gameId: g.id, date, opp: side[other(s)].id, home: s === 'home', g: 0, a: 0, pts: 0 }; inf.log.push(entry); inf.games++; }
      for (const x of [inf, entry]) { x[key]++; x.pts++; }
    };
    for (const x of g.inferred.goals) {
      inferredBy.set(x.event, x);
      credit(g.events[x.event].side, x.scorer, 'g');
      for (const a of x.assists) credit(g.events[x.event].side, a, 'a');
    }
    for (const x of g.inferred.untimed) credit(x.side, x.scorer, 'g');
  }

  gameSummaries.push({
    id: g.id, gameNumber: g.gameNumber, date: g.start, rink: g.rink,
    home: { id: side.home.id, score: g.home.score }, away: { id: side.away.id, score: g.away.score },
    periods: g.periods,
    shotsByPeriod: g.shotsByPeriod || [],
    events: g.events.map((e, i) => ({
      ...e,
      ...(inferredBy.has(i) ? { inferred: { scorer: inferredBy.get(i).scorer, assists: inferredBy.get(i).assists } } : {}),
      teamId: side[e.side].id,
      playerId: e.type === 'goal' ? pid(e.side, e.scorer) : pid(e.side, e.player),
      assists: e.assists?.map((a) => ({ ...a, playerId: pid(e.side, a) })),
    })),
    skaters: g.skaters.map(({ side: s, playerId, number, name, g: goals, a, pim }) => ({ teamId: side[s].id, playerId, number, name, g: goals, a, pim })),
    goalies: g.goalies.map(({ side: s, playerId, number, name, seconds, ga, shots, saves }) => ({ teamId: side[s].id, playerId, number, name, seconds, ga, shots, saves })),
    goalieNotes,
    teamOnly: !!g.teamOnly,
    // 'confident' = the league's own box score; 'inferred' = player stats read from the recap
    playerStats: g.teamOnly ? 'inferred' : 'confident',
    inferred: g.teamOnly && g.inferred ? { untimed: g.inferred.untimed.map((x) => ({ teamId: side[x.side].id, period: x.period, scorer: x.scorer })), rejected: g.inferred.rejected } : null,
    warnings: g.warnings,
  });
}

// Final games with no usable game sheet (forfeit, late sheet, parse failure) still count in
// the standings from the calendar score, so our table never silently drifts from the league's.
const detailIds = new Set(gameSummaries.map((g) => g.id));
const scoreOnly = [];
for (const s of schedule.filter((x) => x.final && !detailIds.has(x.id))) {
  const h = teamIdByName.get(s.home), a = teamIdByName.get(s.away);
  if (!h || !a) { dataWarnings.push({ gameId: s.id, message: `not counted: unknown team ${s.home} / ${s.away}` }); continue; }
  const date = s.start.slice(0, 10);
  addResult(teams.get(h), 'home', s.homeScore, s.awayScore, a, s.id, date);
  addResult(teams.get(a), 'away', s.awayScore, s.homeScore, h, s.id, date);
  for (const t of [teams.get(h), teams.get(a)]) t.results.sort((x, y) => x.date.localeCompare(y.date));
  scoreOnly.push(s.id);
  dataWarnings.push({ gameId: s.id, message: 'counted from the calendar score only — no game sheet available' });
}

// A kid who took one turn in net is still a skater; only pure goalies are hidden from skater lists.
for (const p of players.values()) {
  p.goalieGames = p.goalieGames || 0;
  p.isGoalie = p.goalieGames > 0 && p.goalieGames >= p.gp;
}

// ---------------------------------------------------------------- derived stats
const round = (n, d = 3) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null);

function streaks(results, hit) {
  let cur = 0, best = 0;
  for (const r of results) { cur = hit(r) ? cur + 1 : 0; best = Math.max(best, cur); }
  return { current: cur, best };
}

for (const t of teams.values()) {
  t.diff = t.gf - t.ga;
  t.ptsPct = round(t.gp ? t.pts / (t.gp * 2) : 0);
  t.gfPerGame = round(t.gp ? t.gf / t.gp : 0, 2);
  t.gaPerGame = round(t.gp ? t.ga / t.gp : 0, 2);
  t.ppPct = round(t.ppo ? t.ppg / t.ppo : null);
  t.pkPct = round(t.tsh ? 1 - t.ppga / t.tsh : null);
  t.svPct = round(t.svShots ? 1 - t.svGa / t.svShots : null);
  t.last5 = t.results.slice(-5).map((r) => r.r).join('');
  const last = t.results.at(-1);
  if (last) {
    let n = 0;
    for (let i = t.results.length - 1; i >= 0 && t.results[i].r === last.r; i--) n++;
    t.streak = `${last.r}${n}`;
  }
}

for (const p of players.values()) {
  p.ptsPerGame = round(p.gp ? p.pts / p.gp : 0, 2);
  p.multiPointGames = p.log.filter((l) => l.pts >= 2).length;
  p.pointStreak = streaks(p.log, (l) => l.pts > 0);
  p.goalStreak = streaks(p.log, (l) => l.g > 0);
  const t = teams.get(p.teamId);
  p.teamGoalShare = round(t?.gf ? p.pts / t.gf : 0); // share of team goals they had a point on
}

for (const gl of goalies.values()) finishGoalie(gl);

const standings = [...teams.values()].sort((a, b) =>
  b.pts - a.pts || b.w - a.w || b.diff - a.diff || b.gf - a.gf || a.name.localeCompare(b.name));
standings.forEach((t, i) => (t.rank = i + 1));

const scheduleOut = schedule.map((s) => ({
  id: s.id, gameNumber: s.gameNumber, start: s.start, end: s.end, location: s.location,
  home: teamIdByName.get(s.home) || s.home, away: teamIdByName.get(s.away) || s.away,
  final: s.final, homeScore: s.homeScore, awayScore: s.awayScore,
  hasDetail: gameSummaries.some((g) => g.id === s.id),
}));

// Published data policy: the site is password-protected (stats.enc.json), so individual penalty
// minutes and goalie stats are included (owner decision 2026-09-28).
// ---------------------------------------------------------------- events (non-season tournaments)
// Event games are kept separate from the league: own teams, standings and player totals. They never
// touch league standings. Team/player ids are the event site's; linking them to HSL ids is phase 2.
async function readDirJson(dir) {
  try { return await Promise.all((await fs.readdir(dir)).filter((f) => f.endsWith('.json')).map(async (f) => JSON.parse(await fs.readFile(path.join(dir, f), 'utf8')))); } catch { return []; }
}
const leaguesOut = [];
for (const lg of leagueSources) { const d = await readJson(path.join(DATA, 'leagues', `${lg.id}.json`)); if (d) leaguesOut.push(d); }
async function readJson(f) { try { return JSON.parse(await fs.readFile(f, 'utf8')); } catch { return null; } }

const players_hsl = players; // event loop shadows "players" with its own map
const eventsOut = [];
const identityReview = [];
const goaliesAll = new Map(); // HSL goalie id -> league + tournament totals (only goalies with tournament games)
for (const ev of eventsList) {
  const base = { id: ev.id, name: ev.name, season: ev.season, dates: ev.dates, datesApprox: !!ev.datesApprox, platform: ev.platform, leagues: ev.leagues || [], focus: ev.focus || [], url: ev.base || null, division: ev.divisionName || null };
  const sched = (await readJson(path.join(DATA, 'events', ev.id, 'schedule.json'))) || [];
  const sheets = new Map((await readDirJson(path.join(DATA, 'events', ev.id, 'games'))).map((g) => [g.id, g]));
  if (!sched.length) { eventsOut.push({ ...base, teams: [], games: [], players: [], schedule: [] }); continue; }

  const teams = new Map(), byName = new Map(), players = new Map();
  const evTeam = (id, name, logo) => {
    // a sheet with an empty box score gives a name-based id ("<event>:n:beavers"); use the real team
    if (String(id).includes(':n:') && byName.has(name)) id = byName.get(name);
    if (!teams.has(id)) teams.set(id, { id, name, logo: logo || null, gp: 0, w: 0, l: 0, t: 0, pts: 0, gf: 0, ga: 0, rr: { gp: 0, w: 0, l: 0, t: 0, pts: 0, gf: 0, ga: 0 }, results: [], boxMissing: 0 });
    const t = teams.get(id); if (logo && !t.logo) t.logo = logo; byName.set(name, id); return t;
  };
  // every entered team (from the event's team list, scraped by events.mjs), so standings show teams
  // that haven't played yet; sheets then add logos and results
  for (const t of (await readJson(path.join(DATA, 'events', ev.id, 'teams.json'))) || []) evTeam(`${ev.id}:${t.id}`, t.name);
  const games = [], evGoalieLines = [];
  for (const g of [...sheets.values()].sort((a, b) => a.start.localeCompare(b.start))) {
    const side = { home: evTeam(`${ev.id}:${g.home.teamId}`, g.home.name, g.home.logo), away: evTeam(`${ev.id}:${g.away.teamId}`, g.away.name, g.away.logo) };
    const date = g.start.slice(0, 10), playoff = !!g.playoff;
    for (const s of ['home', 'away']) {
      const t = side[s], gf = g[s].score, ga = g[other(s)].score, r = gf > ga ? 'W' : gf < ga ? 'L' : 'T';
      for (const bucket of playoff ? [t] : [t, t.rr]) { bucket.gp++; bucket.gf += gf; bucket.ga += ga; bucket[r.toLowerCase()]++; bucket.pts += r === 'W' ? 2 : r === 'T' ? 1 : 0; }
      t.results.push({ gameId: g.id, date, r, gf, ga, opp: side[other(s)].id, home: s === 'home', playoff });
      if (!g.skaters.some((x) => x.side === s)) t.boxMissing++;
    }
    const map = new Map();
    const P = (id) => (id ? `${ev.id}:${id}` : null);
    for (const x of g.skaters) { map.set(`${x.side}#${x.number}`, P(x.playerId)); map.set(`${x.side}@${(x.name || '').toLowerCase()}`, P(x.playerId)); }
    const pid = (s, who) => (who?.number && map.get(`${s}#${who.number}`)) || (who?.name && map.get(`${s}@${who.name.toLowerCase()}`)) || null;
    for (const x of g.skaters) {
      if (!x.playerId) continue;
      const t = side[x.side], xid = P(x.playerId);
      const p = players.get(xid) || players.set(xid, { id: xid, name: x.name, number: x.number, teamId: t.id, gp: 0, g: 0, a: 0, pts: 0, pim: 0 }).get(xid);
      p.gp++; p.g += x.g; p.a += x.a; p.pts += x.g + x.a; p.pim += x.pim;
    }
    const goalieNotes = {};
    for (const s of ['home', 'away']) {
      const gs = g.goalies.filter((x) => x.side === s && x.playerId);
      if (!gs.length) continue;
      const check = checkGoalieSheet(g, s, gs, side[other(s)].name);
      goalieNotes[side[s].id] = check.notes.map((n) => n.text);
      evGoalieLines.push({ teamId: side[s].id, gs: gs.map((x) => ({ ...x, playerId: P(x.playerId) })), check,
        at: { gameId: g.id, date, opp: side[other(s)].id, home: s === 'home', eventId: ev.id, eventName: ev.name } });
    }
    games.push({
      id: g.id, eventId: ev.id, playoff, gameNumber: g.gameNumber, date: g.start, rink: g.rink,
      home: { id: side.home.id, score: g.home.score }, away: { id: side.away.id, score: g.away.score },
      periods: g.periods, shotsByPeriod: g.shotsByPeriod || [],
      events: g.events.map((e) => ({ ...e, teamId: side[e.side].id, playerId: e.type === 'goal' ? pid(e.side, e.scorer) : pid(e.side, e.player), assists: e.assists?.map((a) => ({ ...a, playerId: pid(e.side, a) })) })),
      skaters: g.skaters.map(({ side: s, playerId, number, name, g: goals, a, pim }) => ({ teamId: side[s].id, playerId: P(playerId), number, name, g: goals, a, pim })),
      goalies: g.goalies.map(({ side: s, playerId, number, name, seconds, ga, shots, saves }) => ({ teamId: side[s].id, playerId: P(playerId), number, name, seconds, ga, shots, saves })),
      goalieNotes, warnings: g.warnings,
    });
  }
  // schedule rows: real team names from the sheets where the calendar still shows placeholders
  // calendars use short names ("Airdrie Stars", "Flyers"): exact name, else unique nickname (last word);
  // placeholders ("Seed 2", "Winner SF") stay as text
  const nick = (n) => String(n || '').replace(/\b(hockey|academy|hc|club)\b/gi, ' ').trim().split(/\s+/).pop().toLowerCase();
  const byCalName = (n) => {
    if (byName.has(n)) return byName.get(n);
    const m = [...teams.values()].filter((t) => nick(t.name) === nick(n));
    return m.length === 1 ? m[0].id : n;
  };
  const gameSides = new Map(games.map((g) => [g.id, g]));
  const schedule = sched.map((s) => {
    const sheet = sheets.get(s.id), gm = gameSides.get(s.id);
    const home = gm ? gm.home.id : byCalName(s.home);
    const away = gm ? gm.away.id : byCalName(s.away);
    return { id: s.id, gameNumber: s.gameNumber, start: s.start, end: s.end, location: s.location, playoff: !!s.playoff, home, away, final: s.final, homeScore: s.homeScore, awayScore: s.awayScore, hasDetail: !!sheet };
  });
  // Which home-league team is this? Roster overlap (names) is decisive; name matching is the fallback
  // for sheets without box scores. HSL teams by id, external-league teams by their ids.
  const nm = (x) => String(x || '').toLowerCase().replace(/[^a-z]/g, '');
  const teamKey = (x) => String(x || '').toLowerCase().replace(/^\d{4}\s+/, '').replace(/\b(hc|hockey|academy|club)\b/g, '').replace(/[^a-z]/g, '');
  const candidates = [
    ...standings.map((t) => ({ kind: 'hsl', id: t.id, name: t.name, roster: new Set([...players_hsl.values()].filter((p) => p.teamId === t.id).map((p) => nm(p.name))) })),
    ...leaguesOut.flatMap((lg) => lg.teams.map((t) => ({ kind: lg.source.id, id: t.id, name: t.name, roster: new Set(t.roster.map((p) => nm(p.name))) }))),
  ];
  for (const t of teams.values()) {
    const names = [...players.values()].filter((p) => p.teamId === t.id).map((p) => nm(p.name));
    let best = null;
    if (names.length >= 4) for (const c of candidates) { const hit = names.filter((n) => c.roster.has(n)).length; if (hit / names.length >= 0.6 && (!best || hit > best.hit)) best = { ...c, hit, method: 'roster' }; }
    if (!best) { const byKey = candidates.filter((c) => teamKey(c.name) === teamKey(t.name)); if (byKey.length === 1) best = { ...byKey[0], method: 'name' }; }
    t.link = best ? { kind: best.kind, id: best.id, name: best.name, method: best.method, matched: best.hit ?? null, of: names.length } : null;
  }
  // Player identity: link each tournament player to the same kid in the league, within the matched
  // HSL team. Exact name → link. Same jersey # and same last name → link. Anything else is left
  // unlinked and listed for review (confirmed answers live in identity.config.mjs). Never guess.
  for (const t of teams.values()) {
    if (t.link?.kind !== 'hsl') continue;
    const roster = [...players_hsl.values()].filter((p) => p.teamId === t.link.id);
    const last = (n) => nm(String(n || '').trim().split(/\s+/).pop());
    for (const p of [...players.values()].filter((x) => x.teamId === t.id)) {
      if (p.id in playerLinks) { p.hslId = playerLinks[p.id]; p.idMethod = 'confirmed'; continue; }
      const byName = roster.filter((r) => nm(r.name) === nm(p.name));
      const byNum = roster.filter((r) => String(r.number) === String(p.number) && last(r.name) === last(p.name));
      if (byName.length === 1) { p.hslId = byName[0].id; p.idMethod = 'name'; }
      else if (byNum.length === 1) { p.hslId = byNum[0].id; p.idMethod = 'number + last name'; }
      else {
        p.hslId = null;
        identityReview.push({ event: ev.name, team: t.name, player: p.name, number: p.number, id: p.id,
          candidates: roster.filter((r) => String(r.number) === String(p.number) || last(r.name) === last(p.name)).map((r) => ({ id: r.id, name: r.name, number: r.number })) });
      }
    }
  }
  // Tournament goalie lines for linked HSL goalies → the "Include tournament games" goalie totals.
  // Same sheet checks as league games; never touches the league-only goalie stats.
  for (const { teamId, gs, check, at } of evGoalieLines) {
    const t = teams.get(teamId);
    if (t?.link?.kind !== 'hsl') continue;
    gs.forEach((row, i) => {
      const hslId = players.get(row.playerId)?.hslId;
      if (!hslId) return;
      if (!goaliesAll.has(hslId)) {
        const base = goalies.get(hslId), p = players_hsl.get(hslId);
        goaliesAll.set(hslId, base ? structuredClone(base)
          : { id: hslId, name: p?.name || row.name, number: p?.number || row.number, teamId: t.link.id, team: t.link.name,
            gp: 0, seconds: 0, ga: 0, shots: 0, saves: 0, w: 0, l: 0, t: 0, so: 0, log: [], gpSv: 0, gpGaa: 0, gaaGa: 0, gaaSec: 0, flags: [] });
      }
      const gl = goaliesAll.get(hslId);
      creditGoalie(gl, row, i, check, { ...at, opp: teams.get(at.opp)?.link?.kind === 'hsl' ? teams.get(at.opp).link.id : at.opp });
      gl.tGames = (gl.tGames || 0) + 1;
    });
  }
  const rr = [...teams.values()].sort((a, b) => b.rr.pts - a.rr.pts || b.rr.w - a.rr.w || (b.rr.gf - b.rr.ga) - (a.rr.gf - a.rr.ga) || b.rr.gf - a.rr.gf || a.name.localeCompare(b.name));
  rr.forEach((t, i) => (t.seed = i + 1));
  const lastFinal = schedule.filter((s) => s.final).at(-1), allDone = schedule.length && schedule.every((s) => s.final);
  const champGame = allDone ? schedule.filter((s) => s.playoff).at(-1) : null;
  eventsOut.push({
    ...base, rink: [...new Set(sched.map((s) => s.location).filter(Boolean))].join(' · '),
    teams: rr, games, schedule, players: [...players.values()],
    champion: champGame ? (champGame.homeScore > champGame.awayScore ? champGame.home : champGame.away) : null,
    lastFinal: lastFinal?.start || null,
  });
}

// Gallery divisions: flag teams that changed division mid-season (same team id in both).
if (!config.primary) for (const d of Object.values(divisions).filter((x) => !x.primary && x.slug !== config.slug)) {
  const dir = path.resolve(d.dataDir);
  const theirs = { games: await readDirJson(path.join(dir, 'games')), schedule: (await readJson(path.join(dir, 'schedule.json'))) || [] };
  for (const [id, m] of findMoves({ games, schedule }, theirs)) if (teams.has(id)) teams.get(id).moved = { ...m, division: d.slug === '2018minor' ? '2018 Minor' : d.divisionName };
}

// Which dates have which kind of player stats. Confident = official box scores. Inferred = scorers
// read from recaps, so totals there are a floor: goals the recap didn't pin down are uncredited.
const span = (list) => ({ from: list[0].date.slice(0, 10), through: list.at(-1).date.slice(0, 10), games: list.length });
const boxGames = gameSummaries.filter((g) => !g.teamOnly && g.skaters.length), recapGames = gameSummaries.filter((g) => g.teamOnly && g.inferred);
const playerStatPeriods = [
  ...(boxGames.length ? [{ confidence: 'confident', source: 'official game sheets', ...span(boxGames) }] : []),
  ...(recapGames.length ? [{ confidence: 'inferred', source: 'league game recaps', ...span(recapGames),
    goals: recapGames.reduce((n, g) => n + g.home.score + g.away.score, 0),
    goalsCredited: recapGames.reduce((n, g) => n + g.events.filter((e) => e.inferred).length + g.inferred.untimed.length, 0) }] : []),
];

const out = {
  meta: {
    updatedAt: new Date().toISOString(),
    league: config.leagueName,
    season: config.seasonName,
    division: config.divisionName,
    myTeamId: config.myTeamId ? String(config.myTeamId) : null,
    slug: config.slug,
    sourceUrl: `${config.baseUrl}/division/0/${config.divisionId}/masterschedule`,
    gamesPlayed: gameSummaries.length + scoreOnly.length,
    scoreOnlyGames: scoreOnly,
    // Date of the last league game with a box score; later games are team-only (or score-only).
    playerStatsThrough: gameSummaries.filter((g) => !g.teamOnly && g.skaters.length).at(-1)?.date?.slice(0, 10) || null,
    playerStatPeriods,
    teamOnlyGames: gameSummaries.filter((g) => g.teamOnly).length,
    gamesScheduled: schedule.length,
    regulationMinutes: config.regulationMinutes,
  },
  teams: standings,
  players: [...players.values()],
  goalies: [...goalies.values()],
  goaliesInclTournaments: [...goaliesAll.values()].map((gl) => {
    gl.log.sort((a, b) => a.date.localeCompare(b.date)); gl.flags.sort((a, b) => a.date.localeCompare(b.date));
    finishGoalie(gl); return gl;
  }),
  games: gameSummaries,
  schedule: scheduleOut,
  events: eventsOut,
  identityReview,
  externalLeagues: leaguesOut,
  dataWarnings,
};

// Never deploy a hollowed-out season: if the schedule has finals but we built nothing, fail.
const finals = schedule.filter((x) => x.final).length;
if (finals && gameSummaries.length === 0) {
  console.error(`Refusing to build: ${finals} final games in the schedule but 0 usable game sheets.`);
  process.exit(1);
}

await fs.mkdir(OUT, { recursive: true });
// With SITE_PASSWORD set, publish only the encrypted file. CI must never publish plaintext.
const password = process.env.SITE_PASSWORD;
const plainFile = path.join(OUT, 'stats.json'), encFile = path.join(OUT, 'stats.enc.json');
if (password) {
  await fs.writeFile(encFile, JSON.stringify(await encryptJson(JSON.stringify(out), password)));
  await fs.rm(plainFile, { force: true });
} else if (process.env.CI) {
  console.error('SITE_PASSWORD is not set — refusing to publish unencrypted stats.');
  process.exit(1);
} else {
  await fs.writeFile(plainFile, JSON.stringify(out)); // local dev only
  await fs.rm(encFile, { force: true });
}
if (identityReview.length) console.log(`identity review: ${identityReview.length} tournament player(s) not linked — see identityReview in stats / identity.config.mjs`);
console.log(`built: ${standings.length} teams, ${players.size} players, ${goalies.size} goalies, ${gameSummaries.length} games, ${dataWarnings.length} data warnings`);
for (const t of standings) console.log(`  ${String(t.rank).padStart(2)} ${t.name.padEnd(28)} ${t.gp} ${t.w}-${t.l}-${t.t} ${String(t.pts).padStart(2)}pts GF ${t.gf} GA ${t.ga} PIM ${t.pim}`);
