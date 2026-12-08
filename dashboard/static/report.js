(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const SLOTS = ['pagi', 'siang', 'sore'];
  const SLOT_LABEL = { pagi: 'Pagi', siang: 'Siang', sore: 'Sore' };
  const state = { points: [], device: null, month: null, data: null };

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

  async function api(path) {
    const r = await fetch(path, { cache: 'no-store' });
    if (!r.ok) {
      let msg = 'Kesalahan ' + r.status;
      try { msg = (await r.json()).detail || msg; } catch (_) { /* abaikan */ }
      throw new Error(msg);
    }
    return r.json();
  }

  const nowMonth = () => {
    const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' })
      .format(new Date());
    return { month: p.slice(0, 7), today: p };
  };

  // nilai sesuai resolusi alat; titik desimal seperti pada lembar tulisan tangan
  const val = (v, nd) => (v == null ? '' : Number(v).toFixed(nd));

  function showError(msg) { const e = $('r-error'); e.textContent = msg; e.hidden = !msg; }

  // ---------- pemilih ----------
  function renderPicker() {
    const sel = $('r-device');
    sel.replaceChildren(...state.points.map((p) => el('option', {
      value: p.device_id,
      text: p.registered ? `Ruang ${p.ruang} – ${p.nama_singkat}` : `${p.device_id} (belum terdaftar)`,
    })));
    if (state.device) sel.value = state.device;
  }

  function syncUrl() {
    const q = new URLSearchParams({ device: state.device, month: state.month });
    history.replaceState(null, '', '?' + q.toString());
  }

  // ---------- lembar ----------
  function render() {
    const d = state.data;
    if (!d) return;
    const f = d.form;
    $('f-pelaksana').textContent = f.pelaksana || '';
    $('f-judul').textContent = f.judul || '';
    $('f-judul-en').textContent = f.judul_en || '';
    $('f-nodok').textContent = f.no_dok || '';
    $('f-edisi').textContent = f.edisi || '';
    $('f-terbit').textContent = f.tgl_terbit || '';
    $('i-ruang').textContent = d.registered ? d.ruang : '(belum terdaftar)';
    $('i-alat').textContent = d.registered ? d.termohigrometer : d.device_id;
    $('i-bulan').textContent = d.month_label;
    $('r-sim').hidden = !d.simulasi;

    const nd = d.resolusi;
    const today = nowMonth().today;
    const tb = $('rec').querySelector('tbody');
    tb.replaceChildren();
    for (const r of d.days) {
      const tr = el('tr', r.date === today ? { class: 'today' } : {});
      tr.append(el('td', { text: String(r.day) }));
      for (const q of ['temp', 'rh']) {
        for (const s of SLOTS) {
          const c = r[s];
          const digits = q === 'temp' ? nd.suhu : nd.rh;
          if (c.state === 'ok') tr.append(el('td', { text: val(c[q], digits) }));
          else if (c.state === 'missing') tr.append(el('td', { class: 'miss', text: '–', title: 'Tidak tercatat' }));
          else tr.append(el('td'));
        }
      }
      tb.append(tr);
    }

    const tf = $('rec').querySelector('tfoot');
    tf.replaceChildren();
    const rows = [['Min', 'min'], ['Maks', 'max'], ['Rata-rata', 'mean']];
    for (const [label, key] of rows) {
      const tr = el('tr', {}, el('th', { text: label }));
      for (const q of ['suhu', 'rh']) {
        for (const s of SLOTS) {
          const st = d.summary[q][s];
          tr.append(el('td', { text: st.n ? val(st[key], nd[q]) : '' }));
        }
      }
      tf.append(tr);
    }

    const c = d.completeness;
    document.title = `Catatan Kondisi Lingkungan ${d.registered ? d.ruang + ' ' : ''}${d.month_label}`;
  }

  async function load() {
    showError('');
    try {
      state.data = await api(`/api/report?device=${encodeURIComponent(state.device)}&month=${encodeURIComponent(state.month)}`);
      render();
      syncUrl();
    } catch (e) {
      showError('Rekap tidak dapat dimuat: ' + e.message);
    }
  }

  // ---------- CSV ----------
  function csvCell(v) {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s; // cegah rumus di Excel
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function exportCsv() {
    const d = state.data;
    if (!d) return;
    const nd = d.resolusi;
    const lines = [
      ['Catatan Kondisi Lingkungan'],
      ['Ruang Kalibrasi', d.ruang],
      ['Termohigrometer (Merk/No Seri)', d.termohigrometer],
      ['Bulan', d.month_label],
      ...(d.simulasi ? [['PERINGATAN', 'DATA SIMULASI - bukan hasil pengukuran']] : []),
      [],
      ['Tanggal', 'Suhu Pagi (C)', 'Suhu Siang (C)', 'Suhu Sore (C)', 'RH Pagi (%)', 'RH Siang (%)', 'RH Sore (%)'],
    ];
    for (const r of d.days) {
      const row = [r.date];
      for (const q of ['temp', 'rh']) {
        for (const s of SLOTS) row.push(r[s].state === 'ok' ? val(r[s][q], q === 'temp' ? nd.suhu : nd.rh) : '');
      }
      lines.push(row);
    }
    const csv = '﻿' + lines.map((r) => r.map(csvCell).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const name = `kondisi-lingkungan-${(d.ruang || d.device_id).replace(/[^A-Za-z0-9.-]+/g, '_')}-${d.month}${d.simulasi ? '-SIMULASI' : ''}.csv`;
    const a = el('a', { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function init() {
    const params = new URLSearchParams(location.search);
    const cur = nowMonth().month;
    state.month = /^\d{4}-(0[1-9]|1[0-2])$/.test(params.get('month') || '') ? params.get('month') : cur;
    if (state.month > cur) state.month = cur;
    $('r-month').value = state.month;
    $('r-month').max = cur;

    try {
      state.points = (await api('/api/points')).points;
    } catch (e) {
      showError('Daftar ruang tidak dapat dimuat: ' + e.message);
      return;
    }
    if (!state.points.length) { showError('Belum ada ruang atau perangkat terdaftar.'); return; }
    const want = params.get('device');
    state.device = state.points.some((p) => p.device_id === want) ? want : state.points[0].device_id;
    renderPicker();

    $('r-device').addEventListener('change', (e) => { state.device = e.target.value; load(); });
    $('r-month').addEventListener('change', (e) => {
      const v = e.target.value;
      if (/^\d{4}-(0[1-9]|1[0-2])$/.test(v) && v <= cur) { state.month = v; load(); }
    });
    $('r-print').addEventListener('click', () => window.print());
    $('r-csv').addEventListener('click', exportCsv);
    await load();
  }

  init();
})();
