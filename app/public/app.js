// WhoPays UI — vanilla JS, no build step. Talks only to the local server (same origin).
document.documentElement.classList.add('js');
const $ = (s, el = document) => el.querySelector(s);
const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const big = (v) => (v === null || v === undefined || v === '' ? null : BigInt(v));
const E18 = 10n ** 18n;
function pros(wei, digits = 7) {
  const w = big(wei);
  if (w === null) return '—';
  const neg = w < 0n;
  const a = neg ? -w : w;
  const whole = a / E18;
  let frac = (a % E18).toString().padStart(18, '0').slice(0, digits).replace(/0+$/, '');
  return `${neg ? '−' : ''}${whole}${frac ? '.' + frac : ''}`;
}
const gwei = (wei) => { const w = big(wei); return w === null ? '—' : `${Number(w) / 1e9} gwei`; };
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '—');
const fmtInt = (v) => (v === null || v === undefined ? '—' : BigInt(v).toLocaleString('en-US'));
const GRANT = { A: 20_000_000_000_000_000n, B: 10_000_000_000_000_000n, C: 0n };
const LABEL = { SPONSORED: 'Sponsored', YOU_PAY: 'You pay', WILL_FAIL: 'Will fail', DECLINED: 'Declined', BLOCKED: 'Blocked' };

const state = { info: null, call: 'run1', padded: false, cards: {}, calls: 5, agentES: null };

async function api(path, body) {
  const res = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 6000);
}
function countTo(el, to, { dur = 900, fmt = (n) => Math.round(n).toLocaleString('en-US') } = {}) {
  const from = Number(el.dataset.v || 0);
  if (reduceMotion()) { el.textContent = fmt(to); el.dataset.v = String(to); return; }
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / dur);
    const e = 1 - Math.pow(1 - k, 3);
    el.textContent = fmt(from + (to - from) * e);
    if (k < 1) requestAnimationFrame(step);
    else el.dataset.v = String(to);
  };
  requestAnimationFrame(step);
}
// staggered fade-up as things scroll into view (CSS does the animation; this only flips a class)
const io = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
  for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
}, { threshold: 0.08, rootMargin: '0px 0px -6% 0px' }) : null;
function reveal(el, i = 0) {
  el.setAttribute('data-reveal', '');
  el.style.setProperty('--i', String(i));
  if (io) io.observe(el); else el.classList.add('in');
}
function revealAll() {
  document.querySelectorAll('[data-reveal]').forEach((el) => {
    if (el.dataset.i) el.style.setProperty('--i', el.dataset.i);
    if (io) io.observe(el); else el.classList.add('in');
  });
}
const scenario = () => (state.call === 'run0' ? 'revert' : state.padded ? 'padded' : 'right');

// ---------- boot ----------
async function boot() {
  try {
    state.info = await api('/api/state');
  } catch (e) {
    $('#statusText').textContent = 'Offline';
    return toast(`Could not reach the local server: ${e.message}`);
  }
  const i = state.info;
  $('#status').classList.toggle('live', !i.mock);
  $('#statusText').textContent = i.mock ? 'Mock mode' : 'Live';
  $('#meta').textContent = `Pharos Atlantic · ${i.chainId}`;
  $('#statBlock').textContent = i.block ? `#${fmtInt(i.block)}` : '—';
  $('#statFee').textContent = i.baseFeeWei ? gwei(i.baseFeeWei) : '—';
  $('#statSponsor').textContent = short(i.sponsor);
  renderLedger();
  renderChips();
  if (!i.agentLive) {
    $('#agentLive').disabled = true;
    $('#liveWrap').classList.add('disabled');
    $('#liveWrap').title = i.mock ? 'Mock mode: sends are simulated anyway' : 'Start with: npm run app -- --agent-live';
  }
}

// ---------- ledger ----------
function ringSvg() {
  const C = 2 * Math.PI * 50;
  return `<svg viewBox="0 0 120 120" aria-hidden="true"><circle class="track" cx="60" cy="60" r="50"/><circle class="reserve" cx="60" cy="60" r="50" stroke-dasharray="${C}" stroke-dashoffset="${C}"/><circle class="arc" cx="60" cy="60" r="50" stroke-dasharray="${C}" stroke-dashoffset="${C}"/></svg>`;
}
const RING_C = 2 * Math.PI * 50;
function renderLedger() {
  const L = $('#ledger');
  L.innerHTML = '';
  state.info.accounts.forEach((a, idx) => {
    const col = document.createElement('article');
    col.className = 'card col';
    col.dataset.slot = a.slot;
    col.innerHTML = `
      <div class="col-top">
        <div class="id"><div class="letter">${esc(a.slot)}</div><div class="id-text"><div class="role">${esc(String(a.role).replace(" budget", "").replace(" · keep clean", ""))}</div><div class="addr mono" title="${esc(a.address)}">${esc(short(a.address))}</div></div></div>
        <div class="badge-wrap"><span class="badge idle"><span>Not checked</span></span></div>
      </div>
      <div class="gauge">
        <div class="ring">${ringSvg()}<div class="ring-center"><div class="ring-pct mono">—</div></div></div>
        <div><div class="runway-n mono" data-v="0">—</div><div class="runway-l">sends left</div><div class="runway-pros mono">— / ${pros(GRANT[a.slot] ?? 0n, 4)} PROS</div></div>
      </div>
      <div class="panel"><div class="headline">Check to see who would pay for <span class="mono">${scenario() === 'revert' ? 'run(0)' : 'run(1)'}</span>.</div></div>
      <div class="more"><div class="more-inner"><div class="more-pad"></div></div></div>
      <div class="actions">
        <button class="pill pill-ghost" data-act="check">Check</button>
        <button class="pill" data-act="send" disabled>Send <span class="arrow">→</span></button>
        <div class="subactions"></div>
      </div>`;
    col.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (!b || b.disabled) return;
      const act = b.dataset.act;
      if (act === 'check') check(a.slot);
      if (act === 'send') doSend(a.slot, 'sponsored');
      if (act === 'selfpay') confirmSelfPay(a.slot);
      if (act === 'force') confirmForce(a.slot);
      if (act === 'more') toggleMore(a.slot);
    });
    L.appendChild(col);
    reveal(col, idx);
    state.cards[a.slot] = { col, verdict: null, scenario: null };
  });
}

function toggleMore(slot, force) {
  const col = state.cards[slot].col;
  const more = $('.more', col);
  const open = force ?? !more.classList.contains('open');
  more.classList.toggle('open', open);
  const l = $('.link[data-act="more"]', col);
  if (l) { l.classList.toggle('open', open); $('.lbl', l).textContent = open ? 'Less' : 'Details'; }
}

function setBadge(col, verdict, busy = false) {
  const wrap = $('.badge-wrap', col);
  const b = document.createElement('span');
  b.className = `badge ${verdict ?? 'idle'}${busy ? ' busy' : ''}`;
  b.innerHTML = `<span>${busy ? 'Checking' : verdict ? LABEL[verdict] : 'Not checked'}</span>`;
  const old = wrap.firstElementChild;
  wrap.appendChild(b);
  if (old) { old.style.setProperty('transition', 'opacity .2s'); old.style.setProperty('opacity', '0'); setTimeout(() => old.remove(), 220); }
}

function setRing(col, slot, remainingWei, reserveWei) {
  const grant = (() => { const g = GRANT[slot] ?? 0n; const r = big(remainingWei) ?? 0n; return r > g ? r : g; })();
  const rem = big(remainingWei);
  const frac = grant > 0n && rem !== null ? Number((rem * 100000n) / grant) / 100000 : 0;
  const after = grant > 0n && rem !== null && reserveWei ? Number(((rem - big(reserveWei)) * 100000n) / grant) / 100000 : frac;
  $('.arc', col).style.setProperty('stroke-dashoffset', String(RING_C * (1 - Math.max(0, after))));
  $('.reserve', col).style.setProperty('stroke-dashoffset', String(RING_C * (1 - Math.max(0, frac))));
  $('.ring-pct', col).textContent = grant > 0n ? `${Math.floor(frac * 100)}%` : '0%';
  $('.runway-pros', col).textContent = `${pros(rem ?? 0n, 6)} / ${pros(grant, 4)} PROS`;
}

const SKELETON = '<div class="skel"><i></i><i></i><i></i><i></i></div>';
async function check(slot) {
  const card = state.cards[slot];
  const col = card.col;
  setBadge(col, null, true);
  $('.panel', col).innerHTML = SKELETON;
  $('[data-act="check"]', col).disabled = true;
  try {
    const sc = scenario();
    const r = await api('/api/check', { slot, scenario: sc });
    card.verdict = r.verdict;
    card.scenario = sc;
    renderVerdict(slot, r.verdict);
  } catch (e) {
    setBadge(col, null);
    $('.panel', col).innerHTML = '<div class="headline">Could not check. Try again.</div>';
    toast(e.message);
  } finally {
    $('[data-act="check"]', col).disabled = false;
  }
}

function renderVerdict(slot, v) {
  const col = state.cards[slot].col;
  setBadge(col, v.verdict);
  const remaining = v.remainingWei ?? v.policy?.remainingWei ?? null;
  setRing(col, slot, remaining, v.verdict === 'SPONSORED' ? v.reserveWei : null);
  const runway = v.runwaySends !== undefined && v.runwaySends !== null ? Number(v.runwaySends) : remaining !== null && v.reserveWei && big(v.reserveWei) > 0n ? Number(big(remaining) / big(v.reserveWei)) : 0;
  countTo($('.runway-n', col), runway);
  const danger = v.verdict === 'WILL_FAIL' || v.verdict === 'DECLINED' || v.verdict === 'BLOCKED';
  col.classList.toggle('dark', danger);
  const whoPays = { sponsor: 'Sponsor', you: 'You' }[v.whoPays] ?? (v.whoPays === 'you (if sent anyway)' ? 'You, if sent' : v.whoPays);
  const adv = (v.advice || [])[0];
  const nudge = adv ? `<button class="nudge" data-act="more"><span>${adv.saveWei ? `Padded gas: trim to save ${pros(adv.saveWei, 4)} PROS per send` : esc(adv.text.slice(0, 70))}</span><span>→</span></button>` : (v.warnings || [])[0] ? `<button class="nudge" data-act="more"><span>${esc(v.warnings[0].text.replace(/\.$/, ''))}</span><span>→</span></button>` : '';
  const panel = $('.panel', col);
  panel.innerHTML = `
    <div class="fade-swap">
      <div class="headline">${esc(v.headline)}</div>
      <dl class="keys">
        <div><dt>Who pays</dt><dd>${esc(whoPays)}</dd></div>
        <div><dt>Gas limit</dt><dd class="mono">${fmtInt(v.gas?.chosen)}</dd></div>
        <div><dt>Reserve</dt><dd class="mono">${pros(v.reserveWei, 5)}</dd></div>
      </dl>
      ${nudge}
    </div>`;
  const warn = (v.warnings || []).map((w) => `<li>${esc(w.text)}</li>`).join('');
  const advs = (v.advice || []).map((a) => `<li>${esc(a.text)}</li>`).join('');
  const reasons = (v.reasons || []).map((r) => `<li>${esc(r)}</li>`).join('');
  $('.more-pad', col).innerHTML = `
    <dl>
      <dt>Fee cap</dt><dd class="mono">${gwei(v.fees?.maxFeePerGas)} · base ${gwei(v.fees?.baseFeeWei)}</dd>
      <dt>Gas needed</dt><dd class="mono">${fmtInt(v.gas?.recommended)}</dd>
      ${v.selfPayQuote ? `<dt>Self-pay quote</dt><dd class="mono">≈ ${pros(v.selfPayQuote.expectedCostWei)} PROS</dd>` : ''}
    </dl>
    <ul class="notes">${warn}${advs}${reasons}</ul>`;
  const sendBtn = $('[data-act="send"]', col);
  sendBtn.disabled = v.verdict !== 'SPONSORED';
  const sub = $('.subactions', col);
  sub.innerHTML = '';
  if (v.selfPayQuote && (v.verdict === 'DECLINED' || v.verdict === 'YOU_PAY')) sub.insertAdjacentHTML('beforeend', '<button class="link" data-act="selfpay">Pay myself</button>');
  if (v.verdict === 'DECLINED') sub.insertAdjacentHTML('beforeend', '<button class="link danger" data-act="force">Force decline</button>');
  sub.insertAdjacentHTML('beforeend', '<button class="link" data-act="more"><span class="lbl">Details</span> <span class="chev">⌄</span></button>');
  toggleMore(slot, false);
}

async function doSend(slot, mode, confirm) {
  const card = state.cards[slot];
  const btn = $('[data-act="send"]', card.col);
  btn.disabled = true;
  btn.innerHTML = 'Sending <span class="caret"></span>';
  try {
    const r = await api('/api/send', { slot, scenario: card.scenario, mode, confirm });
    if (r.proof) {
      renderReceipt(r.proof, `Sent from ${slot} · ${mode}`);
      document.getElementById('receipt').scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth' });
    } else toast(`${r.status}: ${r.reason || ''}`);
    if (r.verdict) renderVerdict(slot, r.verdict);
    setTimeout(() => check(slot), 400);
  } catch (e) {
    toast(e.message);
  } finally {
    btn.innerHTML = 'Send <span class="arrow">→</span>';
  }
}

// ---------- modal ----------
function modal({ kicker, title, text, ok, typed, onOk }) {
  const m = $('#modal');
  $('#modalKicker').textContent = kicker;
  $('#modalTitle').textContent = title;
  $('#modalText').textContent = text;
  const okBtn = $('#modalOk');
  okBtn.textContent = ok;
  $('#modalTypeWrap').hidden = !typed;
  const input = $('#modalType');
  input.value = '';
  okBtn.disabled = Boolean(typed);
  input.oninput = () => (okBtn.disabled = input.value.trim().toUpperCase() !== 'CHARGE ME');
  const close = () => (m.hidden = true);
  $('#modalCancel').onclick = close;
  okBtn.onclick = () => { close(); onOk(); };
  m.hidden = false;
  (typed ? input : okBtn).focus();
}
function confirmSelfPay(slot) {
  const v = state.cards[slot].verdict;
  modal({
    kicker: `Account ${slot} · self-pay`,
    title: 'Pay it yourself?',
    text: `The sponsor won’t cover this. WhoPays will send a normal transaction from ${slot}, and you pay the gas: about ${pros(v.selfPayQuote.expectedCostWei)} PROS (at most ${pros(v.selfPayQuote.maxCostWei)} PROS).`,
    ok: 'Pay myself',
    onOk: () => doSend(slot, 'self-pay', 'PAY_MYSELF'),
  });
}
function confirmForce(slot) {
  const v = state.cards[slot].verdict;
  modal({
    kicker: `Danger · account ${slot}`,
    title: 'Send it anyway, knowing it will be declined?',
    text: `This proves the decline on-chain. The sponsor will say no, the transaction still lands as a failure, and ${slot} is charged the gas used: up to ${pros(v.declineCostIfSentSponsoredWei ?? v.reserveWei)} PROS.`,
    ok: 'Charge me',
    typed: true,
    onOk: () => doSend(slot, 'force', 'CHARGE_ME'),
  });
}

// ---------- receipt ----------
function renderChips() {
  const c = $('#chips');
  c.innerHTML = (state.info.samples || []).map((s) => `<button class="chip" data-hash="${esc(s.hash)}">${esc(s.note)}<span class="mono">${esc(short(s.hash))}</span></button>`).join('');
  c.onclick = (e) => {
    const b = e.target.closest('[data-hash]');
    if (!b) return;
    $('#hashInput').value = b.dataset.hash;
    proveHash(b.dataset.hash);
  };
}
async function proveHash(hash) {
  $('#receiptBody').innerHTML = '<div class="empty"><div class="empty-big">Proving…</div><p>Reading the receipt, payer logs, and state at block N−1 vs N.</p></div>';
  try {
    const r = await api('/api/prove', { hash });
    renderReceipt(r.proof, r.source);
  } catch (e) {
    toast(e.message);
    $('#receiptBody').innerHTML = '<div class="empty"><div class="empty-big">No proof.</div><p></p></div>';
    $('#receiptBody p').textContent = e.message;
  }
}
function renderReceipt(p, source) {
  const who = p.whoPaid === 'sponsor' ? 'Sponsor' : p.whoPaid === 'sender' ? 'You' : p.whoPaid === 'nobody yet' ? 'Nobody' : 'Unclear';
  const inv = p.whoPaid === 'sender' || p.outcome === 'SPONSORED_TARGET_REVERTED' || p.outcome === 'INCONCLUSIVE';
  const quota = big(p.quotaChargedWei);
  const fee = big(p.feeWei);
  const usedPct = quota && quota > 0n ? Number((fee * 10000n) / quota) / 100 : 100;
  const lines = (p.lines || []).map((l) => `<li><span class="n">${esc(l.name)}</span><span class="w ${esc(l.weight)}">${esc(l.weight)}</span><span class="o">${esc(l.observed)}</span><span class="s">${esc(l.says)}</span></li>`).join('');
  $('#receiptBody').innerHTML = `
    <div class="rc">
      <div class="rc-left">
        <div class="lbl-sm">Who paid</div>
        <div class="who${inv ? ' inv' : ''}">${who}</div>
        <div class="outcome-row"><span class="tag solid">${esc(p.outcome)}</span><span class="tag">${esc(p.confidence)}</span>${source ? `<span class="lbl-sm">${esc(source)}</span>` : ''}</div>
        <p class="rc-headline">${esc(p.headline)}</p>
        ${quota ? `
        <div>
          <div class="lbl-sm">Padding — reserved but never used</div>
          <div class="pad-big mono" data-v="0">0%</div>
          <div class="padbar"><span class="used"></span><span class="waste"></span></div>
          <div class="legend mono"><span>gas cost ${pros(p.feeWei)}</span><span>budget charged ${pros(p.quotaChargedWei)} PROS</span></div>
        </div>` : ''}
        ${p.revertReason ? `<div><div class="lbl-sm">Why it failed</div><div>${esc(p.revertReason)}</div></div>` : ''}
      </div>
      <div class="rc-right">
        <div class="lbl-sm">Evidence — independent lines, counted</div>
        <ol class="ev">${lines || '<li><span class="n">No receipt</span><span class="o">Pending, dropped, or rejected before inclusion.</span></li>'}</ol>
        ${p.blockNumber ? `<dl class="txfacts mono">
          <div><dt class="lbl-sm">Block</dt><dd>${fmtInt(p.blockNumber)}</dd></div>
          <div><dt class="lbl-sm">Type · status</dt><dd>${esc(p.type)} · ${esc(p.status)}</dd></div>
          <div><dt class="lbl-sm">Gas used / limit</dt><dd>${fmtInt(p.gasUsed)} / ${fmtInt(p.gasLimit)}</dd></div>
          <div><dt class="lbl-sm">Declared payer</dt><dd>${esc(short(p.declaredPayer))}</dd></div>
        </dl>` : ''}
        <a class="pill scan" href="${esc(p.explorerUrl)}" target="_blank" rel="noopener noreferrer">View on Pharosscan <span class="arrow">↗</span></a>
      </div>
    </div>`;
  if (quota) {
    const el = $('.pad-big', $('#receiptBody'));
    countTo(el, Number(p.paddingWastePct ?? 0), { dur: 1100, fmt: (n) => `${n.toFixed(1)}%` });
    requestAnimationFrame(() => $('.padbar .used').style.setProperty('width', `${Math.max(1, usedPct)}%`));
  }
}

// ---------- agent ----------
const KIND = { start: 'goal', think: 'think', check: 'check', decide: 'decide', send: 'send', proof: 'proof', model: 'model', stop: 'stop', done: 'done', error: 'error' };
const typeQueue = [];
let typing = false;
function pushLine(ev) {
  typeQueue.push(ev);
  if (!typing) drain();
}
function drain() {
  const ev = typeQueue.shift();
  if (!ev) { typing = false; return; }
  typing = true;
  const body = $('#termBody');
  const row = document.createElement('div');
  row.className = `tl ${ev.kind}`;
  row.innerHTML = `<span class="k">${esc(KIND[ev.kind] ?? ev.kind)}</span><span class="t"></span>`;
  body.appendChild(row);
  const t = $('.t', row);
  const text = ev.text;
  let i = 0;
  const speed = typeQueue.length > 6 ? 6 : 2;
  const tick = () => {
    i = Math.min(text.length, i + speed);
    t.textContent = text.slice(0, i);
    body.scrollTop = body.scrollHeight;
    if (i < text.length) requestAnimationFrame(tick);
    else {
      if (ev.explorerUrl) t.insertAdjacentHTML('beforeend', ` <a href="${esc(ev.explorerUrl)}" target="_blank" rel="noopener noreferrer">↗ pharosscan</a>`);
      drain();
    }
  };
  tick();
}
function updateMeter(m) {
  if (!m) return;
  const allow = big(m.allowanceWei) || 1n;
  const used = big(m.usedWei) || 0n;
  $('#mUsed').textContent = `${pros(used)} / ${pros(allow)} PROS`;
  $('#mBar').style.setProperty('width', `${Math.min(100, Number((used * 1000n) / allow) / 10)}%`);
  $('#mDone').textContent = m.done;
  $('#mPaid').textContent = `${pros(m.senderPaidWei)} PROS`;
  $('#mLeft').textContent = m.sponsorRemainingWei !== null && m.sponsorRemainingWei !== undefined ? `${pros(m.sponsorRemainingWei, 5)} PROS` : '—';
}
function runAgent() {
  if (state.agentES) return;
  const live = $('#agentLive').checked;
  const qs = new URLSearchParams({ calls: String(state.calls), live: live ? '1' : '0', selfPay: $('#agentSelfPay').checked ? '1' : '0', allowance: '0.0002' });
  $('#termBody').innerHTML = '';
  $('#termDot').classList.add('on');
  $('#termMode').textContent = live ? 'live' : state.info?.mock ? 'mock · dry run' : 'dry run';
  $('#termMode').classList.toggle('live', live);
  $('#runAgent').disabled = true;
  const es = new EventSource(`/api/agent?${qs}`);
  state.agentES = es;
  es.onmessage = (m) => {
    const ev = JSON.parse(m.data);
    pushLine(ev);
    updateMeter(ev.model);
    if (ev.kind === 'done' || ev.kind === 'error') finish();
  };
  es.onerror = () => finish();
  function finish() {
    es.close();
    state.agentES = null;
    $('#termDot').classList.remove('on');
    $('#runAgent').disabled = false;
  }
}

// ---------- wire up ----------
document.querySelectorAll('.seg-btn').forEach((b) =>
  b.addEventListener('click', () => {
    document.querySelectorAll('.seg-btn').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', String(x === b)); });
    state.call = b.dataset.call;
    $('#seg').dataset.v = state.call;
    $('#padded').disabled = state.call === 'run0';
  }));
$('#padded').addEventListener('change', (e) => (state.padded = e.target.checked));
$('#checkAll').addEventListener('click', async () => { for (const slot of Object.keys(state.cards)) await check(slot); });
$('#proveForm').addEventListener('submit', (e) => { e.preventDefault(); proveHash($('#hashInput').value.trim()); });
$('#callsDown').addEventListener('click', () => { state.calls = Math.max(1, state.calls - 1); $('#callsVal').textContent = state.calls; });
$('#callsUp').addEventListener('click', () => { state.calls = Math.min(20, state.calls + 1); $('#callsVal').textContent = state.calls; });
$('#runAgent').addEventListener('click', runAgent);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#modal').hidden = true; });

// test/screenshot hooks (no effect unless called)
window.whopays = { idle: () => !typing && !state.agentES && typeQueue.length === 0, check, doSend, proveHash, runAgent, setPadded: (v) => { $('#padded').checked = v; state.padded = v; }, setCall: (c) => document.querySelector(`.seg-btn[data-call="${c}"]`).click() };
revealAll();
boot();
