// Inferred scoring from league recaps (scripts/recap.mjs). Names and games here are made up. `npm test`
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { inferFromRecap, inferFromPage } from '../scripts/recap.mjs';
import { parseGame } from '../scripts/parse.mjs';

const P = (playerId, name) => ({ playerId, name, number: playerId });
const rosters = {
  home: [P('1', 'Alan Archer'), P('2', 'Ben Boyd'), P('3', 'Carl Croft')],
  away: [P('11', 'Dan Drake'), P('12', 'Eli Eaton'), P('13', 'Finn Drake')],
};
const goal = (period, time, side, ...tags) => ({ type: 'goal', period, time, side, tags });
const game = (events) => ({
  home: { name: 'Northern Owls', score: events.filter((e) => e.side === 'home').length },
  away: { name: 'Southern Foxes', score: events.filter((e) => e.side === 'away').length }, events,
});
const said = (r) => r.goals.map((g) => `${g.event}:${g.scorer.name}${g.assists.length ? `(${g.assists.map((a) => a.name)})` : ''}`);
const g21 = game([goal('1', '10:00', 'home', 'GWG'), goal('1', '04:30', 'away'), goal('2', '08:15', 'home')]);

test('clock times tie scorers and assists to the official timeline', () => {
  const r = inferFromRecap('The Owls won 2-1. Alan Archer scored at 10:00 of the first period, assisted by Ben Boyd, and Dan Drake answered at 4:30. In the second period Carl Croft buried one at 8:15.', g21, rosters);
  assert.deepEqual(said(r), ['0:Alan Archer(Ben Boyd)', '1:Dan Drake', '2:Carl Croft']);
});

test('a claim the sheet does not back is dropped', () => {
  const none = (text) => assert.deepEqual(said(inferFromRecap(text, g21, rosters)), []);
  none('The Owls won 2-1. Dan Drake scored at 10:00 of the first period.'); // that goal was the other team's
  none('The Owls won 2-1. Alan Archer scored at 9:59 of the first period.'); // no such goal
  none('The Owls won 2-1. Alan Archer was strong, and Zed Unknown scored at 10:00.'); // not on a roster: don't credit his neighbour
  none('The Owls won 2-1. Drake scored at 4:30 of the first period.'); // two Drakes
});

test('a recap of a different game is rejected outright', () => {
  const r = inferFromRecap('The Owls won 9-0. Alan Archer scored at 10:00 of the first period.', g21, rosters);
  assert.match(r.rejected, /does not match/);
  assert.deepEqual([r.goals, r.untimed], [[], []]);
});

test('a player is never credited with more goals than the team scored that period', () => {
  const two = game([goal('1', '10:00', 'away'), goal('2', '08:15', 'home'), goal('2', '03:00', 'home')]);
  const names = (text) => inferFromRecap(text, two, rosters).untimed.map((x) => x.scorer.name);
  assert.deepEqual(names('The Owls won 2-1. In the second period Alan Archer scored and Ben Boyd scored.'), ['Alan Archer', 'Ben Boyd']);
  assert.deepEqual(names('The Owls won 2-1. In the second period Alan Archer scored, Ben Boyd scored and Carl Croft scored.'), []);
});

test('inferred results survive the league removing the recap, unless the timeline changed', () => {
  const have = { ...g21, inferred: { source: 'recap', goals: [{ event: 0 }], untimed: [], rejected: null } };
  assert.equal(inferFromPage('<p></p>', g21, {}, have), have.inferred);
  assert.match(inferFromPage('<p></p>', game([goal('1', '09:00', 'home')]), {}, have).rejected, /no recap/);
});

test('recaps are only ever used for games with no official box score', () => {
  const full = parseGame(fs.readFileSync(new URL('./fixtures/game-2019918.html', import.meta.url), 'utf8'), '2019918');
  assert.equal(full.teamOnly, false); // scrape.mjs only reads the recap when this is true
  const dir = new URL('../data/games/', import.meta.url);
  const games = fs.readdirSync(dir).map((f) => JSON.parse(fs.readFileSync(new URL(f, dir), 'utf8')));
  const lastOfficial = games.filter((g) => g.skaters.length).map((g) => g.start).sort().at(-1);
  const inferred = games.filter((g) => g.inferred);
  for (const g of inferred) {
    assert.equal(g.skaters.length + g.goalies.length, 0, `${g.id} has an official sheet`);
    assert.ok(g.start > lastOfficial, `${g.id} (${g.start}) is from before the official stats stopped`);
  }
});
