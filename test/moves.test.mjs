// Mid-season division moves (scripts/moves.mjs). `npm test`
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findMoves } from '../scripts/moves.mjs';

const game = (h, hn, a, an) => ({ home: { teamId: h, name: hn }, away: { teamId: a, name: an } });
const sched = (start, home, away) => ({ start, home, away });
const major = { games: [game('1', 'Owls', '2', 'Foxes'), game('1', 'Owls', '9', 'Bears')], schedule: [sched('2026-09-18T10:00', 'Owls', 'Foxes'), sched('2026-11-20T10:00', 'Owls', 'Bears')] };
const minor = { games: [game('9', 'Bears', '3', 'Foxes')], schedule: [sched('2026-09-19T10:00', 'Bears', 'Foxes')] };

test('a moved team is flagged on both sides with the date it switched', () => {
  assert.deepEqual([...findMoves(major, minor)], [['9', { dir: 'in', since: '2026-11-20' }]]);
  assert.deepEqual([...findMoves(minor, major)], [['9', { dir: 'out', since: '2026-11-20' }]]);
});

test('two teams that only share a name are not a move', () => {
  assert.ok(!findMoves(major, minor).has('2') && !findMoves(minor, major).has('3')); // both called Foxes
});
