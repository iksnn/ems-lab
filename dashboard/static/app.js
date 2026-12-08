(() => {
  'use strict';

  const TZ = 'Asia/Jakarta';
  const REFRESH_MS = 15000;
  const SVGNS = 'http://www.w3.org/2000/svg';
  const $ = (id) => document.getElementById(id);

  const fmt = {
    hm: new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
    hms: new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }),
    day: new Intl.DateTimeFormat('id-ID', { timeZone: TZ, day: 'numeric', month: 'short' }),
    dayLong: new Intl.DateTimeFormat('id-ID', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short' }),
  };

  const state = { cfg: null, devices: [], device: null, range: '6h', series: null, sched: null };

  // ---------- util DOM (teks selalu lewat textContent) ----------
  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else e.setAttribute(k, v);
    }
    for (const k of kids) if (k != null) e.append(k);
    return e;
  }
  function svg(tag, attrs) {
    const e = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
    return e;
  }
  const num = (v, d = 1) => (v == null ? '–' : Number(v).toLocaleString('id-ID', { minimumFractionDigits: d, maximumFractionDigits: d }));
  const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

  async function api(path) {
    const r = await fetch(path, { cache: 'no-store' });
    if (!r.ok) {
      let msg = 'Kesalahan ' + r.status;
      try { msg = (await r.json()).detail || msg; } catch (_) { /* abaikan */ }
      throw new Error(msg);
    }
    return r.json();
  }

  // ---------- status ----------
  const STATUS = {
    ok: { label: 'Normal' },
    warn: { label: 'Waspada', d: 'M12 4l9 16H3z M12 10v4 M12 17v.5' },
    crit: { label: 'Kritis' },
    offline: { label: 'Offline' },
  };
  function icon(d) {
    const s = svg('svg', { viewBox: '0 0 24 24', width: 14, height: 14, class: 'ico', 'aria-hidden': 'true' });
    s.append(svg('path', { d, fill: 'none', stroke: 'currentColor', 'stroke-width': 2.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    return s;
  }
  function chip(status, label) {
    const m = STATUS[status] || STATUS.offline;
    return el('span', { class: 'chip ' + status, text: label || m.label });
  }
  function ago(s) {
    if (s < 60) return s + ' detik lalu';
    if (s < 3600) return Math.round(s / 60) + ' menit lalu';
    if (s < 86400) return Math.round(s / 3600) + ' jam lalu';
    return Math.round(s / 86400) + ' hari lalu';
  }

  // ---------- spesifikasi ambang ----------
  function specs() {
    const t = state.cfg.temp, r = state.cfg.rh;
    return {
      temp: {
        name: 'suhu', unit: '°C', key: 'temp', color: '--temp',
        domain: [t.target - 5, t.target + 5],
        stops: [[0, '#3b82f6'], [0.25, '#5ed0e6'], [0.5, '#fcd34d'], [0.75, '#fb923c'], [1, '#ef4444']],
        ends: ['Dingin', 'Panas'],
        ok: [t.target - t.warn, t.target + t.warn],
        ref: `Acuan ${num(t.target, 0)} ± ${num(t.warn, 0)} °C`,
      },
      rh: {
        name: 'kelembapan', unit: '%RH', key: 'rh', color: '--rh',
        domain: [r.min - 20, r.max + 20],
        stops: [[0, '#f0b86e'], [0.3, '#a9d8c8'], [0.6, '#4fb3e8'], [1, '#1d4fb8']],
        ends: ['Kering', 'Lembap'],
        ok: [r.min, r.max],
        ref: `Acuan ${num(r.min, 0)} sampai ${num(r.max, 0)} %RH`,
      },
    };
  }
  const pctOf = (spec) => (x) => {
    const [lo, hi] = spec.domain;
    return Math.max(0, Math.min(100, ((x - lo) / (hi - lo)) * 100));
  };

  // ---------- gauge busur tipis 240° ----------
  const G = { cx: 120, cy: 112, r: 82, ra: 98, a0: 150, sweep: 240 };
  const rad = (d) => (d * Math.PI) / 180;
  function pt(f, r) {
    const a = rad(G.a0 + G.sweep * f);
    return [G.cx + r * Math.cos(a), G.cy + r * Math.sin(a)];
  }
  function arcPath(f0, f1, r) {
    const [x0, y0] = pt(f0, r);
    const [x1, y1] = pt(f1, r);
    const large = (f1 - f0) * G.sweep > 180 ? 1 : 0;
    return `M${x0.toFixed(2)},${y0.toFixed(2)}A${r},${r} 0 ${large} 1 ${x1.toFixed(2)},${y1.toFixed(2)}`;
  }
  function text(x, y, str, cls) {
    const t = svg('text', { x: x.toFixed(1), y: y.toFixed(1), 'text-anchor': 'middle', class: cls });
    t.textContent = str;
    return t;
  }

  // warna pada posisi f (0..1) di sepanjang gradasi
  function colorAt(stops, f) {
    const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    let i = 0;
    while (i < stops.length - 2 && f > stops[i + 1][0]) i++;
    const [fa, ca] = stops[i], [fb, cb] = stops[i + 1];
    const k = Math.max(0, Math.min(1, (f - fa) / (fb - fa)));
    const a = hex(ca), b = hex(cb);
    return '#' + a.map((x, j) => Math.round(x + (b[j] - x) * k).toString(16).padStart(2, '0')).join('');
  }

  function buildGauge(host, spec) {
    if (host._g) return host._g;
    const fr = (x) => pctOf(spec)(x) / 100;
    const s = svg('svg', { viewBox: '0 0 240 200', class: 'gauge', 'aria-hidden': 'true' });

    // gradasi busur: potongan kecil berwarna, lalu dipotong dengan mask berujung bulat
    const defs = svg('defs');
    const mask = (id) => svg('mask', { id, maskUnits: 'userSpaceOnUse', x: 0, y: 0, width: 240, height: 200 });
    const mTrack = mask('gmt-' + host.id);
    mTrack.append(svg('path', { d: arcPath(0, 1, G.r), class: 'gmask', fill: 'none', 'stroke-width': 10, 'stroke-linecap': 'round' }));
    const mProg = mask('gmp-' + host.id);
    const prog = svg('path', { d: arcPath(0, 1, G.r), class: 'gmask gprog', fill: 'none', 'stroke-width': 10, 'stroke-linecap': 'round', pathLength: 100 });
    prog.style.strokeDasharray = '0 100';
    prog.style.opacity = '0';
    mProg.append(prog);
    defs.append(mTrack, mProg);
    s.append(defs);

    const N = 90;
    const segs = () => {
      const g = svg('g', { fill: 'none', 'stroke-width': 10 });
      for (let i = 0; i < N; i++) {
        const f0 = i / N, f1 = Math.min(1, (i + 1) / N + 0.004);
        g.append(svg('path', { d: arcPath(f0, f1, G.r), stroke: colorAt(spec.stops, (i + 0.5) / N) }));
      }
      return g;
    };
    const gTrack = segs();
    gTrack.setAttribute('mask', `url(#gmt-${host.id})`);
    gTrack.setAttribute('opacity', '0.2');
    s.append(gTrack);
    // rentang acuan: garis tipis di sisi luar busur, batasnya diberi angka
    s.append(svg('path', { d: arcPath(fr(spec.ok[0]), fr(spec.ok[1]), G.ra), class: 'gacu' }));
    for (const v of spec.ok) {
      const [x, y] = pt(fr(v), G.ra + 13);
      s.append(text(x, y + 4, num(v, 0), 'glab acu'));
    }
    const gProg = segs();
    gProg.setAttribute('mask', `url(#gmp-${host.id})`);
    s.append(gProg);

    // ujung skala
    const [lx, ly] = pt(0, G.r);
    const [hx] = pt(1, G.r);
    s.append(text(lx, ly + 22, num(spec.domain[0], 0), 'glab'));
    s.append(text(hx, ly + 22, num(spec.domain[1], 0), 'glab'));
    s.append(text(lx, ly + 35, spec.ends[0], 'glab name'));
    s.append(text(hx, ly + 35, spec.ends[1], 'glab name'));

    // penanda nilai
    const knob = svg('g', { class: 'gknob' });
    knob.append(svg('circle', { cx: G.cx + G.r, cy: G.cy, r: 7 }));
    knob.style.transformOrigin = `${G.cx}px ${G.cy}px`;
    knob.style.transform = `rotate(${G.a0}deg)`;
    knob.style.opacity = '0';
    s.append(knob);

    host.prepend(s);
    host._g = { knob, prog };
    return host._g;
  }

  function hintText(kind, v, st) {
    if (v == null) return 'Belum ada data';
    if (st === 'offline') return 'Perangkat offline, nilai terakhir';
    const c = state.cfg;
    if (kind === 'temp') {
      const d = v - c.temp.target;
      if (Math.abs(d) < 0.05) return `Tepat di target ${num(c.temp.target, 0)} °C`;
      return `${num(Math.abs(d))} °C ${d < 0 ? 'di bawah' : 'di atas'} target ${num(c.temp.target, 0)} °C`;
    }
    if (v < c.rh.min) return `${num(c.rh.min - v)} %RH di bawah batas bawah`;
    if (v > c.rh.max) return `${num(v - c.rh.max)} %RH di atas batas atas`;
    return `Dalam rentang ${num(c.rh.min, 0)} sampai ${num(c.rh.max, 0)} %RH`;
  }

  // ---------- pembacaan saat ini ----------
  function renderReadout(kind, d) {
    const spec = specs()[kind];
    const host = $('gauge-' + kind);
    const g = buildGauge(host, spec);
    const v = d ? d[kind] : null;
    const st = !d || !d.online ? 'offline' : d[kind + '_status'];
    const valEl = $('val-' + kind);
    valEl.textContent = num(v);
    valEl.classList.toggle('stale', !d || !d.online);
    $('chip-' + kind).replaceChildren(chip(st, d && d.status === 'nodata' ? 'Belum ada data' : null));
    $('ref-' + kind).textContent = spec.ref;
    $('hint-' + kind).textContent = hintText(kind, v, st);
    host.dataset.st = st;

    if (v == null) {
      g.knob.style.opacity = '0';
      g.prog.style.opacity = '0';
      g.prog.style.strokeDasharray = '0 100';
    } else {
      const f = pctOf(spec)(v) / 100;
      g.knob.style.opacity = '';
      g.prog.style.opacity = '';
      g.knob.style.transform = `rotate(${G.a0 + G.sweep * f}deg)`;
      g.prog.style.strokeDasharray = `${(f * 100).toFixed(2)} 100`;
    }
    host.setAttribute('role', 'img');
    host.setAttribute('aria-label', v == null
      ? `Belum ada data ${spec.name}`
      : `${spec.name} ${num(v)} ${spec.unit}, status ${STATUS[st].label}. ${hintText(kind, v, st)}. ${spec.ref}`);
  }

  function renderDevice(d) {
    $('chip-dev').replaceChildren(d && d.online ? chip('ok', 'Online') : chip('offline', d && d.status === 'nodata' ? 'Belum ada data' : null));
    $('dev-name').textContent = d ? d.device_id : '–';
    $('dev-room').textContent = d && d.ruang ? `Ruang ${d.ruang}` : '–';
    $('dev-ref').textContent = d && d.termohigrometer ? d.termohigrometer : '–';
    $('dev-loc').textContent = d && d.location ? d.location : '–';
    $('dev-last').textContent = d && d.time ? `${fmt.hms.format(Date.parse(d.time))} WIB, ${ago(d.age_s)}` : 'Belum ada data';
  }

  // ---------- ringkasan semua ruangan ----------
  function renderRooms() {
    const sec = $('rooms');
    sec.hidden = state.devices.length < 2;
    if (sec.hidden) return;
    const s = state.summary || {};
    const sum = $('rooms-sum');
    if (!s.attention && !s.offline) {
      sum.textContent = `Semua ${s.total} ruangan normal`;
      sum.dataset.tone = 'ok';
    } else {
      const parts = [`${s.normal} normal`];
      if (s.attention) parts.push(`${s.attention} perlu perhatian`);
      if (s.offline) parts.push(`${s.offline} offline atau belum ada data`);
      sum.textContent = parts.join(', ');
      sum.dataset.tone = s.attention ? 'warn' : 'off';
    }
    $('room-grid').replaceChildren(...state.devices.map((d) => {
      const nodata = d.status === 'nodata';
      const b = el('button', {
        type: 'button', class: 'room ' + d.status, 'data-device': d.device_id,
        'aria-pressed': String(d.device_id === state.device),
      });
      b.append(
        el('span', { class: 'room-top' },
          el('strong', { class: 'room-no', text: d.ruang ? `Ruang ${d.ruang}` : d.device_id }),
          nodata ? null : chip(d.status)),
        el('span', { class: 'room-ref', text: d.registered ? d.nama_singkat : 'Belum terdaftar' }),
        nodata
          ? el('span', { class: 'room-vals' }, el('span', { class: 'none', text: 'Belum ada data' }))
          : el('span', { class: 'room-vals' },
            el('span', { class: 'rv' }, el('b', { text: num(d.temp) }), ' °C'),
            el('span', { class: 'rv' }, el('b', { text: num(d.rh, 0) }), ' %RH')));
      b.addEventListener('click', () => { state.device = d.device_id; load(); });
      return b;
    }));
  }

  function updateReportLinks() {
    const href = state.device ? `/report?device=${encodeURIComponent(state.device)}` : '/report';
    document.querySelectorAll('a[data-report]').forEach((a) => { a.href = href; });
  }

  // ---------- grafik garis (SVG, tanpa pustaka luar) ----------
  const TICK_STEPS = [5, 10, 15, 30, 60, 120, 180, 360, 720, 1440].map((m) => m * 60000);
  function niceStep(raw) {
    const p = Math.pow(10, Math.floor(Math.log10(raw)));
    const n = raw / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
  }

  function drawChart(host, o) {
    host.replaceChildren();
    host._api = null;
    const W = Math.max(280, Math.floor(host.clientWidth));
    const H = Math.max(180, Math.floor(host.clientHeight) || 230);
    const m = { l: 46, r: 14, t: 14, b: 28 };
    const pw = W - m.l - m.r;
    const ph = H - m.t - m.b;
    const vals = o.points.map((p) => p[o.key]).filter((v) => v != null);
    if (!vals.length) {
      host.append(el('p', { class: 'empty', text: 'Belum ada data pada rentang ini.' }));
      host.setAttribute('aria-label', `Grafik ${o.name}: belum ada data`);
      return;
    }
    let lo = Math.min(...vals, o.band[0]);
    let hi = Math.max(...vals, o.band[1]);
    const pad = (hi - lo) * 0.15 || 1;
    lo -= pad; hi += pad;
    const step = niceStep((hi - lo) / 4);
    const y0 = Math.floor(lo / step) * step;
    const y1 = Math.ceil(hi / step) * step;
    const t0 = Date.parse(o.from);
    const t1 = Date.parse(o.to);
    const X = (t) => m.l + ((t - t0) / (t1 - t0)) * pw;
    const Y = (v) => m.t + (1 - (v - y0) / (y1 - y0)) * ph;

    const s = svg('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, 'aria-hidden': 'true' });
    s.append(svg('rect', { x: m.l, y: Y(o.band[1]), width: pw, height: Y(o.band[0]) - Y(o.band[1]), class: 'band' }));
    const bl = svg('text', { x: m.l + 6, y: Y(o.band[1]) + 12, class: 'bandlabel' });
    bl.textContent = 'Rentang acuan';
    s.append(bl);

    for (let v = y0; v <= y1 + step / 1000; v += step) {
      const y = Y(v);
      s.append(svg('line', { x1: m.l, x2: W - m.r, y1: y, y2: y, class: 'grid' }));
      const tx = svg('text', { x: m.l - 8, y: y + 4, 'text-anchor': 'end', class: 'tick' });
      tx.textContent = Number(v.toFixed(2)).toLocaleString('id-ID');
      s.append(tx);
    }
    s.append(svg('line', { x1: m.l, x2: W - m.r, y1: H - m.b, y2: H - m.b, class: 'axis' }));

    // sumbu waktu: kelipatan bulat dalam WIB (UTC+7)
    const OFF = 7 * 3600000;
    const want = (t1 - t0) / (pw / 84);
    const stepT = TICK_STEPS.find((x) => x >= want) || TICK_STEPS[TICK_STEPS.length - 1];
    const longSpan = t1 - t0 > 2 * 86400000;
    for (let tk = Math.ceil((t0 + OFF) / stepT) * stepT - OFF; tk <= t1; tk += stepT) {
      const x = X(tk);
      if (x < m.l - 1 || x > W - m.r + 1) continue;
      s.append(svg('line', { x1: x, x2: x, y1: H - m.b, y2: H - m.b + 4, class: 'axis' }));
      const tx = svg('text', { x, y: H - 8, 'text-anchor': 'middle', class: 'tick' });
      tx.textContent = longSpan ? fmt.day.format(tk) : fmt.hm.format(tk);
      s.append(tx);
    }

    // garis: putus bila ada celah data
    const gap = (o.stepS || 60) * 2500;
    const pts = o.points.map((p) => ({ t: Date.parse(p.t), v: p[o.key] }));
    let d = '';
    let prev = null;
    pts.forEach((p, i) => {
      if (p.v == null) { prev = null; return; }
      const joined = prev !== null && p.t - prev <= gap;
      d += `${joined ? 'L' : 'M'}${X(p.t).toFixed(1)},${Y(p.v).toFixed(1)}`;
      const next = pts[i + 1];
      const nextJoined = next && next.v != null && next.t - p.t <= gap;
      if (!joined && !nextJoined) s.append(svg('circle', { cx: X(p.t), cy: Y(p.v), r: 2.5, fill: o.color }));
      prev = p.t;
    });
    s.append(svg('path', { d, class: 'line', stroke: o.color }));

    const cross = svg('line', { y1: m.t, y2: H - m.b, class: 'cross', visibility: 'hidden' });
    const dot = svg('circle', { r: 4.5, class: 'dot', fill: o.color, visibility: 'hidden' });
    s.append(cross, dot);
    const hit = svg('rect', { x: m.l, y: m.t, width: pw, height: ph, fill: 'transparent' });
    s.append(hit);
    host.append(s);

    const valid = pts.filter((p) => p.v != null);
    const tip = el('div', { class: 'tip', hidden: '' });
    host.append(tip);
    let cur = -1;

    function show(i) {
      cur = Math.max(0, Math.min(valid.length - 1, i));
      const p = valid[cur];
      const x = X(p.t), y = Y(p.v);
      cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.removeAttribute('visibility');
      dot.setAttribute('cx', x); dot.setAttribute('cy', y); dot.removeAttribute('visibility');
      const key = el('span', { class: 'k' });
      key.style.background = o.color;
      tip.replaceChildren(
        el('div', { class: 'row' }, key, el('strong', { text: `${num(p.v)} ${o.unit}` })),
        el('div', { text: `${fmt.dayLong.format(p.t)}, ${fmt.hm.format(p.t)} WIB` }),
      );
      tip.hidden = false;
      const w = tip.offsetWidth, h = tip.offsetHeight;
      let left = x + 14;
      if (left + w > W - 4) left = x - 14 - w;
      tip.style.left = Math.max(4, left) + 'px';
      tip.style.top = Math.max(4, Math.min(y - h - 10, H - h - 4)) + 'px';
    }
    function hide() {
      cur = -1;
      tip.hidden = true;
      cross.setAttribute('visibility', 'hidden');
      dot.setAttribute('visibility', 'hidden');
    }
    function nearest(px) {
      const t = t0 + ((px - m.l) / pw) * (t1 - t0);
      let best = 0, bd = Infinity;
      for (let i = 0; i < valid.length; i++) {
        const dd = Math.abs(valid[i].t - t);
        if (dd < bd) { bd = dd; best = i; }
      }
      return best;
    }
    const onPointer = (e) => show(nearest(e.clientX - s.getBoundingClientRect().left));
    hit.addEventListener('pointermove', onPointer);
    hit.addEventListener('pointerdown', onPointer);
    hit.addEventListener('pointerleave', hide);
    host._api = { move: (dir) => show(cur < 0 ? valid.length - 1 : cur + dir), last: () => show(valid.length - 1), hide };

    const lowest = Math.min(...vals), highest = Math.max(...vals);
    host.setAttribute('aria-label',
      `Grafik ${o.name}, ${o.rangeLabel}: terendah ${num(lowest)}, tertinggi ${num(highest)}, terakhir ${num(valid[valid.length - 1].v)} ${o.unit}. Gunakan panah kiri dan kanan untuk membaca nilai, atau lihat tabel data di bawah.`);

    if (!host.dataset.wired) {
      host.dataset.wired = '1';
      host.addEventListener('keydown', (e) => {
        if (!host._api) return;
        if (e.key === 'ArrowLeft') { host._api.move(-1); e.preventDefault(); }
        else if (e.key === 'ArrowRight') { host._api.move(1); e.preventDefault(); }
        else if (e.key === 'Escape') host._api.hide();
      });
      host.addEventListener('focus', () => host._api && host._api.last());
      host.addEventListener('blur', () => host._api && host._api.hide());
    }
  }

  const RANGE_LABEL = { '1h': '1 jam terakhir', '6h': '6 jam terakhir', '24h': '24 jam terakhir', '7d': '7 hari terakhir' };

  function renderCharts() {
    if (!state.series || !state.cfg) return;
    const sp = specs();
    const common = {
      points: state.series.points, from: state.series.from, to: state.series.to,
      stepS: state.series.step_s, rangeLabel: RANGE_LABEL[state.series.range] || '',
    };
    for (const kind of ['temp', 'rh']) {
      const s = sp[kind];
      drawChart($('chart-' + kind), {
        ...common, key: s.key, unit: s.unit, name: s.name, color: cssVar(s.color), band: s.ok,
      });
    }
  }

  function renderSeriesTable() {
    const tb = $('tbl-series').querySelector('tbody');
    tb.replaceChildren();
    const rows = (state.series ? state.series.points : []).slice().reverse();
    for (const p of rows) {
      const t = Date.parse(p.t);
      tb.append(el('tr', {},
        el('td', { text: `${fmt.dayLong.format(t)}, ${fmt.hm.format(t)}` }),
        el('td', { text: num(p.temp) }),
        el('td', { text: num(p.rh) })));
    }
  }

  // ---------- rekaman terjadwal ----------
  function logCell(c) {
    const td = el('td');
    if (!c || c.state === 'none') {
      td.append(el('span', { class: 'muted', text: '–' }));
    } else if (c.state === 'ok') {
      td.append(
        el('span', { class: 't', text: `${num(c.temp)} °C` }),
        el('span', { class: 'r', text: `${num(c.rh)} %RH` }),
        el('time', { text: `${c.time} WIB` }));
    } else if (c.state === 'missing') {
      td.append(el('span', { class: 'miss' }, icon(STATUS.warn.d), 'Tidak tercatat'));
    } else {
      td.append(el('span', { class: 'muted', text: 'Menunggu jadwal' }));
    }
    return td;
  }

  function renderLog() {
    if (!state.sched || !state.cfg) return;
    const slots = state.cfg.slots;
    $('log-sub').textContent = 'Rata-rata beberapa pembacaan, dicatat otomatis pukul '
      + slots.map((s) => s.time).join(', ') + ' WIB.';
    const head = $('log-head');
    head.replaceChildren(el('tr', {},
      el('th', { text: 'Tanggal' }),
      ...slots.map((s) => el('th', { text: `${s.label} (${s.time})` }))));
    const tb = $('tbl-log').querySelector('tbody');
    tb.replaceChildren();
    for (const r of state.sched.rows) {
      const dateCell = el('td', { text: fmt.dayLong.format(new Date(r.date + 'T12:00:00+07:00')) });
      if (r.today) dateCell.append(el('span', { class: 'today', text: 'Hari ini' }));
      tb.append(el('tr', {}, dateCell, ...slots.map((s) => logCell(r[s.key]))));
    }
  }

  function exportCsv() {
    if (!state.sched || !state.cfg) return;
    const rows = [['Tanggal', 'Perangkat', 'Slot', 'Waktu (WIB)', 'Suhu (C)', 'Kelembapan (%RH)']];
    for (const r of state.sched.rows.slice().reverse()) {
      for (const s of state.cfg.slots) {
        const c = r[s.key];
        if (c && c.state === 'ok') rows.push([r.date, state.device, s.label, c.time, c.temp, c.rh]);
      }
    }
    const csv = '﻿' + rows.map((r) => r.join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = el('a', { href: url, download: `rekaman-terjadwal-${state.device}.csv` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ---------- alur data ----------
  function showError(msg) { const e = $('error'); e.textContent = msg; e.hidden = false; }
  function hideError() { $('error').hidden = true; }

  function renderAll() {
    const d = state.devices.find((x) => x.device_id === state.device) || null;
    renderReadout('temp', d);
    renderReadout('rh', d);
    renderDevice(d);
    renderRooms();
    updateReportLinks();
    renderCharts();
    renderSeriesTable();
    renderLog();
    $('updated').textContent = `Diperbarui ${fmt.hms.format(new Date())} WIB`;
  }

  let busy = false;
  async function load() {
    if (busy) return;
    busy = true;
    const timer = setTimeout(() => $('app').classList.add('loading'), 400);
    try {
      const dev = await api('/api/points');
      state.devices = dev.points;
      state.summary = dev.summary;
      if (!state.devices.some((d) => d.device_id === state.device)) {
        // buka ruang yang sudah punya data lebih dulu
        const first = state.devices.find((d) => d.status !== 'nodata') || state.devices[0];
        state.device = first ? first.device_id : null;
      }
      if (!state.device) {
        state.series = null; state.sched = null;
        renderReadout('temp', null); renderReadout('rh', null); renderDevice(null); renderRooms(); updateReportLinks();
        $('chart-temp').replaceChildren(el('p', { class: 'empty', text: 'Belum ada data dari perangkat.' }));
        $('chart-rh').replaceChildren(el('p', { class: 'empty', text: 'Belum ada data dari perangkat.' }));
        $('updated').textContent = `Diperbarui ${fmt.hms.format(new Date())} WIB`;
        showError('Belum ada data masuk. Pastikan ESP32 menyala dan tersambung ke broker MQTT.');
        return;
      }
      const q = encodeURIComponent(state.device);
      const [series, sched] = await Promise.all([
        api(`/api/series?device=${q}&range=${state.range}`),
        api(`/api/scheduled?device=${q}&days=7`),
      ]);
      state.series = series;
      state.sched = sched;
      hideError();
      renderAll();
    } catch (e) {
      showError('Data tidak dapat dimuat: ' + e.message + '. Tampilan menunjukkan data terakhir yang berhasil dimuat.');
    } finally {
      clearTimeout(timer);
      $('app').classList.remove('loading');
      busy = false;
    }
  }

  function setRange(r) {
    state.range = r;
    document.querySelectorAll('.seg button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.range === r)));
    load();
  }

  async function init() {
    document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => setRange(b.dataset.range)));
    $('csv').addEventListener('click', exportCsv);
    try {
      state.cfg = await api('/api/config');
    } catch (e) {
      showError('Konfigurasi tidak dapat dimuat: ' + e.message);
      return;
    }
    $('demo').hidden = !state.cfg.demo;
    if (state.cfg.sheet_url) {
      const a = $('sheet');
      a.href = state.cfg.sheet_url;
      a.hidden = false;
    }
    await load();
    setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
    if (window.ResizeObserver) {
      let w = $('charts').clientWidth, raf = 0;
      new ResizeObserver(() => {
        const nw = $('charts').clientWidth;
        if (nw === w) return;
        w = nw;
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(renderCharts);
      }).observe($('charts'));
    }
  }

  init();
})();