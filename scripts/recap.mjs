// Infer who scored from the league's published game recap, for games whose sheet no longer names
// players (HSL, since Nov 2026). Recaps are machine-written prose and are sometimes wrong, so a claim
// counts only when the official sheet backs it: the player is on that team's roster, and the goal or
// penalty it points at exists in the timeline, on that team's side. Anything else stays uncredited.
// Results are kept apart from official stats everywhere ("inferred"), and are a floor, not a total.

import * as cheerio from 'cheerio';

const clean = (s) => (s ?? '').replace(/\s+/g, ' ').trim();
const fold = (s) => clean(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\u2018\u2019]/g, "'").toLowerCase();
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const surname = (name) => fold(name).split(' ').slice(1).join(' ');

const PERIOD_CUES = [
  ['1', /\b(?:first|opening)[- ](?:period|frame|stanza)|\bfirst intermission/i],
  ['2', /\b(?:second|middle)[- ](?:period|frame|stanza)|\bsecond-(?:period|frame)/i],
  ['3', /\b(?:third|final)[- ](?:period|frame|stanza)|\bthird-period/i],
];
// Looked for in the words between the previous player/time and this player.
const ASSIST_BEFORE = /\b(?:assist(?:ed|s)?(?: coming)? (?:by|from|to)|assists?|feeds? from|fed by|set[- ]?ups? (?:by|from)|pass(?:es)? from|passing (?:sequence|play) (?:from|with|by|between)|sequence (?:from|with)|helpers? (?:from|by)|help from|courtesy of|dish from|work from|found by|converting|finishing|off)\b[^.;]*$/i;
// A name followed straight by a scoring verb is the scorer, whatever came before it ("assisted by A, and B added…").
const SCORES_AFTER = /^\s*(?:\(#?\d+\)\s*)?,?\s*(?:(?:himself|also|then|again|briefly|quickly|finally|each|later|promptly|soon|immediately|even|would|who|had|who had|got in on)\s+){0,3}(?:scor(?:ed|ing)|add(?:ed|ing)|net(?:ted|ting)|bur(?:ied|ying)|struck|striking|str(?:ikes|ike)|made it|making it|mak(?:es|e) it|capp(?:ed|ing)|pott?(?:ed|ing)|doubl(?:ed|ing)|extend(?:ed|ing)|tied|tying|answer(?:ed|ing)|respond(?:ed|ing)|restor(?:ed|ing)|convert(?:ed|ing)|capitaliz(?:ed|ing)|complet(?:ed|ing)|notch(?:ed|ing)|open(?:ed|ing)|found the|finding the|push(?:ed|ing)|pull(?:ed|ing)|cut(?:ting)?|seal(?:ed|ing)|iced|icing|round(?:ed|ing)|chipped in|chipping in|finish(?:ed|ing)|got|deliver(?:ed|ing)|broke|put\b|tall(?:ied|ying)|snip(?:ed|ing)|clos(?:ed|ing)|joined|blew|equaliz(?:ed|ing)|beat|fired|joining|got the)(?!\s+(?:an?|the|both|two)\s+(?:\w+\s+)?(?:assists?|helpers?))/i;
const ASSIST_AFTER = /^(?:'s)?\s*(?:\(#?\d+\))?,?\s*(?:(?:and|with)\s+)?(?:assisting|setup|set-up|feed|assist\b|(?:each )?(?:drawing|picking up|picked up|earning|earned|collecting|collected|providing|provided|recording|getting|adding|notching|tallying|credited with|drew|drawing)(?: (?:the|an|his|her|both|a|second|lone|primary|secondary))* (?:assists?|helpers?))/i;
const LIST_JOIN = /^\s*(?:\(#?\d+\))?,?\s*(?:and|&|,)\s*(?:#\d+\s*)?$/i;
const GOAL_WORD = /\b(?:scor\w*|goals?|net(?:ted|ting)?|found the (?:back|net|twine|scoresheet)|bur(?:y|ied|ying)|tall(?:y|ied|ies)|markers?|struck|strikes?|pott?(?:ed|ing)|opened|doubled|extended|tied|tying|equali[sz]\w+|restor\w+|convert\w*|capitali[sz]\w*|capped|added|adding|answered|responded|cut(?:ting)?|complet\w+|hat[- ]trick|beat|made it|making it|lead|sniped?|notched|snuck|fir(?:ed|ing)|slipp\w+|tapp\w+|insurance|winner|hammered|scooped|finish\w*|broke|sealed|iced|cash\w+|put\b|delivered|rounded|lit the lamp|chipped in)/i;
const NOT_A_GOAL = /\b(?:penalt\w+|minors?|box|sent off|whistled|infractions?|call(?:ed)?|serv(?:ed|ing))\b/i;

const NOT_SCORING = /\b(?:saves?|stopp\w+|between the pipes|netminder|goaltender|goalie|in net|shots|crease|assists?|helpers?)\b/i;

export function recapText($) {
  // The section right after the "Game Breakdown" bar; its body is the page's only .content-card-text prose.
  const paras = $('.card-title-container .content-card-text').first().find('p').map((_, e) => clean($(e).text())).get().filter(Boolean);
  if (!paras.length) return null;
  const title = clean($('.card-title-container .content-card-text').first().parent().find('h1, h2, h3').first().text());
  const text = [title, ...paras].filter(Boolean).join('\n');
  return text.length > 80 ? text : null;
}

// rosters: { home: [{ playerId, name, number }], away: [...] }
function findMentions(text, rosters) {
  const low = fold(text);
  if (low.length !== text.length) return null; // folding must keep positions; caller passes folded-safe text
  const all = ['home', 'away'].flatMap((side) => rosters[side].map((p) => ({ ...p, side, key: fold(p.name), last: surname(p.name) })));
  const taken = new Array(text.length).fill(false);
  const out = [];
  const add = (m, len, player) => { for (let i = m; i < m + len; i++) taken[i] = true; out.push({ type: 'player', at: m, end: m + len, player }); };
  const scan = (needle, fn) => {
    if (needle.length < 3) return;
    for (const m of low.matchAll(new RegExp(`(?<![\\w'-])${reEsc(needle)}(?![\\w-])`, 'g'))) if (!taken[m.index]) fn(m.index, needle.length);
  };
  const byKey = Map.groupBy(all, (p) => p.key);
  for (const [key, ps] of [...byKey].sort((a, b) => b[0].length - a[0].length)) scan(key, (at, len) => add(at, len, ps.length === 1 ? ps[0] : null));
  // Capitalised pairs that aren't on either roster are people we can't place. They still block, so
  // their goals are never handed to the nearest name we do know.
  for (const m of text.matchAll(/(?<![\w'-])[A-Z][a-z'\u2019-]+ (?:[A-Z][a-zA-Z'\u2019-]+)(?![\w-])/g)) {
    if (taken[m.index] || taken[m.index + m[0].length - 1]) continue;
    const words = fold(m[0]).split(' ');
    if (words.some((w) => STOP.has(w.replace(/'s$/, '')) )) continue;
    if (rosters.teamWords?.has(words[0].replace(/'s$/, '')) || rosters.teamWords?.has(words[1].replace(/'s$/, ''))) continue;
    const hit = all.filter((p) => p.last === words[1].replace(/'s$/, ''));
    if (hit.length && /^(?:the|and|but|after|when|with|while|then|before|as|for|if|from|once|only|just|both|despite)$/.test(words[0])) continue;
    add(m.index, m[0].replace(/['\u2019]s$/, '').length, null);
  }
  for (const [last, ps] of Map.groupBy(all, (p) => p.last)) {
    if (!last) continue;
    // A surname shared by two kids in this game is ambiguous: never guess which one.
    scan(last, (at, len) => { if (/[A-Z]/.test(text[at])) add(at, len, ps.length === 1 ? ps[0] : null); });
  }
  return out.sort((a, b) => a.at - b.at);
}
const STOP = new Set('the and but after when with while then before as for if from once only just both despite hockey academy club league period super saturday sunday friday thursday monday tuesday wednesday city kings knights young spartan stars rebels bandits crusaders saints riggers calgary capital empty power in at on a an his her their home penalties penalty game final early late midway'.split(' '));

const NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30 };
const toSec = (t) => { const [m, s] = t.split(':').map(Number); return m * 60 + s; };

function findTimes(text) {
  const out = [];
  for (const m of text.matchAll(/(?<![\d:])(\d{1,2}):(\d{2})(?![\d:])/g)) out.push({ type: 'time', at: m.index, end: m.index + m[0].length, sec: toSec(m[0]) });
  for (const m of text.matchAll(/\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten) seconds (?:remaining|left|to play|to go|on the clock|before)/gi)) {
    out.push({ type: 'time', at: m.index, end: m.index + m[0].length, sec: NUM[m[1].toLowerCase()] ?? Number(m[1]) });
  }
  return out;
}

const sentences = (text) => {
  const out = []; let from = 0;
  for (const m of text.matchAll(/(?<=[.!?])["\u201d]?\s+(?=[A-Z"\u201c])|\n+/g)) { out.push([from, m.index]); from = m.index + m[0].length; }
  out.push([from, text.length]);
  return out.filter(([a, b]) => b > a);
};

// Does the recap describe this game? Some are attached to the wrong one.
export function recapMatchesScore(text, game) {
  const pairs = [...text.matchAll(/(?<![\d:-])(\d{1,2})\s*[-\u2013]\s*(\d{1,2})(?![\d:-])/g)].map((m) => [+m[1], +m[2]]);
  const is = ([a, b]) => (a === game.home.score && b === game.away.score) || (a === game.away.score && b === game.home.score);
  const lead = [...text.slice(0, 450).matchAll(/(?<![\d:-])(\d{1,2})\s*[-\u2013]\s*(\d{1,2})(?![\d:-])/g)].map((m) => [+m[1], +m[2]]);
  return lead.length ? lead.some(is) : pairs.some(is);
}

export function inferFromRecap(raw, game, rosters) {
  const text = raw.replace(/[\u2018\u2019]/g, "'").normalize('NFC');
  const empty = { goals: [], untimed: [] };
  if (!recapMatchesScore(text, game)) return { ...empty, rejected: 'recap score does not match the final' };
  const teamWords = new Set([game.home.name, game.away.name].flatMap((n) => fold(n).split(' ')));
  const mentions = findMentions(text, { ...rosters, teamWords });
  if (!mentions) return { ...empty, rejected: 'recap text could not be read' };
  const goals = game.events.map((e, i) => ({ ...e, i })).filter((e) => e.type === 'goal');
  const claims = new Map(); // goal event index -> [{ player, assists, basis }]
  const times = findTimes(text);
  const loose = []; // scorers placed in a period but not on a specific goal
  let period = null, cuesSeen = false, last = null;

  for (const [from, to] of sentences(text)) {
    const cues = [];
    for (const [p, re] of PERIOD_CUES) for (const m of text.slice(from, to).matchAll(new RegExp(re, 'gi'))) cues.push({ at: from + m.index, p });
    cues.sort((a, b) => a.at - b.at);
    cuesSeen ||= cues.length > 0;
    const items = [...mentions, ...times].filter((x) => x.at >= from && x.at < to).sort((a, b) => a.at - b.at);
    // role of each player in the sentence
    let prev = null;
    items.forEach((x, k) => {
      if (x.type !== 'player') { prev = x; return; }
      const gap = text.slice(prev ? prev.end : from, x.at);
      const next = items[k + 1];
      const after = text.slice(x.end, next ? next.at : to);
      const joined = prev?.type === 'player' && LIST_JOIN.test(gap);
      x.role = ASSIST_AFTER.test(after) ? 'assist'
        : SCORES_AFTER.test(after) ? 'scorer'
          : ASSIST_BEFORE.test(gap) || (joined && prev.role === 'assist') ? 'assist' : 'scorer';
      x.verb = x.role === 'scorer' && SCORES_AFTER.test(after);
      // "X and Y assisting" / "with X and Y drawing assists"
      if (x.role === 'assist' && joined && ASSIST_AFTER.test(after)) prev.role = 'assist';
      prev = x;
    });
    const periodAt = (at) => cues.filter((c) => c.at <= at).at(-1)?.p ?? cues[0]?.p ?? period;

    items.forEach((x, k) => {
      if (x.type !== 'time') return;
      const before = items.slice(0, k).findLast((y) => y.type === 'player' && y.role === 'scorer');
      const segFrom = before ? before.at : from;
      const nextScorer = items.slice(k + 1).find((y) => y.type === 'time' || (y.type === 'player' && y.role === 'scorer'));
      const segTo = nextScorer ? nextScorer.at : to;
      const pick = (list) => {
        const same = list.filter((e) => toSec(e.time) === x.sec);
        if (same.length < 2) return same[0] ?? null;
        const p = periodAt(x.at); const inP = same.filter((e) => e.period === p);
        return inP.length === 1 ? inP[0] : null;
      };
      const goal = pick(goals);
      const near = text.slice(segFrom, Math.min(segTo, x.end + 60));
      if (!goal || (NOT_A_GOAL.test(near) && !GOAL_WORD.test(near))) return;
      // "At 13:21, Gavin scored": nobody named before the clock time, so the next name is the scorer
      const who = before ?? (nextScorer?.type === 'player' && !/[;]/.test(text.slice(x.end, nextScorer.at)) ? nextScorer : null);
      if (!who?.player) return;
      if (who.player.side !== goal.side || !GOAL_WORD.test(text.slice(from, to))) return;
      const end = items.slice(Math.max(k, items.indexOf(who)) + 1).find((y) => y.type === 'time' || (y.type === 'player' && y.role === 'scorer'))?.at ?? to;
      const start = Math.min(who.at, x.at);
      const assists = items.filter((y) => y.type === 'player' && y.role === 'assist' && y.at > start && y.at < end).map((y) => y.player);
      push(claims, goal.i, { player: who.player, basis: 'time', assists });
      who.goal = goal;
    });

    // Goals with no clock time, but pinned to exactly one timeline goal some other way.
    items.forEach((x, k) => {
      if (x.type !== 'player') return;
      if (x.goal) { last = x.goal; return; }
      if (!x.player || !x.verb) return;
      const end = items.slice(k + 1).find((y) => y.type === 'player' && y.role === 'scorer')?.at ?? to;
      if (items.some((y) => y.type === 'time' && y.at > x.at && y.at < end)) return; // has a time that didn't check out
      const seg = text.slice(x.at, end), p = periodAt(x.at);
      const lead = text.slice(items[k - 1]?.end ?? from, x.at);
      const mine = goals.filter((e) => e.side === x.player.side);
      const only = (list) => (list.length === 1 ? list[0] : null);
      const later = (lead + ' ' + seg).match(/\b(\d{1,3}|ten|eleven|twelve|thirteen|twenty|thirty|[a-z]+) seconds (?:later|after|apart)/i);
      const gap = later && (NUM[later[1].toLowerCase()] ?? Number(later[1]));
      const firstHere = !items.slice(0, k).some((y) => y.type === 'player' && y.role === 'scorer' && y.verb);
      let goal = null, basis = null;
      const take = (g, b) => { if (!goal && g) { goal = g; basis = b; } };
      if (later) take(gap && last ? only(mine.filter((e) => e.period === last.period && toSec(last.time) - toSec(e.time) === gap)) : null, 'interval');
      else {
        if (/game[- ]winn/i.test(seg)) take(only(mine.filter((e) => e.tags?.includes('GWG'))), 'game-winner');
        if (/open(?:ed|ing) the scoring|struck first|broke the ice/i.test(seg) && firstHere && goals[0]?.side === x.player.side) take(goals[0], 'first goal');
        if (p && cuesSeen) {
          const inP = mine.filter((e) => e.period === p);
          if (/short-?handed/i.test(seg)) take(only(inP.filter((e) => e.tags?.includes('SHG'))), 'shorthanded');
          else if (/power[- ]play|man advantage/i.test(seg)) take(only(inP.filter((e) => e.tags?.includes('PPG'))), 'power play');
          take(only(inP), 'only goal of the period');
        }
      }
      if (goal) {
        const assists = items.filter((y) => y.type === 'player' && y.role === 'assist' && y.at > x.at && y.at < end).map((y) => y.player);
        push(claims, goal.i, { player: x.player, basis, assists });
        last = goal;
        x.goal = goal;
      }
    });
    // Named as a scorer in a known period, but with nothing to say which goal it was.
    items.forEach((x, k) => {
      if (x.type !== 'player' || x.goal || x.role !== 'scorer' || !x.player || !cuesSeen) return;
      const end = items.slice(k + 1).find((y) => y.type === 'player' && y.role === 'scorer')?.at ?? to;
      if (items.some((y) => y.type === 'time' && y.at > x.at && y.at < end)) return; // it gave a time, and the sheet disagrees
      const around = text.slice(items[k - 1]?.end ?? from, end);
      const list = items.slice(k + 1).find((y) => y.type === 'player' && y.role === 'scorer' && y.verb);
      const listed = list && LIST_JOIN.test(text.slice(x.end, items[k + 1].at)) && items[k + 1].type === 'player';
      const named = /\b(?:goals?|markers?|tall(?:y|ies)|strikes?|followed) (?:from|by)\s*(?:#\d+\s*)?$/i.test(text.slice(from, x.at))
        || (items[k - 1]?.untimed && LIST_JOIN.test(text.slice(items[k - 1].end, x.at)));
      if (!(x.verb || listed || named) || NOT_A_GOAL.test(around) || NOT_SCORING.test(around)) return;
      x.untimed = true;
      loose.push({ player: x.player, period: periodAt(x.at), more: /\b(?:again|another|second of|twice|also added|his second|her second)\b/i.test(around), n: /\b(?:twice|two goals|a pair)\b/i.test(text.slice(x.at, end)) ? 2 : 1 });
    });
    if (cues.length) period = cues.at(-1).p;
  }

  const outGoals = [];
  for (const [i, every] of claims) {
    const timed = every.filter((c) => c.basis === 'time'), list = timed.length ? timed : every;
    // two different scorers claimed for one goal: the recap contradicts itself, credit nobody
    if (new Set(list.map((c) => c.player.playerId)).size !== 1) continue;
    const e = game.events[i], c = list[0];
    const assists = [...new Map(list.flatMap((l) => l.assists).filter((a) => a && a.side === e.side && a.playerId !== c.player.playerId).map((a) => [a.playerId, a])).values()];
    outGoals.push({ event: i, scorer: pub(c.player), assists: assists.length <= 2 ? assists.map(pub) : [], basis: c.basis });
  }
  // Place the loose ones, per team and period, only if they all fit in the goals still uncredited there.
  const untimed = [];
  for (const group of Map.groupBy(loose, (l) => `${l.player.side}|${l.period}`).values()) {
    const { player: { side }, period: p } = group[0];
    const inP = goals.filter((e) => e.side === side && e.period === p);
    const open = inP.filter((e) => !outGoals.some((o) => o.event === e.i));
    const credited = (id) => outGoals.some((o) => o.scorer.playerId === id && inP.some((e) => e.i === o.event));
    const want = [];
    for (const l of group) {
      const have = want.filter((w) => w.playerId === l.player.playerId).length;
      if ((credited(l.player.playerId) || have) && !l.more) continue; // probably the same goal told twice
      for (let n = 0; n < l.n; n++) want.push(l.player);
    }
    if (!want.length || want.length > open.length) continue;
    if (want.length === 1 && open.length === 1) outGoals.push({ event: open[0].i, scorer: pub(want[0]), assists: [], basis: 'only goal left' });
    else for (const w of want) untimed.push({ side, period: p, scorer: pub(w) });
  }
  const byEvent = (a, b) => a.event - b.event;
  return { goals: outGoals.sort(byEvent), untimed, rejected: null };
}

const pub = (p) => ({ playerId: p.playerId, number: p.number, name: p.name });
const push = (map, k, v) => map.set(k, [...(map.get(k) || []), v]);

// The `inferred` block saved on a team-only game. If the league later drops the recap, keep what an
// earlier fetch found, as long as the timeline it was checked against is the same.
export function inferFromPage(html, game, rosters, have = null) {
  const text = recapText(cheerio.load(html));
  const timeline = (g) => JSON.stringify(g.events.filter((e) => e.type === 'goal').map((e) => [e.period, e.time, e.side]));
  if (!text) {
    if (have?.inferred && timeline(have) === timeline(game)) return have.inferred;
    return { source: 'recap', goals: [], untimed: [], rejected: 'no recap published' };
  }
  const side = (s) => [...(rosters[game[s].teamId]?.values() || [])];
  return { source: 'recap', ...inferFromRecap(text, game, { home: side('home'), away: side('away') }) };
}
