// 2018 stat gallery — a deliberately simple companion to the main (2019) site: standings and
// scoring leaders for a whole division, with a team filter that narrows the tables. Two divisions
// behind a Major / Minor switch (#major / #minor links open one directly):
//   Major: data/stats.enc.json        (DIVISION=2018 node scripts/build.mjs)
//   Minor: data/minor/stats.enc.json  (DIVISION=2018minor node scripts/build.mjs)
// Encrypted with the same password + salt as the main site, so a device unlocked there opens this page.
(() => {
  const $app = document.getElementById('app');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sign = (n) => (n > 0 ? '+' + n : n < 0 ? '−' + Math.abs(n) : '0');
  const pct = (x) => (x == null ? '—' : `${(x * 100).toFixed(1)}%`);
  const short = (n) => String(n).replace(/\b(Hockey Academy|Hockey Club|Hockey|Academy)\b/g, ' ').replace(/\s+/g, ' ').trim();
  const logo = (t) => `<span class="logo">${t?.logo ? `<img src="${esc(t.logo)}" alt="" loading="lazy" onerror="this.remove()">` : ''}</span>`;
  const DIVS = {
    major: { label: '2018 Major', dir: 'data/' },
    minor: { label: '2018 Minor', dir: 'data/minor/' },
  };
  const store = {
    get: (k, d) => { try { const v = localStorage.getItem('st:g2018:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set: (k, v) => { try { localStorage.setItem('st:g2018:' + k, JSON.stringify(v)); } catch { /* private mode */ } },
  };

  // ---------------------------------------------------------------- unlock (shared key with main site)
  const KEY_STORE = 'st:siteKey';
  const b64d = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const savedKey = () => { try { return localStorage.getItem(KEY_STORE) || sessionStorage.getItem(KEY_STORE); } catch { return null; } };
  async function load(dir) {
    const enc = await fetch(dir + 'stats.enc.json', { cache: 'no-cache' });
    if (!enc.ok) { const r = await fetch(dir + 'stats.json', { cache: 'no-cache' }); if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), { status: r.status }); return r.json(); }
    const env = await enc.json(), raw = savedKey();
    if (!raw) return null;
    try {
      const key = await crypto.subtle.importKey('raw', b64d(raw), 'AES-GCM', false, ['decrypt']);
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64d(env.iv) }, key, b64d(env.ct));
      return JSON.parse(new TextDecoder().decode(pt));
    } catch { return null; } // key from an older password: unlock again on the main site
  }

  // ---------------------------------------------------------------- sortable table
  function table(el, rows, cols, { key, dir = -1 } = {}) {
    let sk = key, sd = dir;
    const draw = () => {
      const c = cols.find((x) => x.key === sk);
      const sorted = [...rows].sort((a, b) => {
        const x = c.val(a), y = c.val(b);
        if (x == null) return 1; if (y == null) return -1;
        return (typeof x === 'string' ? x.localeCompare(y) : x - y) * sd;
      });
      el.innerHTML = `<thead><tr>${cols.map((k) => `<th class="${k.cls || ''} ${k.key === sk ? 'sorted' : ''}" ${k.sort === false ? '' : `tabindex="0" data-k="${k.key}"`} ${k.key === sk ? `aria-sort="${sd > 0 ? 'ascending' : 'descending'}"` : ''} title="${esc(k.title || '')}">${k.label}</th>`).join('')}</tr></thead>
        <tbody>${sorted.length ? sorted.map((r) => `<tr>${cols.map((k) => `<td class="${k.cls || ''}">${k.html ? k.html(r) : esc(k.val(r))}</td>`).join('')}</tr>`).join('') : `<tr><td class="l empty" colspan="${cols.length}">No players yet</td></tr>`}</tbody>`;
    };
    el.addEventListener('click', (e) => {
      const th = e.target.closest('th[data-k]'); if (!th) return;
      const k = th.dataset.k, c = cols.find((x) => x.key === k);
      if (k === sk) sd = -sd; else { sk = k; sd = c.desc === false ? 1 : -1; }
      draw();
    });
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('th[data-k]')) e.target.click(); });
    draw();
  }

  // ---------------------------------------------------------------- page
  // Major / Minor switch, shown on every state of the page (loaded, locked, not built yet)
  const divBar = () => `<div class="g-div" role="group" aria-label="Division">${Object.entries(DIVS).map(([k, d]) => `<a class="btn ${k === div ? 'on' : ''}" href="#${k}" data-div="${k}" ${k === div ? 'aria-current="page"' : ''}>${d.label}</a>`).join('')}</div>`;
  let div = 'major', onClick = null; // onClick: the loaded page's click handler (replaced on each render)
  const tKey = () => (div === 'major' ? 'team' : 'team:' + div); // team ids differ per division

  function render(S) {
    const teams = S.teams, byId = new Map(teams.map((t) => [String(t.id), t]));
    let sel = String(store.get(tKey(), '') || '');
    if (sel && !byId.has(sel)) sel = '';
    const perGP = (n, gp) => (gp ? n / gp : null);
    const draw = () => {
      const tSel = sel ? byId.get(sel) : null;
      const chips = [`<button type="button" class="wkchip ${sel ? '' : 'on'}" data-t="">All teams</button>`,
        ...[...teams].sort((a, b) => short(a.name).localeCompare(short(b.name))).map((t) => `<button type="button" class="wkchip ${sel === String(t.id) ? 'on' : ''}" data-t="${esc(t.id)}">${esc(short(t.name))}</button>`)].join('');
      const skaters = S.players.filter((p) => (!p.isGoalie || p.pts > 0) && (!sel || String(p.teamId) === sel));
      const goalies = (S.goalies || []).filter((g) => !sel || String(g.teamId) === sel);
      // HSL stopped publishing player names in Nov 2026: later games add to standings, not to player stats.
      const thru = S.meta.teamOnlyGames && S.meta.playerStatsThrough
        ? new Date(...S.meta.playerStatsThrough.split('-').map((n, i) => (i === 1 ? n - 1 : +n))).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' }) : null;
      const frozen = thru ? `<div class="note frozen">Player stats are through ${esc(thru)}: the league stopped publishing player names after that. Standings are still current.</div>` : '';
      const day = (iso) => new Date(...iso.split('-').map((n, i) => (i === 1 ? n - 1 : +n))).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' });
      const movedText = (t) => `Moved ${t.moved.dir === 'in' ? 'from' : 'to'} ${t.moved.division}`;
      const moved = (sel ? [byId.get(sel)] : teams).filter((t) => t.moved);
      const movedNote = moved.length ? `<div class="note">${moved.map((t) => `<b>${esc(short(t.name))}</b> joined ${esc(t.moved.dir === 'in' ? S.meta.division : t.moved.division)} on ${esc(day(t.moved.since))}`).join(' · ')}. Records here count only games played in this division.</div>` : '';
      $app.innerHTML = `${divBar()}
        <div class="ptitle"><div><div class="k">${esc(S.meta.season)} · ${esc(S.meta.league)}</div><h1>${esc(S.meta.division)}</h1>
          <div class="s">${S.meta.gamesPlayed} of ${S.meta.gamesScheduled} games final · tap a team to filter · tap a column to sort</div></div></div>
        <div class="wkbar g-teams" role="group" aria-label="Filter by team">${chips}</div>
        <div style="margin-bottom:18px"><section class="panel"><div class="ph"><h2 class="gold">${tSel ? esc(short(tSel.name)) : 'Standings'}</h2><span class="meta">${tSel ? `${tSel.rank} of ${teams.length} in division` : `${teams.length} teams`}</span></div><div class="tw"><table id="g-st"></table></div>${movedNote}</section></div>
        <div style="margin-bottom:18px"><section class="panel"><div class="ph"><h2 class="${tSel ? 'gold' : ''}">Scoring leaders</h2><span class="meta">${skaters.length} players${tSel ? ` · ${esc(short(tSel.name))}` : ''}</span></div><div class="tw"><table id="g-sk"></table></div>${frozen}</section></div>
        <div style="margin-bottom:18px"><section class="panel"><div class="ph"><h2 class="${tSel ? 'gold' : ''}">Goalies</h2><span class="meta">${goalies.length} goalies${tSel ? ` · ${esc(short(tSel.name))}` : ''}</span></div><div class="tw"><table id="g-gl"></table></div>
          <div class="g-dn" id="g-dn" hidden></div>
          ${frozen}
          <div class="note">${GOALIE_NOTE}</div></section></div>`;
      table(document.getElementById('g-st'), sel ? [byId.get(sel)] : teams, [
        { key: 'rank', label: '#', cls: 'rkc', val: (t) => t.rank, desc: false },
        { key: 'name', label: 'Team', cls: 'l', val: (t) => t.name, desc: false, html: (t) => `<span class="tn">${logo(t)}<span class="full">${esc(t.name)}</span><span class="cd">${esc(short(t.name))}</span></span>${t.moved ? `<span class="sub2">${esc(movedText(t))}</span>` : ''}` },
        { key: 'gp', label: 'GP', val: (t) => t.gp },
        { key: 'w', label: 'W', val: (t) => t.w }, { key: 'l', label: 'L', val: (t) => t.l }, { key: 't', label: 'T', cls: 'hm', val: (t) => t.t },
        { key: 'pts', label: 'PTS', val: (t) => t.pts, html: (t) => `<span class="pts">${t.pts}</span>` },
        { key: 'gf', label: 'GF', cls: 'hm', val: (t) => t.gf }, { key: 'ga', label: 'GA', cls: 'hm', val: (t) => t.ga },
        { key: 'diff', label: 'DIFF', val: (t) => t.diff, html: (t) => `<span class="${t.diff > 0 ? 'pos' : t.diff < 0 ? 'neg' : ''}">${sign(t.diff)}</span>` },
        { key: 'pp', label: 'PP%', cls: 'hm', val: (t) => t.ppPct, html: (t) => pct(t.ppPct) },
        { key: 'pk', label: 'PK%', cls: 'hm', val: (t) => t.pkPct, html: (t) => pct(t.pkPct) },
        { key: 'pim', label: 'PIM', cls: 'hm', val: (t) => t.pim },
        { key: 'pimpg', label: 'PIM/GP', val: (t) => perGP(t.pim, t.gp), html: (t) => (t.gp ? (t.pim / t.gp).toFixed(1) : '—'), title: 'Penalty minutes per game' },
        { key: 'l5', label: 'L5', cls: 'hm', sort: false, val: (t) => t.last5 || '', html: (t) => `<span class="g-l5">${esc((t.last5 || '–').split('').join(' '))}</span>` },
      ], { key: 'rank', dir: 1 });
      table(document.getElementById('g-sk'), skaters, [
        { key: 'name', label: 'Player', cls: 'l', val: (p) => p.name, desc: false, html: (p) => `${esc(p.name)}<span class="sub2">#${esc(p.number)}${sel ? '' : ` · ${esc(short(byId.get(String(p.teamId))?.name || p.team || ''))}`}</span>` },
        { key: 'gp', label: 'GP', val: (p) => p.gp },
        { key: 'g', label: 'G', val: (p) => p.g }, { key: 'a', label: 'A', val: (p) => p.a },
        { key: 'pts', label: 'PTS', val: (p) => p.pts, html: (p) => `<span class="pts">${p.pts}</span>` },
        { key: 'ppgp', label: 'P/GP', title: 'Points per game', val: (p) => p.ptsPerGame, html: (p) => (p.ptsPerGame ?? 0).toFixed(2) },
        { key: 'ppg', label: 'PPG', cls: 'hm', val: (p) => p.ppg, title: 'Power-play goals' },
        { key: 'pim', label: 'PIM', val: (p) => p.pim, title: 'Penalty minutes' },
      ], { key: 'pts' });
      // Same goalie-sheet checks as the main site (build.mjs): partial = stat based on fewer games
      // than played; ⓘ lists which games were left out or assumed (tap to show, works on phones).
      const partial = (n, of) => (n < of ? `<small class="part" title="Based on ${n} of ${of} games">${n}/${of}</small>` : '');
      table(document.getElementById('g-gl'), goalies, [
        { key: 'name', label: 'Goalie', cls: 'l', val: (g) => g.name, desc: false, html: (g) => `${esc(g.name)}${g.flags?.length ? `<button type="button" class="dq g-dq" data-g="${esc(g.id)}" aria-label="Data notes for ${esc(g.name)}">ⓘ</button>` : ''}<span class="sub2">#${esc(g.number)}${sel ? '' : ` · ${esc(short(byId.get(String(g.teamId))?.name || g.team || ''))}`}</span>` },
        { key: 'gp', label: 'GP', val: (g) => g.gp },
        { key: 'rec', label: 'W-L-T', cls: 'hm', val: (g) => g.w * 2 + g.t, html: (g) => `${g.w}-${g.l}-${g.t}` },
        { key: 'min', label: 'MIN', cls: 'hm', val: (g) => g.seconds, html: (g) => g.minutes },
        { key: 'sa', label: 'SA', cls: 'hm', val: (g) => g.shots, title: 'Shots against' },
        { key: 'ga', label: 'GA', val: (g) => g.ga },
        { key: 'sv', label: 'SV%', val: (g) => g.svPct, html: (g) => `<span class="pts" style="font-size:16px">${rate(g.svPct)}</span>${partial(g.gpSv, g.gp)}` },
        { key: 'gaa', label: 'GAA', val: (g) => g.gaa, desc: false, html: (g) => `${g.gaa == null ? '—' : g.gaa.toFixed(2)}${partial(g.gpGaa, g.gp)}`, title: `Goals against per full ${S.meta.regulationMinutes}-minute game` },
        { key: 'so', label: 'SO', cls: 'hm', val: (g) => g.so, title: 'Shutouts' },
      ], { key: 'min' });
    };
    const GOALIE_NOTE = `Goalie lines are volunteer-entered and checked against each game sheet: games where goals against don’t match the score, shots don’t match the shots table, or minutes are missing are left out of save % and GAA (tap ⓘ for which games). W-L-T goes to the goalie with the most minutes. ${esc(S.meta.division)} games are counted as ${S.meta.regulationMinutes} minutes.`;
    const rate = (x) => (x == null ? '—' : x >= 1 ? '1.000' : x.toFixed(3).replace(/^0/, ''));
    const gameDate = (d) => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    onClick = (e) => {
      const c = e.target.closest('.g-teams [data-t]');
      if (c) { sel = c.dataset.t; store.set(tKey(), sel); draw(); return; }
      const b = e.target.closest('.g-dq'); if (!b) return;
      const g = (S.goalies || []).find((x) => String(x.id) === b.dataset.g), box = document.getElementById('g-dn');
      if (!g || !box) return;
      if (!box.hidden && box.dataset.g === b.dataset.g) { box.hidden = true; return; }
      box.dataset.g = b.dataset.g; box.hidden = false;
      box.innerHTML = `<b>Data notes — ${esc(g.name)}</b> <span class="muted">Save % from ${g.gpSv} of ${g.gp} games · GAA from ${g.gpGaa} of ${g.gp}</span><ul>${g.flags.map((f) => `<li>${esc(gameDate(f.date))} vs ${esc(short(byId.get(String(f.opp))?.name || ''))}: ${f.notes.map(esc).join('; ')}</li>`).join('')}</ul>`;
      box.scrollIntoView({ block: 'nearest' });
    };
    draw();
    const upd = new Date(S.meta.updatedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    document.getElementById('upd').textContent = `${S.meta.league} · ${S.meta.season} · Updated ${upd}`;
    document.getElementById('foot').innerHTML = `Unofficial stats built from the <a class="lnk" href="${esc(S.meta.sourceUrl)}" target="_blank" rel="noopener">${esc(S.meta.league)}</a> published game sheets · ${S.meta.gamesPlayed} of ${S.meta.gamesScheduled} games final · <a class="lnk" href="../">2019 Major site</a>`;
  }

  $app.addEventListener('click', (e) => { if (onClick) onClick(e); });
  let seq = 0; // ignore a slow load that finishes after the user already switched division
  function go() {
    const h = location.hash.slice(1);
    div = DIVS[h] ? h : DIVS[store.get('div')] ? store.get('div') : 'major';
    store.set('div', div);
    document.getElementById('upd').textContent = ''; document.getElementById('foot').textContent = '';
    onClick = null;
    const my = ++seq, d = DIVS[div];
    document.title = `${d.label} Stats`;
    $app.innerHTML = `${divBar()}<div class="loading">Loading ${esc(d.label)} stats…</div>`;
    load(d.dir)
      .then((S) => {
        if (my !== seq) return;
        if (S) return render(S);
        $app.innerHTML = `${divBar()}<div class="ptitle"><div><div class="k">Team access</div><h1>Unlock first</h1>
          <div class="s">These stats use the same team password as the 2019 Major site.</div></div></div>
          <p><a class="btn on" href="../">Unlock on the main site →</a></p><p class="note" style="padding-left:0">Then come back to this page (or use the "2018 stats" link at the bottom of the main site).</p>`;
      })
      .catch((err) => {
        if (my !== seq) return;
        $app.innerHTML = err.status === 404
          ? `${divBar()}<div class="ptitle"><div><div class="k">Coming soon</div><h1>No ${esc(d.label)} stats yet</h1><div class="s">They appear after the next nightly update.</div></div></div>`
          : `${divBar()}<div class="ptitle"><div><div class="k">Error</div><h1>Couldn't load stats</h1><div class="s">${esc(err.message)}</div></div></div>`;
      });
  }
  window.addEventListener('hashchange', go);
  go();
})();
