// Teams that changed division mid-season: the same team id has games in two divisions.
// mine / theirs: { games: saved sheets, schedule }. -> Map(teamId -> { dir: 'in' | 'out', since })
// 'in' = now plays in my division. `since` = first game in the division it moved to.
export function findMoves(mine, theirs) {
  const names = (games) => new Map(games.flatMap((g) => [[String(g.home.teamId), g.home.name], [String(g.away.teamId), g.away.name]]));
  const starts = (schedule, name) => schedule.filter((s) => s.home === name || s.away === name).map((s) => s.start.slice(0, 10)).sort();
  const a = names(mine.games), b = names(theirs.games), out = new Map();
  for (const [id, name] of a) {
    if (!b.has(id)) continue;
    const here = starts(mine.schedule, name), there = starts(theirs.schedule, b.get(id));
    if (!here.length || !there.length) continue;
    const cameIn = here[0] > there[0];
    out.set(id, { dir: cameIn ? 'in' : 'out', since: cameIn ? here[0] : there[0] });
  }
  return out;
}
