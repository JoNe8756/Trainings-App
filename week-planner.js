// === WEEK PLANNER (backlog item 70, phase 1) ===
/* Plans the current week from the journeys only.
   • Joel sets his training days: per weekday how many trainings and how many minutes
     (localStorage "weekSchedule", mapped in EXPORT_CATEGORIES → settings).
   • The week itself is NOT stored: it is worked out fresh every time from the schedule,
     the journeys and their completion dates. So a missed slot simply means its session
     is still open and lands in the next free slot; nothing can get out of sync.
   • One journey session per slot, only where the session's duration fits the slot,
     at most one session of the same journey per day.
   • Week template: each training slot can be fixed to a journey; it repeats every week.
   • Auto slots follow Joel's priority order (then: most still wanted, furthest behind).
     More sessions than slots: the rest waits for next week.
   • A day counts as done only when a journey session was completed on it.
   Reuses: _journeys, _journeyNextSession, openJourneySheet, getJourneyColor, _esc. */

const WP_KEY = 'weekSchedule';
const WP_DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WP_ORDER = [1, 2, 3, 4, 5, 6, 0];   /* week starts on Monday */

/* weekSchedule = { "1": { n: 1, mins: 60, slots: [[journeyId, ...], ...] }, ..., priority: { "<journeyId>": 1|2|3 } }
   keys "0".."6" = JS weekday (0 = Sunday). slots: per training the journeys fixed to it (the week
   template, repeated every week); [] = Auto. A training can hold several journey sessions.
   priority: level per journey for Auto trainings (1 = high, 2 = normal, 3 = low; equal levels allowed).
   Older formats still read: slots [id|null] and priority [id, ...] (list order → levels).
   Garbage reads as empty. */
function _wpRaw() {
  let raw;
  try { raw = JSON.parse(localStorage.getItem(WP_KEY) || '{}'); } catch (e) { raw = {}; }
  return (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
}
/* a journey id: a real number or a numeric string; true/false/objects are garbage */
function _wpId(x) {
  if (typeof x === 'number') return isFinite(x) ? x : null;
  if (typeof x === 'string' && x.trim() !== '' && isFinite(Number(x))) return Number(x);
  return null;
}
function _wpIds(v) {
  const arr = Array.isArray(v) ? v : (v == null ? [] : [v]);
  const out = [];
  arr.forEach(x => { const id = _wpId(x); if (id !== null && !out.includes(id)) out.push(id); });
  return out;
}
function wpGetSchedule() {
  const raw = _wpRaw(), out = {};
  for (let d = 0; d < 7; d++) {
    const v = raw[d];
    if (!v || typeof v !== 'object') continue;
    const n = Math.min(3, Math.max(0, parseInt(v.n, 10) || 0));
    const mins = Math.min(240, Math.max(15, parseInt(v.mins, 10) || 60));
    const src = Array.isArray(v.slots) ? v.slots : [];
    const slots = [];
    for (let k = 0; k < n; k++) slots.push(_wpIds(src[k]));
    if (n > 0) out[d] = { n, mins, slots };
  }
  return out;
}
/* → { id: level } with level 1..3; journeys not listed are 2 (normal) */
function wpGetPriority() {
  const p = _wpRaw().priority, out = {};
  if (Array.isArray(p)) p.map(_wpId).filter(id => id !== null).forEach((id, i) => { if (!(id in out)) out[id] = Math.min(3, i + 1); });
  else if (p && typeof p === 'object') Object.keys(p).forEach(k => {
    const id = Number(k), lv = parseInt(p[k], 10);
    if (isFinite(id) && lv >= 1 && lv <= 3) out[id] = lv;
  });
  return out;
}
function wpPriorityOf(id, prio) { const lv = (prio || wpGetPriority())[id]; return lv >= 1 && lv <= 3 ? lv : 2; }
function wpSetSchedule(s, priority) {
  const out = Object.assign({}, s || {});
  out.priority = (priority && typeof priority === 'object') ? priority : wpGetPriority();
  localStorage.setItem(WP_KEY, JSON.stringify(out));
}
function wpHasSchedule() { return Object.keys(wpGetSchedule()).length > 0; }

function _wpDayStart(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function _wpWeekStart(now) {
  const d = _wpDayStart(now || new Date());
  const back = (d.getDay() + 6) % 7;   /* days since Monday */
  d.setDate(d.getDate() - back);
  return d;
}
function _wpDayKey(d) { return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }

function _wpSessionMins(j, s) {
  return (s && s.duration > 0) ? s.duration : (j.sessionDuration > 0 ? j.sessionDuration : 0);
}

/* ordered list of not-yet-completed sessions of a journey */
function _wpPending(j) {
  const out = [], done = j.completedSessions || [];
  (j.weeks || []).forEach((w, wi) => (w.sessions || []).forEach((s, si) => {
    if (!done.includes(wi + '-' + si)) out.push({ wi, si, s, week: w.week || (wi + 1) });
  }));
  return out;
}

/* sessions of this journey completed inside [from, to) → [{ token, date }] */
function _wpDoneBetween(j, from, to) {
  const out = [], dates = j.completedDates || {};
  (j.completedSessions || []).forEach(token => {
    let t = Date.parse(dates[token]);
    /* older completions have no stored date: read it from the workout history */
    if (!isFinite(t) && typeof _journeySessionDoneDate === 'function') {
      const [wi, si] = String(token).split('-').map(Number);
      const h = _journeySessionDoneDate(j, wi, si);
      if (h) t = h;
    }
    if (isFinite(t) && t >= from.getTime() && t < to.getTime()) out.push({ token, date: new Date(t) });
  });
  return out;
}

/* how many sessions the journey wants per week: the size of the week its next session is in */
function _wpPerWeek(j) {
  const next = typeof _journeyNextSession === 'function' ? _journeyNextSession(j) : null;
  const w = next ? (j.weeks || [])[next.wi] : (j.weeks || [])[0];
  return w ? (w.sessions || []).length : 0;
}

/* how far behind a journey is: sessions expected by now since it was created minus sessions done */
function _wpBehind(j, now) {
  const created = Date.parse(j.createdAt);
  if (!isFinite(created)) return 0;
  const weeks = Math.max(0, (now - created) / (7 * 864e5));
  return weeks * _wpPerWeek(j) - (j.completedSessions || []).length;
}

/* The plan of the week containing `now`.
   → { days: [{ date, dow, isToday, isPast, extraDone,
                slots: [{ mins, fixed: [ids], entries: [{ journey, item, done }], state, journey, item }] }],
       unplaced: [{ journey, item }] }
   state: 'done' | 'planned' | 'missed' | 'free'; journey/item = the first entry (shortcut). */
function wpBuildWeek(now) {
  now = now || new Date();
  const sched = wpGetSchedule();
  const prio = wpGetPriority();
  const start = _wpWeekStart(now), end = new Date(start); end.setDate(end.getDate() + 7);
  const today = _wpDayStart(now).getTime();
  const journeys = (typeof _journeys !== 'undefined' ? _journeys : []).filter(j => _wpPending(j).length || _wpDoneBetween(j, start, end).length);

  const days = WP_ORDER.map((dow, i) => {
    const date = new Date(start); date.setDate(start.getDate() + i);
    const t = date.getTime();
    const sd = sched[dow];
    const slots = [];
    for (let k = 0; k < (sd ? sd.n : 0); k++) slots.push({ mins: sd.mins, fixed: sd.slots[k] || [], entries: [] });
    return { date, dow, isToday: t === today, isPast: t < today, slots, extraDone: [] };
  });
  const dayOf = d => days.find(x => _wpDayKey(x.date) === _wpDayKey(d));
  const usedOn = (day, id) => day.slots.some(x => x.entries.some(e => e.journey.id === id));
  const minsOf = e => _wpSessionMins(e.journey, e.item.s);
  /* minutes still free in a training; a session without a known duration fills it */
  const room = slot => slot.entries.some(e => !minsOf(e)) ? 0 : slot.mins - slot.entries.reduce((n, e) => n + minsOf(e), 0);

  /* 1) sessions already done this week sit on the day they were done
        (the training fixed to that journey first, then an Auto one, then the first one) */
  journeys.forEach(j => _wpDoneBetween(j, start, end).forEach(dn => {
    const day = dayOf(dn.date);
    if (!day) return;
    const [wi, si] = dn.token.split('-').map(Number);
    const s = ((j.weeks || [])[wi] || {}).sessions?.[si];
    const item = { wi, si, s, week: ((j.weeks || [])[wi] || {}).week || (wi + 1) };
    const slot = day.slots.find(x => x.fixed.includes(j.id)) || day.slots.find(x => !x.fixed.length && !x.entries.length) || day.slots[0];
    if (slot) slot.entries.push({ journey: j, item, done: true });
    else day.extraDone.push({ journey: j, item });   /* done on a non-training day */
  }));

  /* 2) what each journey still wants this week, in session order */
  const want = journeys.map(j => {
    const doneWeek = _wpDoneBetween(j, start, end).length;
    const quota = Math.max(0, _wpPerWeek(j) - doneWeek);
    return { j, queue: _wpPending(j).slice(0, quota), behind: _wpBehind(j, now.getTime()), lv: wpPriorityOf(j.id, prio) };
  }).filter(x => x.queue.length);
  const open = days.filter(d => !d.isPast);
  const order = (a, b) => (a.lv - b.lv) || (b.queue.length - a.queue.length) || (b.behind - a.behind);
  const add = (slot, w) => slot.entries.push({ journey: w.j, item: w.queue.shift(), done: false });

  /* 3a) week template: each journey fixed to a training gets its next open session there
         (your own choice, so no duration check). Nothing left for it this week → skipped. */
  open.forEach(day => day.slots.forEach(slot => slot.fixed.forEach(id => {
    const w = want.find(x => x.j.id === id && x.queue.length);
    if (w && !usedOn(day, id)) add(slot, w);
  })));

  /* 3b) spread: every still-empty training gets one session (priority level, then most still
         wanted this week, then furthest behind), only if it fits the training's time */
  open.forEach(day => day.slots.forEach(slot => {
    if (slot.entries.length) return;
    const pick = want.filter(w => w.queue.length && !usedOn(day, w.j.id))
      .filter(w => { const m = _wpSessionMins(w.j, w.queue[0].s); return !m || m <= slot.mins; })
      .sort(order)[0];
    if (pick) add(slot, pick);
  }));

  /* 3c) combine: sessions still left go into trainings that have time left, so one training
         can hold several journey sessions */
  open.forEach(day => day.slots.forEach(slot => {
    for (;;) {
      const left = room(slot);
      const pick = want.filter(w => w.queue.length && !usedOn(day, w.j.id))
        .filter(w => { const m = _wpSessionMins(w.j, w.queue[0].s); return m > 0 && m <= left; })
        .sort(order)[0];
      if (!pick) break;
      add(slot, pick);
    }
  }));

  /* 3d) a journey's planned sessions stay in order over the days */
  const byJ = new Map();
  open.forEach(day => day.slots.forEach(slot => slot.entries.forEach(e => {
    if (e.done) return;
    if (!byJ.has(e.journey.id)) byJ.set(e.journey.id, []);
    byJ.get(e.journey.id).push(e);
  })));
  byJ.forEach(list => {
    const items = list.map(x => x.item).sort((a, b) => (a.wi - b.wi) || (a.si - b.si));
    list.forEach((x, i) => { x.item = items[i]; });
  });

  /* state + shortcuts */
  days.forEach(day => day.slots.forEach(slot => {
    const planned = slot.entries.some(e => !e.done);
    slot.state = planned ? 'planned' : slot.entries.length ? 'done' : (day.isPast ? 'missed' : 'free');
    const first = slot.entries.find(e => !e.done) || slot.entries[0];
    slot.journey = first ? first.journey : null;
    slot.item = first ? first.item : null;
  }));

  const unplaced = [];
  want.forEach(w => w.queue.forEach(item => unplaced.push({ journey: w.j, item })));
  return { days, unplaced };
}

/* today's first training with something planned → { entries: [{ journey, item }], mins, journey, item } */
function wpTodaysTraining(now) {
  const wk = wpBuildWeek(now);
  const day = wk.days.find(d => d.isToday);
  if (!day) return null;
  const slot = day.slots.find(s => s.state === 'planned');
  if (!slot) return null;
  const entries = slot.entries.filter(e => !e.done);
  return { entries, mins: slot.mins, journey: entries[0].journey, item: entries[0].item };
}

/* Start today's training: one session → the journey preview sheet; several → one workout
   with all of them (each is checked and counted like a session added with the + button). */
function wpStartToday(source, warmup) {
  const t = wpTodaysTraining();
  if (!t) return;
  if (t.entries.length === 1) {
    if (source === 'library') _journeyWarmupNext = !!warmup;
    openJourneySheet(t.journey.id, source);
    return;
  }
  if (_workoutActive) { if (typeof showToast === 'function') showToast('Finish or resume the current workout first'); return; }
  const go = () => _startCombinedJourneyWorkout(t.entries);
  if (warmup) startWithWarmup(null, go); else go();
}

// === WEEK PLANNER: SUMMARY CARD ===
function _wpSessionTitle(item) {
  const s = item && item.s;
  return (s && (s.planName || s.day)) || ('Session ' + ((item && item.si) + 1));
}

let _wpMonthOpen = false;   /* This week card: week strip (default) or the full month calendar */
function renderWeekPlan() {
  const el = document.getElementById('week-plan-section');
  if (!el) return;
  const hasJourneys = (typeof _journeys !== 'undefined' ? _journeys : []).some(j => _wpPending(j).length);
  if (!wpHasSchedule()) {
    if (!hasJourneys) { el.innerHTML = ''; if (typeof renderTrainingCalendar === 'function') { try { renderTrainingCalendar(); } catch (e) {} } return; }
    el.innerHTML = `<div class="sum-title">This week</div>
      <div class="wp-card wp-empty">
        <div class="wp-empty-txt">Tell the app on which days you train, and it plans your journey sessions for the week.</div>
        <button type="button" class="wp-btn" id="wp-setup-btn">Set training days</button>
      </div>`;
    el.querySelector('#wp-setup-btn').addEventListener('click', openWeekSetup);
    if (typeof renderTrainingCalendar === 'function') { try { renderTrainingCalendar(); } catch (e) {} }
    return;
  }
  const wk = wpBuildWeek();
  const today = wk.days.find(d => d.isToday);
  /* days with any logged training (same as the calendar): number filled violet */
  const trainedKeys = new Set((typeof workouts !== 'undefined' && Array.isArray(workouts) ? workouts : [])
    .map(w => { const t = new Date(w && w.date); return isNaN(t) ? null : _wpDayKey(t); }).filter(Boolean));
  const todayPlanned = today ? today.slots.filter(s => s.state === 'planned') : [];
  const todayDone = today ? today.slots.filter(s => s.state === 'done').length + today.extraDone.length : 0;

  const chips = wk.days.map(d => {
    const states = d.slots.map(s => s.state);
    let cls = 'rest';
    if (d.slots.length) {
      if (states.every(s => s === 'done')) cls = 'done';
      else if (states.includes('missed') && !states.includes('planned')) cls = 'missed';
      else if (states.includes('planned')) cls = 'planned';
      else if (states.includes('done')) cls = 'done';
      else cls = 'free';
    } else if (d.extraDone.length) cls = 'done';
    /* one dot per journey session (a training can hold several); empty training = one ring */
    const dots = d.slots.map(s => s.entries.length
      ? s.entries.map(e => `<span class="wp-dot wp-${e.done ? 'done' : 'planned'}" style="--jc:${getJourneyColor(e.journey.id)}"></span>`).join('')
      : `<span class="wp-dot wp-${s.state}"></span>`).join('');
    return `<div class="wp-day wp-day-${cls}${d.isToday ? ' wp-today' : ''}${trainedKeys.has(_wpDayKey(d.date)) ? ' wp-trained' : ''}">
      <span class="wp-day-name">${WP_DAY_NAMES[d.dow].slice(0, 2)}</span>
      <span class="wp-day-num">${d.date.getDate()}</span>
      <span class="wp-dots">${dots}</span>
    </div>`;
  }).join('');

  let todayHTML;
  if (todayPlanned.length) {
    const s0 = todayPlanned[0];
    const ents = s0.entries.filter(e => !e.done);
    const mins = ents.reduce((n, e) => n + _wpSessionMins(e.journey, e.item.s), 0);
    todayHTML = `<div class="wp-today-row" style="--jc:${getJourneyColor(s0.journey.id)}">
        <div class="wp-today-info">
          <div class="wp-today-lbl">TODAY${todayPlanned.length > 1 ? ' · TRAINING 1 OF ' + todayPlanned.length : ''}</div>
          <div class="wp-today-name"></div>
          <div class="wp-today-sub"></div>
        </div>
        <button type="button" class="wp-btn wp-start" id="wp-start-today">Start</button>
      </div>`;
    el.dataset.todayJourney = s0.journey.id;
    el._wpToday = ents.length > 1
      ? { name: ents.map(e => _wpSessionTitle(e.item)).join(' + '), sub: ents.map(e => e.journey.name).join(' + ') + (mins ? ' · ~' + mins + ' min' : '') }
      : { name: _wpSessionTitle(s0.item), sub: s0.journey.name + ' · Week ' + s0.item.week + (mins ? ' · ~' + mins + ' min' : '') };
  } else if (todayDone) {
    todayHTML = `<div class="wp-today-row wp-today-done">✓ Today's training is done</div>`;
  } else if (today && today.slots.length === 0) {
    todayHTML = `<div class="wp-today-row wp-today-rest">Rest day</div>`;
  } else {
    todayHTML = `<div class="wp-today-row wp-today-rest">Nothing planned today</div>`;
  }

  const unplacedHTML = wk.unplaced.length
    ? `<div class="wp-note">${wk.unplaced.length} session${wk.unplaced.length > 1 ? 's' : ''} did not fit this week and move${wk.unplaced.length > 1 ? '' : 's'} to next week.</div>` : '';

  el.innerHTML = `<div class="sum-title wp-title-row"><span>${_wpMonthOpen ? 'Calendar' : 'This week'}</span><button type="button" class="wp-edit" id="wp-edit-btn">Edit days</button></div>
    <div class="wp-card">
      ${_wpMonthOpen ? '<div id="wp-month"></div>' : `<div class="wp-week">${chips}</div>`}
      <button type="button" class="wp-month-toggle" id="wp-month-toggle" aria-expanded="${_wpMonthOpen}">${_wpMonthOpen ? 'Show week' : 'Show month'}<span class="wp-month-chev${_wpMonthOpen ? ' open' : ''}">›</span></button>
      ${_wpMonthOpen ? '<div class="wp-legend"><span><i class="wp-key-on"></i>trained</span><span><i class="wp-key-plan"></i>planned this week</span></div>' : `<div class="wp-legend"><span><i class="wp-dot wp-planned"></i>planned</span><span><i class="wp-dot wp-done"></i>done</span><span><i class="wp-dot wp-missed"></i>missed</span><span><i class="wp-dot wp-free"></i>open</span></div>`}
      ${todayHTML}
      ${unplacedHTML}
    </div>`;
  if (el._wpToday) {
    const n = el.querySelector('.wp-today-name'), sb = el.querySelector('.wp-today-sub');
    if (n) n.textContent = el._wpToday.name;
    if (sb) sb.textContent = el._wpToday.sub;
    el._wpToday = null;
  }
  el.querySelector('#wp-edit-btn').addEventListener('click', openWeekSetup);
  el.querySelector('#wp-month-toggle').addEventListener('click', () => { _wpMonthOpen = !_wpMonthOpen; renderWeekPlan(); });
  /* calendar: fill the month view (or hide the separate calendar card) */
  if (typeof renderTrainingCalendar === 'function') { try { renderTrainingCalendar(); } catch (e) {} }
  const st = el.querySelector('#wp-start-today');
  if (st) st.addEventListener('click', () => wpStartToday('summary', false));
}

// === WEEK PLANNER: SET TRAINING DAYS SHEET (days, week template, priority) ===
function _wpPlannable() {
  return (typeof _journeys !== 'undefined' ? _journeys : []).filter(j => _wpPending(j).length);
}
function openWeekSetup() {
  const sched = wpGetSchedule();
  const journeys = _wpPlannable();
  const ids = new Set(journeys.map(j => j.id));
  const draft = {};
  for (let d = 0; d < 7; d++) draft[d] = sched[d]
    ? { n: sched[d].n, mins: sched[d].mins, slots: sched[d].slots.map(arr => arr.filter(x => ids.has(x))) }
    : { n: 0, mins: 60, slots: [] };
  /* priority level per journey: 1 high, 2 normal, 3 low (equal levels allowed) */
  const savedPrio = wpGetPriority();
  const prio = {};
  journeys.forEach(j => { prio[j.id] = wpPriorityOf(j.id, savedPrio); });

  let el = document.getElementById('wp-setup-backdrop');
  if (el) el.remove();
  el = document.createElement('div');
  el.id = 'wp-setup-backdrop';
  el.className = 'sds-backdrop';
  el.innerHTML = `<div class="sds-sheet">
      <div class="sds-title">Training days</div>
      <div class="wp-setup-sub">Pick your days, how many trainings and how long. Add journeys to a training to build your week — it repeats every week. A training can hold several journeys. Trainings without a journey (Auto) are filled by priority.</div>
      <div class="wp-setup-scroll">
        <div class="sds-card wp-setup-list"></div>
        <div class="wp-prio-wrap"></div>
      </div>
      <button type="button" class="sds-apply" id="wp-setup-save">Save</button>
      <button type="button" class="sds-later" id="wp-setup-cancel">Cancel</button>
    </div>`;
  document.body.appendChild(el);
  const list = el.querySelector('.wp-setup-list');
  const prioWrap = el.querySelector('.wp-prio-wrap');
  const jName = id => { const j = journeys.find(x => x.id === id); return j ? j.name : ''; };

  const fmtMins = m => m >= 60 ? (Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + (m % 60) : '')) : m + ' min';
  function draw() {
    list.innerHTML = WP_ORDER.map(d => {
      const v = draft[d], on = v.n > 0;
      while (v.slots.length < v.n) v.slots.push([]);
      v.slots.length = v.n;
      const slotRows = on && journeys.length ? v.slots.map((arr, k) => {
        const free = journeys.filter(j => !arr.includes(j.id));
        return `
        <div class="wp-slot" data-k="${k}">
          <span class="wp-slot-lbl">${v.n > 1 ? 'Training ' + (k + 1) : 'Journeys'}</span>
          <div class="wp-slot-chips">
            ${arr.length ? arr.map(id => `<button type="button" class="wp-chip" data-act="rm" data-id="${id}" style="--jc:${getJourneyColor(id)}" aria-label="Remove journey"><span class="wp-slot-dot on"></span><span class="wp-chip-name"></span><span class="wp-chip-x">×</span></button>`).join('') : '<span class="wp-chip wp-chip-auto">Auto</span>'}
            ${free.length ? `<span class="wp-chip wp-chip-add">+ Journey
              <select data-act="slot" aria-label="Add a journey to this training">
                <option value="" selected disabled>Add journey…</option>
                ${free.map(j => `<option value="${j.id}">${_esc(j.name)}</option>`).join('')}
              </select></span>` : ''}
          </div>
        </div>`;
      }).join('') : '';
      return `<div class="wp-setup-block${on ? ' on' : ''}" data-d="${d}">
        <div class="wp-setup-row${on ? ' on' : ''}">
          <button type="button" class="wp-setup-day" data-act="toggle" aria-pressed="${on}">${WP_DAY_NAMES[d]}</button>
          ${on ? `
          <div class="wp-step" aria-label="Trainings">
            <button type="button" data-act="n-" ${v.n <= 1 ? 'disabled' : ''}>−</button>
            <span>${v.n}×</span>
            <button type="button" data-act="n+" ${v.n >= 3 ? 'disabled' : ''}>+</button>
          </div>
          <div class="wp-step wp-step-mins" aria-label="Minutes">
            <button type="button" data-act="m-" ${v.mins <= 15 ? 'disabled' : ''}>−</button>
            <span>${fmtMins(v.mins)}</span>
            <button type="button" data-act="m+" ${v.mins >= 240 ? 'disabled' : ''}>+</button>
          </div>` : '<span class="wp-setup-off">Rest day</span>'}
        </div>${slotRows}
      </div>`;
    }).join('');
    list.querySelectorAll('.wp-chip[data-id]').forEach(c => { c.querySelector('.wp-chip-name').textContent = jName(Number(c.dataset.id)); c.setAttribute('aria-label', 'Remove ' + jName(Number(c.dataset.id))); });
    drawPrio();
  }
  function drawPrio() {
    if (journeys.length < 2) { prioWrap.innerHTML = ''; return; }
    const lv = [[1, 'High'], [2, 'Normal'], [3, 'Low']];
    prioWrap.innerHTML = `<div class="wp-prio-title">Priority for Auto trainings</div>
      <div class="sds-card wp-prio-list">${journeys.map(j => `
        <div class="wp-prio-row" data-id="${j.id}" style="--jc:${getJourneyColor(j.id)}">
          <span class="wp-slot-dot on"></span>
          <span class="wp-prio-name"></span>
          <div class="wp-prio-seg">${lv.map(([n, t]) => `<button type="button" data-lv="${n}" class="${prio[j.id] === n ? 'on' : ''}" aria-pressed="${prio[j.id] === n}">${t}</button>`).join('')}</div>
        </div>`).join('')}</div>`;
    prioWrap.querySelectorAll('.wp-prio-row').forEach(r => { r.querySelector('.wp-prio-name').textContent = jName(Number(r.dataset.id)); });
  }
  list.addEventListener('click', e => {
    const b = e.target.closest('button[data-act]');
    if (!b || b.disabled) return;
    const d = +b.closest('.wp-setup-block').dataset.d, v = draft[d];
    const act = b.dataset.act;
    if (act === 'rm') { const k = +b.closest('.wp-slot').dataset.k; v.slots[k] = v.slots[k].filter(x => x !== Number(b.dataset.id)); }
    else if (act === 'toggle') v.n = v.n > 0 ? 0 : 1;
    else if (act === 'n-') v.n = Math.max(1, v.n - 1);
    else if (act === 'n+') v.n = Math.min(3, v.n + 1);
    else if (act === 'm-') v.mins = Math.max(15, v.mins - 15);
    else if (act === 'm+') v.mins = Math.min(240, v.mins + 15);
    draw();
  });
  list.addEventListener('change', e => {
    const sel = e.target.closest('select[data-act="slot"]');
    if (!sel) return;
    const d = +sel.closest('.wp-setup-block').dataset.d, k = +sel.closest('.wp-slot').dataset.k;
    if (sel.value) draft[d].slots[k] = draft[d].slots[k].concat(Number(sel.value));
    draw();
  });
  prioWrap.addEventListener('click', e => {
    const b = e.target.closest('button[data-lv]');
    if (!b) return;
    prio[Number(b.closest('.wp-prio-row').dataset.id)] = Number(b.dataset.lv);
    drawPrio();
  });
  draw();
  const close = () => { el.classList.remove('open'); setTimeout(() => el.remove(), 320); };
  el.addEventListener('click', e => { if (e.target === el) close(); });
  el.querySelector('#wp-setup-cancel').addEventListener('click', close);
  el.querySelector('#wp-setup-save').addEventListener('click', () => {
    const out = {};
    for (let d = 0; d < 7; d++) if (draft[d].n > 0) out[d] = { n: draft[d].n, mins: draft[d].mins, slots: draft[d].slots.slice(0, draft[d].n) };
    wpSetSchedule(out, prio);
    close();
    renderWeekPlan();
  });
  requestAnimationFrame(() => el.classList.add('open'));
}

/* first paint: the Summary may have rendered before this file loaded */
renderWeekPlan();
