/* Repo Forecast report: renders the embedded JSON. No dependencies. */
(function () {
  'use strict';
  const D = JSON.parse(document.getElementById('forecast-data').textContent);
  const $ = (sel) => document.querySelector(sel);
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const fmt = new Intl.NumberFormat('en-US');
  const n = (x) => fmt.format(Math.round(x));
  const pct = (x, d = 0) => `${(x * 100).toFixed(d)}%`;
  const date = (ts) => (ts ? new Date(ts).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }) : '—');
  const ago = (ts) => {
    if (!ts) return 'never';
    const days = Math.round((D.repo.asOf - ts) / 86400000);
    if (days < 1) return 'same day';
    if (days < 60) return `${days}d before`;
    if (days < 730) return `${Math.round(days / 30)}mo before`;
    return `${(days / 365).toFixed(1)}y before`;
  };
  const base = (p) => p.slice(p.lastIndexOf('/') + 1);
  const WEATHER = {
    storm: { icon: '⛈️', label: 'Thunderstorm' },
    rain: { icon: '🌧️', label: 'Rain' },
    cloudy: { icon: '⛅', label: 'Cloudy' },
    fair: { icon: '🌤️', label: 'Fair' },
    sunny: { icon: '☀️', label: 'Sunny' },
  };
  const files = D.files;
  const byPath = new Map(files.map((f) => [f.path, f]));

  // ---------- colour ----------
  // One-hue sequential ramp (light -> dark); darker = stormier.
  const RAMP_LIGHT = ['#e4effc', '#b6d5f8', '#84b9f3', '#519ced', '#257de0', '#1b64be', '#0f4a96', '#0e3d7e'];
  // Dark mode: low values recede into the surface, high values get brighter.
  const RAMP_DARK = ['#1e2733', '#123a6e', '#0f4a96', '#1b64be', '#2370cd', '#338ced', '#6aabf1', '#9dc8f7'];
  const isDark = () => getComputedStyle(document.documentElement).colorScheme === 'dark';
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  function ramp(t) {
    const r = isDark() ? RAMP_DARK : RAMP_LIGHT;
    t = Math.max(0, Math.min(1, t)) * (r.length - 1);
    const i = Math.min(r.length - 2, Math.floor(t));
    const a = hex(r[i]);
    const b = hex(r[i + 1]);
    const f = t - i;
    return `rgb(${a.map((v, k) => Math.round(v + (b[k] - v) * f)).join(',')})`;
  }
  function inkOn(rgb) {
    const [r, g, b] = rgb.match(/\d+/g).map(Number);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 150 ? '#191919' : '#ffffff';
  }
  const MODES = {
    risk: { label: 'Storm risk', value: (f) => f.risk / 100, lo: 'calm', hi: 'storm' },
    churn: { label: 'Change rate', value: (f) => f.components.churnRank, lo: 'rarely', hi: 'constantly' },
    complexity: { label: 'Complexity', value: (f) => f.components.complexityRank, lo: 'simple', hi: 'complex' },
    ownership: {
      label: 'Single owner',
      value: (f) => (f.authors.length > 0 ? f.ownership : 0),
      lo: 'shared',
      hi: 'one person',
    },
  };
  let mode = 'risk';

  // ---------- tooltip ----------
  const tip = $('#tooltip');
  function showTip(html, ev) {
    tip.innerHTML = html;
    tip.classList.add('on');
    moveTip(ev);
  }
  function moveTip(ev) {
    const pad = 14;
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    let x = ev.clientX + pad;
    let y = ev.clientY + pad;
    if (x + w > innerWidth - 8) x = ev.clientX - w - pad;
    if (y + h > innerHeight - 8) y = ev.clientY - h - pad;
    tip.style.left = `${x}px`;
    tip.style.top = `${y}px`;
  }
  const hideTip = () => tip.classList.remove('on');
  const fileTip = (f) => `
    <div class="t">${esc(f.path)}</div>
    <div style="margin:4px 0 6px">${WEATHER[f.weather].icon} ${WEATHER[f.weather].label} · risk <b>${f.risk}</b></div>
    <div class="row"><span>Commits</span><b>${n(f.revisions)}</b></div>
    <div class="row"><span>Bug-fix commits</span><b>${n(f.fixes)}</b></div>
    <div class="row"><span>Lines of code</span><b>${n(f.loc)}</b></div>
    <div class="row"><span>Authors</span><b>${n(f.authors.length)}</b></div>
    <div class="row"><span>Last change</span><b>${ago(f.lastChange)}</b></div>`;

  // ---------- hero ----------
  function renderHero() {
    const c = D.totals.climate;
    $('#repo-name').textContent = `· ${D.repo.name}`;
    $('#climate-icon').textContent = c.weather.icon;
    $('#climate-title').textContent = `${c.weather.label} in ${D.repo.name}`;
    $('#climate-sub').textContent =
      `${pct(c.fixRatio)} of the last ${n(c.commits)} commits (${n(c.days)} days) were bug fixes · as of ${date(D.repo.asOf)}`;
    const wc = D.totals.weatherCounts;
    const top = files[0];
    const parts = [];
    if (top) {
      parts.push(
        `<b>${wc.storm}</b> storm cell${wc.storm === 1 ? '' : 's'} and <b>${wc.rain}</b> rain area${wc.rain === 1 ? '' : 's'} today.`,
      );
      parts.push(`Strongest over <code>${esc(top.path)}</code> (risk ${top.risk}).`);
    }
    if (D.skill && !D.skill.skipped && D.skill.lift)
      parts.push(
        `Back-tested: our top ${D.skill.topK} files were <b>${D.skill.lift.toFixed(1)}×</b> more likely to need a fix.`,
      );
    $('#headline').innerHTML = parts.join(' ');
    const k = D.knowledge;
    const stats = [
      [n(D.totals.files), 'source files'],
      [n(D.totals.loc), 'lines of code'],
      [n(D.totals.commits), 'commits analysed'],
      [n(D.totals.authors), 'contributors'],
      [n(D.totals.fixCommits), 'bug-fix commits'],
      [k.busFactor, `bus factor ${k.busFactor <= 1 ? '⚠️' : ''}`],
    ];
    $('#stats').innerHTML = stats
      .map(([v, l]) => `<div class="stat"><div class="v">${v}</div><div class="l">${l}</div></div>`)
      .join('');
  }

  // ---------- treemap ----------
  function buildTree() {
    const root = { name: '', path: '', children: new Map(), files: [], value: 0 };
    for (const f of files) {
      const parts = f.path.split('/');
      let node = root;
      for (let i = 0; i < parts.length - 1; i++) {
        if (!node.children.has(parts[i])) {
          node.children.set(parts[i], {
            name: parts[i],
            path: parts.slice(0, i + 1).join('/'),
            children: new Map(),
            files: [],
            value: 0,
            parent: node,
          });
        }
        node = node.children.get(parts[i]);
      }
      node.files.push(f);
    }
    (function sum(node) {
      node.value = node.files.reduce((s, f) => s + Math.max(1, f.loc), 0);
      for (const c of node.children.values()) node.value += sum(c);
      return node.value;
    })(root);
    return root;
  }
  const tree = buildTree();
  let zoom = tree;

  // Squarified treemap (Bruls, Huizing & van Wijk).
  function squarify(items, x, y, w, h) {
    const out = [];
    const total = items.reduce((s, it) => s + it.value, 0);
    if (!total || w <= 0 || h <= 0) return out;
    const scale = (w * h) / total;
    const rest = items.map((it) => ({ it, area: it.value * scale }));
    let row = [];
    const worst = (r, side) => {
      const s = r.reduce((a, b) => a + b.area, 0);
      let max = 0;
      for (const { area } of r) max = Math.max(max, (side * side * area) / (s * s), (s * s) / (side * side * area));
      return max;
    };
    const layoutRow = (r) => {
      const s = r.reduce((a, b) => a + b.area, 0);
      if (w >= h) {
        const cw = s / h;
        let cy = y;
        for (const { it, area } of r) {
          const ch = area / cw;
          out.push({ it, x, y: cy, w: cw, h: ch });
          cy += ch;
        }
        x += cw;
        w -= cw;
      } else {
        const ch = s / w;
        let cx = x;
        for (const { it, area } of r) {
          const cw = area / ch;
          out.push({ it, x: cx, y, w: cw, h: ch });
          cx += cw;
        }
        y += ch;
        h -= ch;
      }
    };
    while (rest.length) {
      const side = Math.min(w, h);
      const next = rest[0];
      if (!row.length || worst([...row, next], side) <= worst(row, side)) {
        row.push(rest.shift());
      } else {
        layoutRow(row);
        row = [];
      }
    }
    if (row.length) layoutRow(row);
    return out;
  }

  function collapse(node) {
    while (node.children.size === 1 && node.files.length === 0) node = [...node.children.values()][0];
    return node;
  }

  function renderTreemap() {
    const box = $('#treemap');
    const W = box.clientWidth;
    const H = box.clientHeight;
    const parts = [];
    const value = MODES[mode].value;
    function draw(node, x, y, w, h, depth) {
      const kids = [
        ...[...node.children.values()].map((c) => ({ kind: 'dir', node: collapse(c), label: c.name, value: c.value })),
        ...node.files.map((f) => ({ kind: 'file', f, value: Math.max(1, f.loc) })),
      ].sort((a, b) => b.value - a.value);
      for (const cell of squarify(kids, x, y, w, h)) {
        const { it } = cell;
        if (it.kind === 'file') {
          const fill = ramp(value(it.f));
          parts.push(
            `<rect class="leaf" data-path="${esc(it.f.path)}" x="${cell.x.toFixed(1)}" y="${cell.y.toFixed(1)}" width="${Math.max(0, cell.w).toFixed(1)}" height="${Math.max(0, cell.h).toFixed(1)}" fill="${fill}" rx="3"></rect>`,
          );
          if (cell.w > 64 && cell.h > 18) {
            const label = base(it.f.path);
            const max = Math.floor((cell.w - 8) / 6.6);
            parts.push(
              `<text class="leaf-label" x="${(cell.x + 5).toFixed(1)}" y="${(cell.y + 14).toFixed(1)}" fill="${inkOn(fill)}">${esc(label.length > max ? label.slice(0, max - 1) + '…' : label)}</text>`,
            );
          }
        } else {
          const header = cell.w > 50 && cell.h > 36 && depth < 2 ? 18 : 0;
          const name = it.node.path.slice(node.path ? node.path.length + 1 : 0);
          if (header) {
            const max = Math.floor((cell.w - 8) / 6.8);
            const text = name + '/';
            parts.push(
              `<rect class="folder-hit" data-dir="${esc(it.node.path)}" x="${cell.x}" y="${cell.y}" width="${cell.w}" height="${header}"></rect>`,
              `<text class="folder-label" data-dir="${esc(it.node.path)}" x="${(cell.x + 4).toFixed(1)}" y="${(cell.y + 13).toFixed(1)}">${esc(text.length > max ? text.slice(0, max - 1) + '…' : text)}</text>`,
            );
          }
          draw(it.node, cell.x + 1, cell.y + header, cell.w - 2, cell.h - header - 1, depth + 1);
        }
      }
    }
    draw(zoom, 0, 0, W, H, 0);
    box.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${parts.join('')}</svg>`;

    // breadcrumbs
    const trail = [];
    for (let node = zoom; node; node = node.parent) trail.unshift(node);
    $('#crumbs').innerHTML = trail
      .map((node, i) =>
        i === trail.length - 1
          ? `<span>${esc(node.name || D.repo.name)}</span>`
          : `<button type="button" data-crumb="${esc(node.path)}">${esc(node.name || D.repo.name)}</button>`,
      )
      .join(' / ');

    const m = MODES[mode];
    const stops = Array.from({ length: 9 }, (_, i) => ramp(i / 8)).join(',');
    $('#legend').innerHTML = `<span>${m.lo}</span><span class="ramp" style="background:linear-gradient(90deg,${stops})"></span><span>${m.hi}</span>`;
  }
  function findDir(path) {
    let node = tree;
    if (!path) return tree;
    for (const part of path.split('/')) node = node.children.get(part) || node;
    return node;
  }
  $('#treemap').addEventListener('mousemove', (ev) => {
    const p = ev.target.getAttribute('data-path');
    if (p) showTip(fileTip(byPath.get(p)), ev);
    else if (ev.target.getAttribute('data-dir')) {
      const d = findDir(ev.target.getAttribute('data-dir'));
      showTip(`<div class="t">${esc(d.path)}/</div><div class="muted">${n(d.value)} lines · click to zoom in</div>`, ev);
    } else hideTip();
  });
  $('#treemap').addEventListener('mouseleave', hideTip);
  $('#treemap').addEventListener('click', (ev) => {
    const p = ev.target.getAttribute('data-path');
    if (p) return openDrawer(p);
    const d = ev.target.getAttribute('data-dir');
    if (d) {
      zoom = findDir(d);
      hideTip();
      renderTreemap();
    }
  });
  $('#crumbs').addEventListener('click', (ev) => {
    const c = ev.target.getAttribute('data-crumb');
    if (c === null) return;
    zoom = findDir(c);
    renderTreemap();
  });
  $('#color-mode').addEventListener('click', (ev) => {
    const m = ev.target.getAttribute('data-mode');
    if (!m) return;
    mode = m;
    for (const b of $('#color-mode').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b === ev.target));
    renderTreemap();
  });

  // ---------- sparkline ----------
  function spark(values, w = 96, h = 26) {
    const max = Math.max(1, ...values);
    const step = w / (values.length - 1 || 1);
    const pts = values.map((v, i) => `${(i * step).toFixed(1)},${(h - 2 - (v / max) * (h - 4)).toFixed(1)}`).join(' ');
    return `<svg class="spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-label="Commits per month, last 12 months"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
  }

  // ---------- storms ----------
  function renderStorms() {
    const list = files.slice(0, 9);
    $('#storm-list').innerHTML = list
      .map(
        (f) => `
      <button class="storm" type="button" data-open="${esc(f.path)}">
        <div class="wx">${WEATHER[f.weather].icon}<small class="risk-pill">${f.risk}</small></div>
        <div>
          <div class="p">${esc(base(f.path))}</div>
          <div class="dir">${esc(f.path.slice(0, -base(f.path).length) || './')}</div>
          <ul>${f.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
          <div class="spark-row" title="Commits per month, last 12 months">${spark(f.monthly, 120, 22)}<span>12-month activity</span></div>
        </div>
      </button>`,
      )
      .join('');
  }

  // ---------- skill ----------
  function renderSkill() {
    const s = D.skill;
    if (!s || s.skipped) {
      $('#skill-intro').textContent = 'Not enough history to back-test this repository.';
      $('#skill-body').innerHTML = `<p class="note">Reason: ${esc(s ? s.reason : 'disabled')}. Repo Forecast needs at least 30 commits before the test window and a few bug fixes inside it.</p>`;
      return;
    }
    $('#skill-intro').innerHTML = `We rewound the repository to <b>${date(s.cutoff)}</b>, ran the same model using only what was known then, and checked which files actually received bug fixes over the next ${s.horizonDays} days (${n(s.fixCommits)} fix commits touching ${n(s.filesWithFutureFixes)} of ${n(s.files)} files).`;
    const aucBar = (label, v, color) =>
      `<span>${label}</span><span class="bar"><i style="width:${v === null ? 0 : (v * 100).toFixed(1)}%;background:${color}"></i></span><b class="num">${v === null ? '—' : v.toFixed(2)}</b>`;
    $('#skill-body').innerHTML = `
      <div class="skill-grid">
        <div class="stat"><div class="v">${s.lift ? s.lift.toFixed(1) + '×' : '—'}</div><div class="l">more likely to need a fix than an average file (top ${s.topK} files)</div></div>
        <div class="stat"><div class="v">${s.hits} / ${s.topK}</div><div class="l">top-ranked files that really got a bug fix</div></div>
        <div class="stat"><div class="v">${s.top20Capture === null ? '—' : pct(s.top20Capture)}</div><div class="l">of later bug-fix work landed in the riskiest 20% of files</div></div>
        <div class="stat"><div class="v">${s.auc === null ? '—' : s.auc.toFixed(2)}</div><div class="l">ranking quality (AUC, 0.5 = coin flip, 1 = perfect)</div></div>
      </div>
      <div class="compare">
        ${aucBar('Repo Forecast', s.auc, 'var(--accent)')}
        ${aucBar('File size only', s.aucSizeOnly, 'var(--text-2)')}
        ${aucBar('Coin flip', 0.5, 'var(--border)')}
      </div>
      <h4 class="note" style="margin:18px 0 6px">What it predicted on ${date(s.cutoff)}</h4>
      <table><thead><tr><th>File</th><th class="num">Risk then</th><th class="num">Fix commits after</th></tr></thead><tbody>
      ${s.topFiles
        .map(
          (t) =>
            `<tr><td class="mono">${esc(t.path)}</td><td class="num">${t.risk}</td><td class="num">${t.futureFixes ? `<span class="badge hot">✓ ${t.futureFixes}</span>` : '<span class="muted">0</span>'}</td></tr>`,
        )
        .join('')}
      </tbody></table>
      <p class="note">Small samples are noisy: read the lift together with the hit count above.</p>`;
  }

  // ---------- fronts ----------
  let frontFilter = 'hidden';
  function renderFronts() {
    const list = D.coupling.filter((c) => frontFilter === 'all' || c.hidden);
    if (!list.length) {
      $('#front-list').innerHTML = `<p class="note">No ${frontFilter === 'hidden' ? 'hidden ' : ''}change coupling found. Nice and tidy.</p>`;
      return;
    }
    $('#front-list').innerHTML = list
      .slice(0, 15)
      .map(
        (c) => `
      <div class="front">
        <div>
          <div class="pair"><a href="#" data-open="${esc(c.a)}">${esc(c.a)}</a><span class="arrow">⇄</span><a href="#" data-open="${esc(c.b)}">${esc(c.b)}</a></div>
          <div class="meter" title="Changed together in ${pct(c.degree)} of their commits"><i style="width:${pct(Math.min(1, c.degree))}"></i></div>
        </div>
        <div style="text-align:right">
          <div><b>${n(c.shared)}</b> <span class="muted">shared commits · ${pct(c.degree)}</span></div>
          <div style="margin-top:4px">${c.hidden ? '<span class="badge warn">no import link</span>' : '<span class="badge">imports</span>'} ${c.sameDir ? '' : '<span class="badge">cross-folder</span>'}</div>
        </div>
      </div>`,
      )
      .join('');
  }
  $('#front-filter').addEventListener('click', (ev) => {
    const f = ev.target.getAttribute('data-f');
    if (!f) return;
    frontFilter = f;
    for (const b of $('#front-filter').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b === ev.target));
    renderFronts();
  });

  // ---------- knowledge ----------
  function renderKnowledge() {
    const k = D.knowledge;
    const bf = (v) => `<span class="badge ${v <= 1 ? 'hot' : v === 2 ? 'warn' : 'ok'}">${v <= 1 ? '⚠️ ' : ''}${v}</span>`;
    $('#folders').innerHTML = `<table><thead><tr><th>Folder</th><th class="num">Files</th><th class="num">Lines</th><th class="num">Bus factor</th><th>Main authors</th></tr></thead><tbody>
      ${k.folders
        .slice(0, 12)
        .map(
          (f) =>
            `<tr><td class="mono">${esc(f.folder)}</td><td class="num">${n(f.files)}</td><td class="num">${n(f.loc)}</td><td class="num">${bf(f.busFactor)}</td><td>${f.topAuthors.map((a) => `${esc(a.name)}${a.gone ? ' <span title="No commits in 6 months">⚠️</span>' : ''}`).join(', ')}</td></tr>`,
        )
        .join('')}</tbody></table>`;
    $('#islands').innerHTML = k.islands.length
      ? `<table><thead><tr><th>File</th><th>Owner</th><th class="num">Share</th></tr></thead><tbody>
      ${k.islands
        .map(
          (i) =>
            `<tr class="clickable" data-open="${esc(i.path)}"><td class="mono">${esc(i.path)}</td><td style="white-space:nowrap">${esc(i.owner)}${i.ownerGone ? ' <span title="No commits in 6 months">⚠️</span>' : ''}</td><td class="num">${pct(i.share)}</td></tr>`,
        )
        .join('')}</tbody></table>`
      : '<p class="note">No knowledge islands. Knowledge is well spread.</p>';
  }

  // ---------- timeline ----------
  function bars(values, color, label, unit) {
    const W = 520;
    const H = 70;
    const max = Math.max(1, ...values);
    const bw = W / values.length;
    const weekStart = (i) => D.repo.asOf - (values.length - 1 - i) * 7 * 86400000;
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" width="100%" height="${H}" role="img" aria-label="${label}">
      <line x1="0" y1="${H - 0.5}" x2="${W}" y2="${H - 0.5}" stroke="var(--border)" stroke-width="1"/>
      ${values
        .map((v, i) => {
          const h = v ? Math.max(2, (v / max) * (H - 4)) : 0;
          return `<g data-tip="${esc(`Week of ${date(weekStart(i))}: ${v} ${unit}`)}"><rect x="${i * bw}" y="0" width="${bw}" height="${H}" fill="transparent"/>${h ? `<rect x="${(i * bw + 1).toFixed(2)}" y="${(H - h).toFixed(2)}" width="${Math.max(1, bw - 2).toFixed(2)}" height="${h.toFixed(2)}" fill="${color}" rx="1.5"/>` : ''}</g>`;
        })
        .join('')}</svg>`;
  }
  function renderTimeline() {
    const t = D.timeline;
    const sum = (a) => a.reduce((s, x) => s + x, 0);
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
    const accent2 = getComputedStyle(document.documentElement).getPropertyValue('--accent-2').trim();
    $('#timeline').innerHTML = `
      <div class="tl-row"><div class="tl-label"><b>${n(sum(t.commits))}</b>commits</div>${bars(t.commits, accent, 'Commits per week', 'commits')}</div>
      <div class="tl-row"><div class="tl-label"><b>${n(sum(t.fixes))}</b>bug fixes</div>${bars(t.fixes, accent2, 'Bug-fix commits per week', 'bug-fix commits')}</div>
      <div class="tl-axis"><span>${date(D.repo.asOf - (t.weeks - 1) * 7 * 86400000)}</span><span>${date(D.repo.asOf)}</span></div>`;
  }
  $('#timeline').addEventListener('mousemove', (ev) => {
    const g = ev.target.closest('[data-tip]');
    if (g) showTip(esc(g.getAttribute('data-tip')), ev);
    else hideTip();
  });
  $('#timeline').addEventListener('mouseleave', hideTip);

  // ---------- table ----------
  const COLS = [
    { key: 'weather', label: '', get: (f) => f.risk, html: (f) => WEATHER[f.weather].icon },
    { key: 'path', label: 'File', get: (f) => f.path, html: (f) => `<span class="mono">${esc(f.path)}</span>`, text: true },
    { key: 'risk', label: 'Risk', get: (f) => f.risk, num: true },
    { key: 'revisions', label: 'Commits', get: (f) => f.revisions, num: true },
    { key: 'fixes', label: 'Fixes', get: (f) => f.fixes, num: true },
    { key: 'loc', label: 'Lines', get: (f) => f.loc, num: true },
    { key: 'complexity', label: 'Complexity', get: (f) => f.complexity, num: true },
    { key: 'authors', label: 'Authors', get: (f) => f.authors.length, num: true },
    { key: 'ownership', label: 'Top owner', get: (f) => f.ownership, html: (f) => (f.authors.length ? pct(f.ownership) : '—'), num: true },
    { key: 'lastChange', label: 'Last change', get: (f) => f.lastChange || 0, html: (f) => ago(f.lastChange), num: true },
  ];
  let sortKey = 'risk';
  let sortDir = -1;
  function renderTable() {
    const q = $('#file-search').value.trim().toLowerCase();
    const col = COLS.find((c) => c.key === sortKey);
    const rows = files
      .filter((f) => !q || f.path.toLowerCase().includes(q))
      .sort((a, b) => {
        const x = col.get(a);
        const y = col.get(b);
        return (col.text ? String(x).localeCompare(String(y)) : x - y) * sortDir;
      });
    $('#file-count').textContent = `${n(rows.length)} of ${n(files.length)} files`;
    $('#file-table').innerHTML = `<thead><tr>${COLS.map(
      (c) =>
        `<th class="sortable ${c.num ? 'num' : ''}" data-sort="${c.key}" aria-sort="${c.key === sortKey ? (sortDir < 0 ? 'descending' : 'ascending') : 'none'}">${c.label}${c.key === sortKey ? (sortDir < 0 ? ' ↓' : ' ↑') : ''}</th>`,
    ).join('')}</tr></thead><tbody>${rows
      .slice(0, 500)
      .map(
        (f) =>
          `<tr class="clickable" data-open="${esc(f.path)}">${COLS.map((c) => `<td class="${c.num ? 'num' : ''}">${c.html ? c.html(f) : n(c.get(f))}</td>`).join('')}</tr>`,
      )
      .join('')}</tbody>`;
  }
  $('#file-table').addEventListener('click', (ev) => {
    const th = ev.target.closest('[data-sort]');
    if (!th) return;
    const k = th.getAttribute('data-sort');
    if (k === sortKey) sortDir = -sortDir;
    else {
      sortKey = k;
      sortDir = COLS.find((c) => c.key === k).text ? 1 : -1;
    }
    renderTable();
  });
  $('#file-search').addEventListener('input', renderTable);

  // ---------- drawer ----------
  function openDrawer(path) {
    const f = byPath.get(path);
    if (!f) return;
    hideTip();
    const w = WEATHER[f.weather];
    const fronts = D.coupling.filter((c) => c.a === path || c.b === path);
    const comp = (label, v, weight) =>
      `<div class="component"><span>${label} <span class="muted">×${weight}</span></span><span class="bar"><i style="width:${(v * 100).toFixed(0)}%"></i></span><b class="num">${(v * 100).toFixed(0)}</b></div>`;
    const months = f.monthly;
    const maxM = Math.max(1, ...months);
    $('#drawer').innerHTML = `
      <button class="icon-btn" type="button" id="drawer-close" style="float:right" aria-label="Close">✕</button>
      <h3>${esc(f.path)}</h3>
      <div class="muted">${esc(f.language)} · last changed ${f.lastChange ? (ago(f.lastChange) === 'same day' ? 'on the day of the latest commit' : ago(f.lastChange).replace('before', 'before the latest commit')) : 'before the analysed period'}</div>
      <div style="display:flex;align-items:center;gap:12px;margin:16px 0">
        <span style="font-size:48px;line-height:1">${w.icon}</span>
        <div><div style="font-size:26px;font-weight:700">Risk ${f.risk}</div><div class="muted">${w.label}</div></div>
      </div>
      <div class="kv">
        <div class="stat"><div class="v">${n(f.revisions)}</div><div class="l">commits</div></div>
        <div class="stat"><div class="v">${n(f.fixes)}</div><div class="l">bug-fix commits</div></div>
        <div class="stat"><div class="v">${n(f.loc)}</div><div class="l">lines of code</div></div>
        <div class="stat"><div class="v">${n(f.complexity)}</div><div class="l">complexity</div></div>
        <div class="stat"><div class="v">${f.maxIndent}</div><div class="l">max nesting</div></div>
        <div class="stat"><div class="v">${n(f.churn)}</div><div class="l">lines changed</div></div>
      </div>
      <h4>Why</h4>
      <ul>${f.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
      <h4>What the score is made of</h4>
      ${comp('Hotspot (change × complexity)', f.components.hotspot, 0.55)}
      ${comp('Bug-fix history', f.components.fixes, 0.3)}
      ${comp('No clear owner', f.components.diffusion, 0.15)}
      <h4>Commits per month, last 12 months</h4>
      <svg viewBox="0 0 240 60" preserveAspectRatio="none" width="100%" height="60" role="img" aria-label="Commits per month">${months
        .map((v, i) => {
          const h = v ? Math.max(2, (v / maxM) * 52) : 0;
          return `<g><title>${v} commits</title><rect x="${i * 20 + 2}" y="${58 - h}" width="16" height="${h}" rx="2" fill="var(--accent)"/></g>`;
        })
        .join('')}<line x1="0" x2="240" y1="58.5" y2="58.5" stroke="var(--border)"/></svg>
      <h4>Authors</h4>
      <ul class="authors">${f.authors
        .slice(0, 8)
        .map((a) => `<li><span>${esc(a.name)}</span><span class="muted">${n(a.commits)} commit${a.commits === 1 ? '' : 's'} · ${n(a.lines)} lines</span></li>`)
        .join('') || '<li class="muted">No commits in the analysed period</li>'}</ul>
      ${
        fronts.length
          ? `<h4>Changes together with</h4><ul class="authors">${fronts
              .map((c) => {
                const other = c.a === path ? c.b : c.a;
                return `<li><a href="#" class="mono" data-open="${esc(other)}">${esc(other)}</a><span class="muted">${pct(c.degree)}${c.hidden ? ' · no import' : ''}</span></li>`;
              })
              .join('')}</ul>`
          : ''
      }
      ${f.imports.length ? `<h4>Imports (${f.imports.length})</h4><ul class="authors">${f.imports.slice(0, 12).map((p) => `<li><a href="#" class="mono" data-open="${esc(p)}">${esc(p)}</a></li>`).join('')}</ul>` : ''}`;
    document.body.classList.add('drawer-open');
    $('#drawer-close').focus();
  }
  const closeDrawer = () => document.body.classList.remove('drawer-open');
  $('#drawer-bg').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (ev) => ev.key === 'Escape' && closeDrawer());
  document.addEventListener('click', (ev) => {
    if (ev.target.id === 'drawer-close') return closeDrawer();
    const el = ev.target.closest('[data-open]');
    if (el && !ev.target.closest('#treemap')) {
      ev.preventDefault();
      openDrawer(el.getAttribute('data-open'));
    }
  });

  // ---------- footer & theme ----------
  $('#footer').innerHTML = `Generated by <a href="${esc(D.tool.url)}">repo-forecast</a> ${esc(D.tool.version)} · commit <span class="mono">${esc(D.repo.head.slice(0, 10))}</span> · analysed in ${(D.elapsedMs / 1000).toFixed(1)}s · history since ${date(D.repo.firstCommit)}`;
  $('#theme-btn').addEventListener('click', () => {
    document.documentElement.setAttribute('data-theme', isDark() ? 'light' : 'dark');
    renderTreemap();
    renderTimeline();
  });
  let resizeTimer;
  addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(renderTreemap, 120);
  });

  document.title = `${D.totals.climate.weather.icon} ${D.repo.name} · Repo Forecast`;
  renderHero();
  renderTreemap();
  renderStorms();
  renderSkill();
  renderFronts();
  renderKnowledge();
  renderTimeline();
  renderTable();
})();
