/* Extracted from index.html — Workout logging screen, exercise cards & sets,
   intensity calc, ghost mode, rest timer/stopwatch, break timer, Killer Set,
   warmup (general+strength), post-workout summary, journey-session integration,
   add-exercise flow. Loaded early (after app.js) because restore-on-load, _pickVoice()
   and init-time renderers reference these at page load. */

  // === EFFORT SCORE (⚡) — backlog item 54, replaces the old difficulty × reps × kg formula ===
  // Each set scores 0–10: how much of YOUR limit you used at that weight, measured against your best
  // performance in the same exercise BEFORE that set (last 180 days; older history if nothing recent).
  //   • load: gym exercises (type 'w') = kg on the bar; bodyweight exercises = bodyweight + added kg
  //   • reps: your best set becomes an estimated max (Epley: load × (1 + reps/30)); from it we know how many
  //           reps you could do at today's load. Score = 10 × the larger of (reps done ÷ reps possible)^0.7
  //           and (1 − reps left in the tank ÷ 10)
  //   • holds: the same with seconds (best load × seconds)
  //   • a set at or beyond your best scores 10; the first time you do an exercise a set scores 6 (estimate)
  // A training's ⚡ is the sum of its sets, so trainings of any kind can be compared.
  // calcSetPerformance() is the separate strength number (only comparable within one exercise).
  const EFFORT_LOOKBACK_DAYS = 180;
  const EFFORT_FIRST_TIME    = 6;
  const EFFORT_CURVE         = 0.7;

  function _effortNum(v) { const n = parseFloat(v); return (isFinite(n) && n > 0) ? n : 0; }

  /* load that is moved: kg for gym exercises (0 = logged without kg), bodyweight + added kg otherwise */
  function _effortLoad(meta, kg) {
    if (meta.type === 'w') return kg > 0 ? kg : 0;
    return Math.max(getUserBW() || 0, 1) + kg;
  }

  /* strength of one set: estimated max for reps, load × seconds for holds, plain reps for gym sets without kg */
  function calcSetPerformance(name, reps, kg) {
    const meta = getExMeta((name || '').trim());
    const r = _effortNum(reps), w = _effortNum(kg);
    if (!r) return 0;
    const L = _effortLoad(meta, w);
    let p;
    if (meta.tb)  p = r * (L || 1);
    else if (!L)  p = r;
    else          p = L * (1 + r / 30);
    return isFinite(p) ? p : 0;
  }

  /* per exercise: every logged set as { t: time, p: performance, noKg } — rebuilt when the history changes */
  let _effCache = { sig: '', at: 0, map: null };
  function _effortIndex() {
    const list = (typeof workouts !== 'undefined' && Array.isArray(workouts)) ? workouts : [];
    const sig = list.length + '|' + (list[0] && list[0].date) + '|' + getUserBW() + '|' + (localStorage.getItem('customExMeta') || '').length;
    if (_effCache.map && _effCache.sig === sig && Date.now() - _effCache.at < 2000) return _effCache.map;
    const map = new Map();
    list.forEach(w => {
      const t = Date.parse(w && w.date);
      if (!isFinite(t)) return;
      (w.exercises || []).forEach(ex => {
        const name = (ex.name || '').trim();
        if (!name) return;
        const meta = getExMeta(name);
        (ex.sets || []).forEach(st => {
          const p = calcSetPerformance(name, st.reps, st.kg);
          if (!(p > 0)) return;
          if (!map.has(name)) map.set(name, []);
          map.get(name).push({ t, p, noKg: meta.type === 'w' && !_effortNum(st.kg) });
        });
      });
    });
    _effCache = { sig, at: Date.now(), map };
    return map;
  }

  /* best performance up to and including the training at atMs (its own sets count, later trainings never;
     recent window first, then older history) */
  function _effortCapacity(name, atMs, noKg) {
    const arr = _effortIndex().get(name);
    if (!arr) return 0;
    const from = atMs - EFFORT_LOOKBACK_DAYS * 864e5;
    let recent = 0, older = 0;
    for (const e of arr) {
      if (e.t > atMs || e.noKg !== noKg) continue;
      if (e.t >= from) { if (e.p > recent) recent = e.p; }
      else if (e.p > older) older = e.p;
    }
    return recent || older;
  }

  /* atDate: the date of the training the set belongs to (omit for the training in progress).
     sessionSets: the other sets of this exercise in the training in progress (not saved yet), so your best
     set today is the reference when it beats your history (e.g. a new exercise: 9 reps → 10, 6 reps → 8). */
  function calcSetIntensity(name, reps, kg, atDate, sessionSets) {
    const nm = (name || '').trim();
    const meta = getExMeta(nm);
    const r = _effortNum(reps), w = _effortNum(kg);
    if (!r || !isFinite(r)) return 0;
    const perf = calcSetPerformance(nm, r, w);
    if (!(perf > 0)) return 0;
    const t = typeof atDate === 'number' ? atDate : (atDate != null ? Date.parse(atDate) : NaN);
    const atMs = isFinite(t) ? t : Date.now() + 1;
    const noKg = meta.type === 'w' && !w;
    let cap = _effortCapacity(nm, atMs, noKg);
    (sessionSets || []).forEach(st => {
      const sk = _effortNum(st && st.kg);
      if ((meta.type === 'w' && !sk) !== noKg) return;
      const p = calcSetPerformance(nm, st && st.reps, sk);
      if (p > cap) cap = p;
    });
    if (!cap) return EFFORT_FIRST_TIME;
    const L = _effortLoad(meta, w);
    let possible;
    if (meta.tb)   possible = cap / (L || 1);
    else if (noKg) possible = cap;
    else           possible = 30 * (cap / L - 1);
    if (!(possible > 0)) return 10;               /* heavier than your best estimated max */
    const frac = Math.min(1, r / possible);
    let s = Math.pow(frac, EFFORT_CURVE);         /* share of the reps / seconds you could do */
    /* reps sets: also count reps left in the tank — 2 heavy reps with only 3 left are hard even though
       2 of 5 is a small share. Whichever shows the set closer to your limit wins. */
    if (!meta.tb) s = Math.max(s, 1 - (possible - r) / 10);
    const score = Math.round(10 * Math.min(1, s));
    return isFinite(score) ? score : 0;
  }

  function calcSessionIntensity(name, sets, atDate) {
    return (sets || []).reduce((s, st) =>
      s + calcSetIntensity(name, parseFloat(st.reps) || 0, parseFloat(st.kg) || 0, atDate), 0);
  }

  function fmtInt(n) {
    return n >= 10000 ? Math.round(n/1000) + 'k'
         : n >= 1000  ? (n/1000).toFixed(1).replace(/\.0$/, '') + 'k'
         : String(n);
  }

  // === WORKOUT INITIALIZATION ===
  function showWorkoutScreen(targetIdx) {
    ['home', 'progress', 'history', 'exercises'].forEach(t => {
      document.getElementById(t + '-screen').classList.remove('active');
      document.getElementById('tab-' + t).classList.remove('active');
    });
    document.getElementById('workout-screen').classList.add('active');
    const fab = document.getElementById('home-fab-wrap');
    if (fab) fab.style.display = 'none';
    const tabBar = document.querySelector('.tab-bar');
    if (tabBar) tabBar.style.display = 'none';
    document.body.classList.add('nav-hidden');
    updateResumeBanner();
    _showWarmupWorkoutCard();
    _updateRestToggleBtn();
    const cards = _exGetCards();
    if (targetIdx !== undefined && targetIdx !== null) {
      _exCurrentIdx = Math.max(0, Math.min(targetIdx, cards.length - 1));
    } else {
      _exCurrentIdx = Math.max(0, cards.length - 1);
    }
    _exNavUpdate();
  }

  /* Last exercise (from the end) that has a confirmed set with reps > 0;
     falls back to the first exercise when nothing is confirmed yet. */
  function _lastActiveExerciseIdx() {
    const cards = _exGetCards();
    for (let i = cards.length - 1; i >= 0; i--) {
      const doneRows = cards[i].querySelectorAll('.sets-body .set-row.set-done');
      for (const row of doneRows) {
        if ((parseFloat(row.dataset.confirmedReps) || 0) > 0) return i;
      }
    }
    return 0;
  }

  function resumeWorkout() {
    const targetIdx = _lastActiveExerciseIdx();

    const ws = document.getElementById('workout-screen');
    /* Reset any stale positioning before showing */
    ws.style.transform = 'none';
    ws.style.top = '';
    ws.style.margin = '';

    /* Start with opacity 0, switch screen, then fade in */
    ws.style.opacity = '0';
    ws.style.transition = '';
    showWorkoutScreen(targetIdx);

    /* Reset scroll position */
    const scrollEl = document.getElementById('workout-scroll');
    if (scrollEl) scrollEl.scrollTop = 0;

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        ws.style.transition = 'opacity 250ms ease-out';
        ws.style.opacity = '1';
        ws.addEventListener('transitionend', () => {
          ws.style.transition = '';
          ws.style.opacity = '';
        }, { once: true });
      });
    });
  }

  function minimiseWorkout() {
    localStorage.setItem('activeWorkoutExerciseIndex', String(_exCurrentIdx));

    const ws = document.getElementById('workout-screen');
    ws.style.transition = 'opacity 250ms ease-in';
    ws.style.opacity = '0';
    ws.style.pointerEvents = 'none';

    setTimeout(() => {
      ws.style.transition = '';
      ws.style.opacity = '';
      ws.style.pointerEvents = '';
      const tabBar = document.querySelector('.tab-bar');
      if (tabBar) tabBar.style.display = '';
    document.body.classList.remove('nav-hidden');
      showTab('home');
      /* Banner land pulse */
      const banner = document.getElementById('resume-banner');
      if (banner && banner.classList.contains('visible')) {
        banner.classList.remove('banner-land');
        void banner.offsetWidth;
        banner.classList.add('banner-land');
        banner.addEventListener('animationend', () => banner.classList.remove('banner-land'), { once: true });
      }
    }, 250);
  }

  function updateResumeBanner() {
    const banner = document.getElementById('resume-banner');
    if (!banner) return;
    const workoutVisible = document.getElementById('workout-screen').classList.contains('active');
    // === ONE WAY BACK: CENTRE BUTTON ONLY (Joel, 23 Dec 2026) ===
    /* The violet "Workout in progress" bar is no longer shown: the centre Resume
       button does the same and now carries the workout time as its label. */
    void workoutVisible;
    banner.classList.remove('visible');
    /* lets scroll areas leave room so the banner never covers the last cards */
    document.body.classList.toggle('has-resume-banner', banner.classList.contains('visible'));
    _updateHomeFab();
  }

  // === HOME FAB STATE ===
  /* While a workout runs, the resume banner is the one way back: the + button is hidden and
     the bottom nav widens to fill its place (body.workout-running, see styles.css). */
  function _updateHomeFab() {
    const active = !!_workoutActive;
    document.body.classList.toggle('workout-running', active);
    const wrap = document.getElementById('home-fab-wrap');
    const onWorkoutScreen = document.getElementById('workout-screen')?.classList.contains('active');
    if (wrap && !onWorkoutScreen && document.querySelector('.tab-bar')?.style.display !== 'none') wrap.style.display = active ? 'none' : 'flex';
  }

  function _calcElapsedSeconds() {
    const pausedAt = _workoutPausedAt || (_workoutPaused ? Date.now() : 0);
    const extraPaused = pausedAt ? (Date.now() - pausedAt) : 0;
    return Math.floor((Date.now() - _workoutStartTs - _workoutPausedMs - extraPaused) / 1000);
  }

  function startTimer(fromSeconds) {
    _workoutPaused   = false;
    _workoutPausedAt = 0;
    /* back-calculate startTs so elapsed equals fromSeconds right now */
    _workoutStartTs  = Date.now() - (fromSeconds || 0) * 1000;
    _workoutPausedMs = 0;
    document.getElementById('pause-overlay')?.classList.remove('open');
    const btn = document.getElementById('btn-pause');
    if (btn) btn.textContent = '⏸';
    clearInterval(timerInterval);
    timerInterval = setInterval(() => {
      _tickTimer();
      if (timerSeconds % 5 === 0) persistActiveWorkout();
    }, 1000);
    _tickTimer();
  }

  function _tickTimer() {
    timerSeconds = _calcElapsedSeconds();
    const m   = String(Math.floor(timerSeconds / 60)).padStart(2, '0');
    const s   = String(timerSeconds % 60).padStart(2, '0');
    const txt = m + ':' + s;
    const timerEl = document.getElementById('timer');
    if (timerEl) timerEl.textContent = txt;
    const bannerTimer = document.getElementById('resume-banner-timer');
    if (bannerTimer) bannerTimer.textContent = txt;
    /* centre button shows the running workout time inside the circle; label below says "Resume" */
    const fabTime = document.querySelector('#home-fab .fab-time');
    if (fabTime) fabTime.textContent = txt;
  }

  function togglePauseWorkout() {
    _workoutPaused ? _resumeWorkoutTimer() : _pauseWorkoutTimer();
  }

  function _pauseWorkoutTimer() {
    _workoutPaused   = true;
    _workoutPausedAt = Date.now();
    clearInterval(timerInterval);
    timerInterval = null;
    document.getElementById('pause-overlay').classList.add('open');
    const btn = document.getElementById('btn-pause');
    if (btn) btn.textContent = '▶';
  }

  function _resumeWorkoutTimer() {
    if (_workoutPausedAt) {
      _workoutPausedMs += Date.now() - _workoutPausedAt;
      _workoutPausedAt = 0;
    }
    _workoutPaused = false;
    document.getElementById('pause-overlay').classList.remove('open');
    const btn = document.getElementById('btn-pause');
    if (btn) btn.textContent = '⏸';
    clearInterval(timerInterval);
    timerInterval = setInterval(() => {
      _tickTimer();
      if (timerSeconds % 5 === 0) persistActiveWorkout();
    }, 1000);
    _tickTimer();
  }

  function startWorkout() {
    /* a workout is already running: the button resumes it instead of starting a second one */
    if (_workoutActive) { resumeWorkout(); return; }
    _renderStartChoice();
    document.getElementById('start-choice').classList.add('open');
  }

  function _getWarmupPref()      { return localStorage.getItem('startWithWarmup') !== 'false'; }

  function _setWarmupPref(val)   { localStorage.setItem('startWithWarmup', val ? 'true' : 'false'); }

  // === JOURNEY WARM-UP ===
  /* Set when a journey session is picked in the + start sheet with the warm-up switched on;
     read once by _beginJourneyWorkout, which then runs the warm-up before starting the session. */
  let _journeyWarmupNext = false;

  function _startWorkoutMaybeWarmup(planId /* null = blank */) {
    const warmup = document.getElementById('sc-warmup-toggle')?.checked ?? _scWarmupOn();
    if (warmup) {
      startWithWarmup(planId);   /* startWithWarmup calls closeStartChoice internally */
    } else {
      closeStartChoice();
      if (planId !== null) startWorkoutFromPlan(planId);
      else startBlankWorkout();
    }
  }

  function _warmupRowSummary() {
    const genOn = _getWarmupGeneralEnabled() && WARMUP_GENERAL_LIVE.length > 0;
    const strOn = _getWarmupStrengthEnabled();
    if (!genOn && !strOn) return null;
    if (genOn && strOn) {
      const totalSecs = WARMUP_GENERAL_LIVE.reduce((s, x) => s + (parseInt(x.secs) || 0), 0);
      const mins = Math.round(totalSecs / 60);
      return `${mins} min general · strength sequence`;
    }
    if (genOn) {
      const totalSecs = WARMUP_GENERAL_LIVE.reduce((s, x) => s + (parseInt(x.secs) || 0), 0);
      const mins = Math.round(totalSecs / 60);
      return `${mins} min general`;
    }
    return 'strength sequence only';
  }

  // === START SHEET: CLEAN LAYOUT (Joel, 26 Dec 2026) ===
  /* Main view: today's scheduled training as one highlighted card (week planner, item 70),
     then three short choices — Journey session ›, Training plan ›, Free training — and a
     one-line warm-up switch. Journey and plan lists open as a second step in the same sheet. */
  let _scView = 'main';
  function _scWarmupOn() { return _warmupRowSummary() !== null && _getWarmupPref(); }
  function _scOpenJourney(id) {
    _journeyWarmupNext = _scWarmupOn();   /* remember the warm-up choice for the journey start */
    closeStartChoice();
    openJourneySheet(Number(id), 'library');
  }

  function _renderStartChoice(view) {
    _scView = view || 'main';
    const el = document.getElementById('start-choice-content');
    const jRows = _journeys.map(j => ({ j, next: _journeyNextSession(j) })).filter(r => r.next);
    const chev = '<svg class="sc-chev" width="8" height="13" viewBox="0 0 8 13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1.5,1.5 6.5,6.5 1.5,11.5"/></svg>';
    const row = (attrs, icon, title, sub, withChev) =>
      `<button type="button" class="sc-row" ${attrs}><span class="sc-ic">${icon}</span><span class="sc-txt"><span class="sc-t">${title}</span>${sub ? `<span class="sc-s">${sub}</span>` : ''}</span>${withChev ? chev : ''}</button>`;

    if (_scView === 'journeys' || _scView === 'plans') {
      const isJ = _scView === 'journeys';
      const items = isJ
        ? jRows.map(r => row(`data-sc-j="${r.j.id}" style="--jc:${getJourneyColor(r.j.id)}"`, '<span class="sc-jdot"></span>', _esc(r.j.name),
            'Week ' + r.next.week + ' · ' + _esc(r.next.s.planName || r.next.s.day || ('Session ' + (r.next.si + 1))), true))
        : plans.map(p => row(`data-sc-p="${p.id}"`, '📋', _esc(p.name),
            _esc(p.exercises.slice(0, 3).map(e => _normPlanEx(e).name).join(', ') + (p.exercises.length > 3 ? '…' : '')), true));
      el.innerHTML = `
        <div class="sc-head"><button type="button" class="sc-back" id="sc-back">‹ Back</button><div class="sc-title">${isJ ? 'Journey session' : 'Training plan'}</div><span class="sc-head-pad"></span></div>
        <div class="sc-list">${items.join('') || `<div class="sc-empty">${isJ ? 'No journey with an open session.' : 'Create plans in the Library tab.'}</div>`}</div>`;
      el.querySelector('#sc-back').addEventListener('click', () => _renderStartChoice('main'));
      el.querySelectorAll('[data-sc-j]').forEach(b => b.addEventListener('click', () => _scOpenJourney(b.dataset.scJ)));
      el.querySelectorAll('[data-sc-p]').forEach(b => b.addEventListener('click', () => _startWorkoutMaybeWarmup(Number(b.dataset.scP))));
      return;
    }

    /* main view */
    const wpT = typeof wpTodaysTraining === 'function' ? wpTodaysTraining() : null;
    const todayHTML = wpT ? `
      <button type="button" class="sc-today" id="sc-today" style="--jc:${getJourneyColor(wpT.journey.id)}">
        <span class="sc-today-lbl">TODAY'S TRAINING</span>
        <span class="sc-today-name">${wpT.entries.length > 1 ? wpT.entries.length + ' journey sessions' : _esc(wpT.item.s.planName || wpT.item.s.day || ('Session ' + (wpT.item.si + 1)))}</span>
        <span class="sc-today-sub">${wpT.entries.length > 1 ? _esc(wpT.entries.map(e => e.journey.name).join(' + ')) : _esc(wpT.journey.name) + ' · Week ' + wpT.item.week}</span>
        <span class="sc-today-go">Start</span>
      </button>` : '';
    const warmupSummary = _warmupRowSummary();
    el.innerHTML = `
      <div class="sc-title sc-title-main">Start Workout</div>
      ${todayHTML}
      <div class="sc-list">
        ${jRows.length ? row('id="sc-journeys"', '🧭', 'Journey session', jRows.length + ' journey' + (jRows.length > 1 ? 's' : ''), true) : ''}
        ${plans.length ? row('id="sc-plans"', '📋', 'Training plan', plans.length + ' plan' + (plans.length > 1 ? 's' : ''), true) : ''}
        ${row('id="sc-free"', '🏃', 'Free training', 'Choose exercises as you go', false)}
      </div>
      ${warmupSummary === null ? '' : `
      <label class="sc-warmup">
        <span class="sc-warmup-txt">🔥 Warm-up first <span class="sc-warmup-sub"></span></span>
        <span class="settings-toggle"><input type="checkbox" id="sc-warmup-toggle" ${_getWarmupPref() ? 'checked' : ''}><span class="settings-toggle-track"></span></span>
      </label>`}
      <button type="button" class="sc-cancel" id="sc-cancel">Cancel</button>`;
    const wsub = el.querySelector('.sc-warmup-sub'); if (wsub) wsub.textContent = '· ' + warmupSummary;
    const wt = el.querySelector('#sc-warmup-toggle'); if (wt) wt.addEventListener('change', () => _setWarmupPref(wt.checked));
    const t = el.querySelector('#sc-today'); if (t) t.addEventListener('click', () => { const w = _scWarmupOn(); closeStartChoice(); wpStartToday('library', w); });
    el.querySelector('#sc-journeys')?.addEventListener('click', () => _renderStartChoice('journeys'));
    el.querySelector('#sc-plans')?.addEventListener('click', () => _renderStartChoice('plans'));
    el.querySelector('#sc-free').addEventListener('click', () => _startWorkoutMaybeWarmup(null));
    el.querySelector('#sc-cancel').addEventListener('click', closeStartChoice);
  }

  function closeStartChoice() {
    document.getElementById('start-choice').classList.remove('open');
  }

  async function startBlankWorkout() {
    closeStartChoice();
    _activeJourneyRef = null;
    _workoutJourneyAdds = [];
    exerciseCount  = 0;
    activePlanData = null;
    _workoutActive = true;
    _sessionRestEnabled = null;
    _killerRoutine = [];
    _killerResults = [];
    _killerStep    = 0;
    _wscHideAll();
    document.getElementById('exercise-list').innerHTML = '';
    document.getElementById('timer').textContent = '00:00';
    document.getElementById('plan-banner').style.display = 'none';
    startTimer();
    persistActiveWorkout();
    showWorkoutScreen();
    await addExercise();
  }

  // === WEEK PLANNER (item 70): ONE TRAINING WITH SEVERAL JOURNEY SESSIONS ===
  /* Starts an empty workout and adds each planned journey session like the + button does,
     so every session is checked and counted on its own at Finish. */
  function _startCombinedJourneyWorkout(entries) {
    closeStartChoice();
    _activeJourneyRef = null;
    _workoutJourneyAdds = [];
    exerciseCount  = 0;
    activePlanData = null;
    _workoutActive = true;
    _sessionRestEnabled = null;
    _killerRoutine = [];
    _killerResults = [];
    _killerStep    = 0;
    _wscHideAll();
    document.getElementById('exercise-list').innerHTML = '';
    document.getElementById('timer').textContent = '00:00';
    document.getElementById('plan-banner').style.display = 'none';
    startTimer();
    showWorkoutScreen();
    (entries || []).forEach(e => _addJourneySessionToWorkout(e.journey.id, e.item.wi, e.item.si));
    _exCurrentIdx = 0;
    _exNavUpdate();
    persistActiveWorkout();
  }

  function startFromPlanChoice(planId) {
    closeStartChoice();
    startWorkoutFromPlan(planId);
  }

  function repeatLastWorkout() {
    if (!workouts.length) return;
    const last = workouts[0];
    const names = (last.exercises || []).map(e => e.name).filter(Boolean);
    if (!names.length) return;

    exerciseCount  = 0;
    activePlanData = null;
    _workoutActive = true;
    _killerRoutine = [];
    _killerResults = [];
    _killerStep    = 0;
    _wscHideAll();
    document.getElementById('exercise-list').innerHTML = '';
    document.getElementById('timer').textContent = '00:00';
    document.getElementById('plan-banner').style.display = 'none';
    startTimer();

    names.forEach(name => createExCard(name));

    persistActiveWorkout();
    showWorkoutScreen();
  }

  function updateRepeatBtn() {
    const btn = document.getElementById('btn-repeat');
    if (btn) btn.style.display = workouts.length ? 'flex' : 'none';
  }

  async function addExercise() {
    const name = await openExPicker();
    if (!name) return;
    createExCard(name);
  }

  // === EXERCISE CARDS ===
  function createExCard(name, isKiller = false, numSets = 1, opts = {}) {
    exerciseCount++;
    const id  = 'ex-' + Date.now() + '-' + (++_exCardSeq);
    const tb  = !!getExMeta(name).tb;  /* time-based hold exercise? */
    const div = document.createElement('div');
    div.className = 'exercise-card';
    div.id = id;
    /* Card height = content only: drop the CSS max-height cap and any height
       forcing so there's no stretched/empty space below the card. */
    div.style.maxHeight = 'none';
    div.style.height = 'auto';
    if (tb)           div.dataset.tb      = '1';
    if (isKiller)     div.dataset.killer  = '1';
    if (activePlanData && numSets >= 1) div.dataset.planSets = String(numSets);
    if (opts.journeyTag) div.dataset.journeyTag = opts.journeyTag;
    if (opts.journeyKey) {
      div.dataset.journeyKey   = opts.journeyKey;
      div.dataset.plannedSets  = String(opts.plannedSets || numSets || 1);
      div.dataset.plannedReps  = String(opts.plannedReps || 0);
      div.dataset.plannedName  = opts.plannedName || name;   /* name in the journey plan; kept when the exercise is swapped */
    }
    div.innerHTML = `
      ${isKiller ? '<div class="ex-killer-tag">💀 Killer Set</div>' : ''}
      <div class="exercise-head">
        <input type="text" placeholder="Exercise name" value="${name.replace(/"/g, '&quot;')}"${opts.journeyKey ? ' readonly' : ''}
          oninput="updateExIntensity('${id}'); updateGhostHint('${id}')" />
        ${_exInfoBtnHTML(id)}
        <button class="btn-delete-ex" onclick="removeExercise('${id}')" title="Remove exercise">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
            <path d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1zm3.03 9.47a.75.75 0 0 1-1.06 1.06L8 9.06l-1.97 1.97a.75.75 0 0 1-1.06-1.06L6.94 8 4.97 6.03a.75.75 0 0 1 1.06-1.06L8 6.94l1.97-1.97a.75.75 0 0 1 1.06 1.06L9.06 8l1.97 1.97z"/>
          </svg>
        </button>
      </div>
      ${_exInfoBodyHTML(id)}
      ${opts.journeyTag ? `<div class="ex-journey-tag"><span class="ex-journey-name">📍 ${_esc(opts.journeyTag)}</span>${opts.journeyKey ? '<button type="button" class="ex-swap-btn">Swap</button>' : ''}<span class="ex-swap-note"></span></div>` : ''}
      <div class="ex-rest-rec"></div>
      <div class="sets-table">
        <div class="sets-col-header">
          <span>Set</span><span>kg</span><span>${tb ? 'Secs' : 'Reps'}</span><span>⚡</span><span></span><span></span>
        </div>
        <div class="sets-body"></div>
        <div class="ghost-hint" id="ghost-${id}"></div>
        <div class="ex-intensity-total"></div>
        <button class="btn-add-set" onclick="addSet('${id}')">
          <span class="btn-add-set-icon">+</span> Add Set
        </button>
      </div>`;
    const _prevCardCount = _exGetCards().length;
    document.getElementById('exercise-list').appendChild(div);
    _initExInfo(div, id);
    div.querySelector('.ex-swap-btn')?.addEventListener('click', () => openJourneySwap(id));
    const setsToAdd = Math.max(1, numSets);
    for (let i = 0; i < setsToAdd; i++) addSet(id);
    _syncAddSetBtn(id);
    _updateRestRec(id);
    persistActiveWorkout();
    /* Journey cards never move the viewed exercise (first card of a fresh workout shows index 0) */
    if (opts.journeyKey) _exCurrentIdx = _prevCardCount === 0 ? 0 : _exCurrentIdx;
    else _exCurrentIdx = _exGetCards().length - 1;
    _exNavUpdate();
  }

  /* Shared ⓘ how-to markup/init — used by both createExCard and restoreActiveWorkout */
  function _exInfoBtnHTML(id) {
    return `<button class="ex-info-btn" type="button" onclick="_toggleExInfo('${id}')" title="How to" style="display:none;background:none;border:none;color:#8E8E93;font-size:16px;line-height:1;padding:0 6px;cursor:pointer;-webkit-tap-highlight-color:transparent">ⓘ</button>`;
  }
  function _exInfoBodyHTML(id) {
    return `<div class="ex-info-body" onclick="_toggleExInfo('${id}')"><div class="ex-info-inner"></div></div>`;
  }
  function _initExInfo(div, id) {
    _syncExInfo(id);
    div.querySelector('.exercise-head input').addEventListener('input', () => _syncExInfo(id));
  }

  /* Library how-to info (ⓘ) — icon only when the exercise has stored detail; always starts collapsed */
  function _syncExInfo(id) {
    const card = document.getElementById(id);
    if (!card) return;
    const name = card.querySelector('.exercise-head input').value.trim();
    const d = EXERCISE_DETAIL[name] || EXERCISE_DETAIL[Object.keys(EXERCISE_DETAIL).find(k => k.toLowerCase() === name.toLowerCase())] || null;
    const btn = card.querySelector('.ex-info-btn'), body = card.querySelector('.ex-info-body');
    body.classList.remove('open');
    const inner = body.firstElementChild;
    if (!d || !((d.how && d.how.length) || (d.cues && d.cues.length))) { btn.style.display = 'none'; inner.innerHTML = ''; return; }
    const _hdr = (t, pad) => `<div style="font-size:.6875rem;font-weight:700;text-transform:uppercase;letter-spacing:.65px;color:var(--tertiary);padding:${pad} 0 .375rem">${t}</div>`;
    const howHTML = (d.how || []).map((step, i) => `
      <div class="detail-step"><div class="detail-step-num">${i + 1}</div><div>${step}</div></div>`).join('');
    const cuesHTML = (d.cues || []).map(cue => `
      <div class="detail-cue"><div class="detail-cue-dot">✓</div><div>${cue}</div></div>`).join('');
    inner.innerHTML = (howHTML ? _hdr('How to Perform', '0') + `<div class="detail-card">${howHTML}<div style="height:.5rem"></div></div>` : '') +
      (cuesHTML ? _hdr('Key Form Cues', '.25rem') + `<div class="detail-card">${cuesHTML}<div style="height:.5rem"></div></div>` : '');
    btn.style.display = '';
  }

  function _toggleExInfo(id) {
    const body = document.querySelector('#' + id + ' .ex-info-body');
    if (body) body.classList.toggle('open');
  }

  function removeExercise(id) {
    const card = document.getElementById(id);
    const name = card?.querySelector('.exercise-head input')?.value || 'this exercise';
    _wConfirm({
      title: 'Remove Exercise?',
      msg: `"${name}" and all its sets will be removed.`,
      okLabel: 'Remove', okColor: 'red',
      onOk: () => {
        _animateRemove(document.getElementById(id), () => {
          document.getElementById(id)?.remove();
          persistActiveWorkout();
          _exCurrentIdx = Math.max(0, _exCurrentIdx - 1);
          _exNavUpdate();
        });
      }
    });
  }

  function _exGetCards() {
    return Array.from(document.querySelectorAll('#exercise-list > .exercise-card'));
  }

  function _exNavUpdate() {
    const cards = _exGetCards();
    const total = cards.length;
    if (!total) return;
    _exCurrentIdx = Math.max(0, Math.min(_exCurrentIdx, total - 1));
    const viewport = document.getElementById('ex-viewport');
    const cardW = viewport ? viewport.offsetWidth : 0;
    document.getElementById('exercise-list').style.transform =
      `translateX(${-_exCurrentIdx * cardW}px)`;

    /* progress label: "2 / 5" */
    const lbl = document.getElementById('ex-progress-label');
    if (lbl) lbl.textContent = `${_exCurrentIdx + 1} / ${total}`;

    /* progress name: current exercise name */
    const nameEl = document.getElementById('ex-progress-name');
    if (nameEl) {
      const nameInput = cards[_exCurrentIdx]?.querySelector('.exercise-head input');
      nameEl.textContent = nameInput?.value || '';
    }

    /* progress fill */
    const fill = document.getElementById('ex-progress-fill');
    if (fill) fill.style.width = `${((_exCurrentIdx + 1) / total) * 100}%`;

    const prevBtn = document.getElementById('btn-ex-prev');
    if (prevBtn) { prevBtn.style.opacity = _exCurrentIdx === 0 ? '0' : ''; prevBtn.style.pointerEvents = _exCurrentIdx === 0 ? 'none' : ''; }

    const rightBtn = document.getElementById('btn-ex-right');
    const hasNextCard = _exCurrentIdx < total - 1;
    if (rightBtn) { rightBtn.style.opacity = hasNextCard ? '' : '0'; rightBtn.style.pointerEvents = hasNextCard ? '' : 'none'; }
  }

  function _exArrowPulse(btnId) {
    const btn = document.getElementById(btnId);
    if (!btn) return;
    btn.classList.remove('ex-arrow-pulse');
    void btn.offsetWidth; /* reflow to restart animation */
    btn.classList.add('ex-arrow-pulse');
    btn.addEventListener('animationend', () => btn.classList.remove('ex-arrow-pulse'), { once: true });
  }

  function _exNavNext(fromSwipe) {
    const cards = _exGetCards();
    if (_exCurrentIdx >= cards.length - 1) return;
    if (!fromSwipe) _exArrowPulse('btn-ex-right');
    _exCurrentIdx++;
    _exNavUpdate();
    _exScrollReset();
  }

  function _exNavPrev(fromSwipe) {
    if (_exCurrentIdx <= 0) return;
    if (!fromSwipe) _exArrowPulse('btn-ex-prev');
    _exCurrentIdx--;
    _exNavUpdate();
    _exScrollReset();
  }

  function _exScrollReset() {
    const s = document.getElementById('workout-scroll');
    if (s) s.scrollTop = 0;
  }

  function _exNavGoTo(idx) { _exCurrentIdx = idx; _exNavUpdate(); _exScrollReset(); }

  // === SET LOGGING ===
  function _getLastSessionSets(exName) {
    const norm = exName.trim().toLowerCase();
    for (const w of workouts) {
      const ex = (w.exercises || []).find(e => (e.name || '').trim().toLowerCase() === norm);
      if (ex && ex.sets && ex.sets.length) return ex.sets;
    }
    return null;
  }

  // === SET PRE-FILL ===
  /* Mark an input as a suggestion (not a confirmed value): grey, italic,
     slightly smaller, dashed border. */
  function _markPrefill(inp, val) {
    inp.value = val;
    inp.dataset.prefilled = '1';
    inp.classList.add('set-input-prefill');
    inp.style.color = '#8E8E93';
    inp.style.fontStyle = 'italic';
    inp.style.fontSize = '15px';
    inp.style.border = '1px dashed #8E8E93';
    inp.style.textAlign = 'center';
  }
  /* Reset suggestion styling back to a normal confirmed-looking input. */
  function _clearPrefillStyle(inp) {
    inp.style.color = '';
    inp.style.fontStyle = '';
    inp.style.fontSize = '';
    inp.style.border = '';
    inp.style.textAlign = '';
  }
  /* Enable the ✓ (log-set) button whenever the reps field has a value > 0,
     including a pre-filled suggestion; disabled only when empty/0. */
  function _updateLogBtnState(row) {
    if (!row) return;
    const inputs = row.querySelectorAll('.set-input');
    const btn = row.querySelector('.btn-log-set');
    if (!btn || inputs.length < 2) return;
    const reps = parseFloat(inputs[1].value);
    const ok = isFinite(reps) && reps > 0;
    btn.disabled = !ok;
    btn.style.opacity = ok ? '' : '0.35';
    btn.style.pointerEvents = ok ? '' : 'none';
    btn.style.cursor = ok ? '' : 'default';
  }

  // === SET PRE-FILL RULE (Joel, 23 Dec 2026) ===
  /* • Journey exercise: only the journey's own targets — reps (or seconds) = the planned target for every
       set. Journeys store no planned weight, so kg stays empty (Joel, 23 Dec 2026: no values from the
       last training in a journey session).
     • Any other exercise: kg and reps = the same set number of the last training of that exercise; sets
       beyond last time's count repeat last time's final set. Values are suggestions (grey, editable). */
  function _prefillSetRow(row, setIndex, exName) {
    const inputs = row.querySelectorAll('.set-input');
    if (!inputs.length) return;
    const last = _getLastSessionSets(exName);
    const s = (last && last.length) ? last[Math.min(setIndex, last.length - 1)] : null;
    const lastKg   = s ? parseFloat(s.kg)   || 0 : 0;
    const lastReps = s ? parseFloat(s.reps) || 0 : 0;
    const jcard = row.closest('.exercise-card');
    if (jcard && jcard.dataset.journeyKey && jcard.dataset.plannedReps) {
      const planned = parseFloat(jcard.dataset.plannedReps) || 0;
      if (planned > 0) _markPrefill(inputs[1], planned);
      return;
    }
    if (lastKg > 0)   _markPrefill(inputs[0], lastKg);
    if (lastReps > 0) _markPrefill(inputs[1], lastReps);
  }

  function _applySetStates(exId) {
    const rows = Array.from(document.querySelectorAll('#' + exId + ' .sets-body .set-row'));
    const exName = document.querySelector('#' + exId + ' .exercise-head input')?.value || '';
    let activeAssigned = false;
    rows.forEach((row, idx) => {
      if (row.classList.contains('set-done')) return;
      if (!activeAssigned) {
        activeAssigned = true;
        /* a row that was waiting, or one just added with "Add Set" (no state yet), gets the suggestion */
        const wasFuture = row.classList.contains('set-future') || !row.classList.contains('set-active');
        row.classList.remove('set-future', 'set-upcoming');
        row.classList.add('set-active');
        row.querySelectorAll('.set-input').forEach(i => { i.disabled = false; });
        row.querySelector('.btn-log-set').style.pointerEvents = '';
        /* prefill when transitioning from future → active */
        if (wasFuture) {
          const inputs = row.querySelectorAll('.set-input');
          const isEmpty = Array.from(inputs).every(i => !i.value.trim());
          if (isEmpty) _prefillSetRow(row, idx, exName);
        }
        _updateLogBtnState(row);   /* ✓ enabled only when reps > 0 */
      } else {
        row.classList.remove('set-active', 'set-upcoming');
        row.classList.add('set-future');
        row.querySelectorAll('.set-input').forEach(i => {
          i.disabled = true;
          i.value = '';
          i.classList.remove('set-input-prefill');
          delete i.dataset.prefilled;
          _clearPrefillStyle(i);
        });
        const badge = row.querySelector('.set-intensity-badge');
        if (badge) badge.textContent = '';
        _updateLogBtnState(row);
      }
    });
  }

  function _syncAddSetBtn(exId) {
    const card = document.getElementById(exId);
    if (!card) return;
    const btn = card.querySelector('.btn-add-set');
    if (!btn) return;
    if (!card.dataset.planSets) { btn.style.display = ''; return; } /* no plan — always show */
    /* plan exercise: show only when every existing row is confirmed */
    const totalRows = card.querySelectorAll('.sets-body .set-row').length;
    const doneCount = card.querySelectorAll('.sets-body .set-row.set-done').length;
    btn.style.display = (totalRows > 0 && doneCount >= totalRows) ? '' : 'none';
  }

  function addSet(exId) {
    const body   = document.querySelector('#' + exId + ' .sets-body');
    const setNum = body.children.length + 1;
    const sid    = 'set-' + Date.now() + '-' + setNum;
    const row    = document.createElement('div');
    row.className = 'set-row';
    row.id = sid;
    row.innerHTML = `
      <div class="set-badge">${setNum}</div>
      <input class="set-input" type="number" placeholder="—" min="0" step="0.5" inputmode="decimal" />
      <input class="set-input" type="number" placeholder="—" min="0" step="1"   inputmode="decimal" />
      <span class="set-intensity-badge"></span>
      <button class="btn-log-set" onclick="logSet('${exId}','${sid}',this)" title="Log set">✓</button>
      <button class="btn-delete-set" onclick="removeSet('${sid}','${exId}')" title="Remove set">
        <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor">
          <path d="M7 .5a6.5 6.5 0 1 0 0 13A6.5 6.5 0 0 0 7 .5zm2.78 8.72a.75.75 0 0 1-1.06 1.06L7 8.56l-1.72 1.72a.75.75 0 0 1-1.06-1.06L5.94 7.5 4.22 5.78a.75.75 0 0 1 1.06-1.06L7 6.44l1.72-1.72a.75.75 0 0 1 1.06 1.06L8.06 7.5l1.72 1.72z"/>
        </svg>
      </button>`;
    body.appendChild(row);

    // only prefill set 1 at load time; future sets are prefilled when they activate
    if (setNum === 1) {
      const exName = document.querySelector('#' + exId + ' .exercise-head input')?.value || '';
      _prefillSetRow(row, 0, exName);
    }

    // wire up real-time intensity + persistence on each input
    row.querySelectorAll('.set-input').forEach(inp => {
      inp.addEventListener('focus', () => {
        if (inp.dataset.prefilled) inp.select();
      });
      inp.addEventListener('input', () => {
        inp.classList.remove('set-input-prefill');
        delete inp.dataset.prefilled;
        _clearPrefillStyle(inp);              /* user value — white, normal, solid border */
        _updateLogBtnState(row);
        updateExIntensity(exId); updateGhostHint(exId); persistActiveWorkout(); _applySetStates(exId);
      });
    });
    renumberSets(exId);
    updateExIntensity(exId);
    updateGhostHint(exId);
    persistActiveWorkout();
    _applySetStates(exId);
    _updateLogBtnState(row);
    _syncAddSetBtn(exId);
  }

  function removeSet(sid, exId) {
    document.getElementById(sid)?.remove();
    renumberSets(exId);
    updateExIntensity(exId);
    updateGhostHint(exId);
    persistActiveWorkout();
    _applySetStates(exId);
    _syncAddSetBtn(exId);
  }

  // === SWIPE LEFT TO DELETE A SET (replaces the ✕ button) ===
  /* Drag a set row to the left (finger or mouse). Past the threshold the app
     asks for confirmation, then removes the set via removeSet(). */
  (function _initSetSwipe() {
    const THRESH = 70, MAX = 110;
    let row = null, x0 = 0, y0 = 0, dx = 0, dragging = false, pid = null;
    function reset(r) {
      if (!r) return;
      r.style.transition = 'transform 200ms ease';
      r.style.transform = '';
      r.classList.remove('set-swiping', 'set-swipe-armed');
      setTimeout(() => { r.style.transition = ''; }, 220);
    }
    document.addEventListener('pointerdown', e => {
      const r = e.target.closest && e.target.closest('.sets-body .set-row');
      if (!r || e.button > 0) return;
      if (e.target.closest('.btn-log-set')) return;
      row = r; x0 = e.clientX; y0 = e.clientY; dx = 0; dragging = false; pid = e.pointerId;
    });
    document.addEventListener('pointermove', e => {
      if (!row || e.pointerId !== pid) return;
      const mx = e.clientX - x0, my = e.clientY - y0;
      if (!dragging) {
        if (Math.abs(my) > 10 && Math.abs(my) > Math.abs(mx)) { row = null; return; }   /* vertical scroll */
        if (mx < -10 && Math.abs(mx) > Math.abs(my)) {
          dragging = true;
          row.classList.add('set-swiping');
          if (document.activeElement && row.contains(document.activeElement)) document.activeElement.blur();
          try { window.getSelection().removeAllRanges(); } catch (_) {}   /* mouse drag: no text left selected */
        } else return;
      }
      e.preventDefault();
      dx = Math.max(-MAX, Math.min(0, mx));
      row.style.transform = `translateX(${dx}px)`;
      row.classList.toggle('set-swipe-armed', dx <= -THRESH);
    }, { passive: false });
    function end(e) {
      if (!row || (e && e.pointerId !== pid)) return;
      const r = row, wasDrag = dragging, armed = dx <= -THRESH;
      row = null; dragging = false;
      if (!wasDrag) return;
      /* swallow the click that follows a mouse drag */
      const stop = ev => { ev.stopPropagation(); ev.preventDefault(); };
      document.addEventListener('click', stop, { capture: true, once: true });
      setTimeout(() => document.removeEventListener('click', stop, { capture: true }), 50);
      if (!armed) { reset(r); return; }
      const card = r.closest('.exercise-card');
      const num  = r.querySelector('.set-badge')?.textContent || '';
      setTimeout(() => {
        if (card && confirm(`Delete set ${num}?`)) removeSet(r.id, card.id);
        else reset(r);
      }, 10);
    }
    document.addEventListener('pointerup', end);
    document.addEventListener('pointercancel', () => { if (row) { reset(row); row = null; dragging = false; } });
  })();

  // === SWIPE TIP (shown once) ===
  /* After the first set is confirmed, show a small hint under that exercise's
     sets once ("setSwipeTipDone"). Tap or 8 s to hide. */
  document.addEventListener('click', e => {
    const btn = e.target.closest && e.target.closest('.sets-body .btn-log-set');
    if (!btn || localStorage.getItem('setSwipeTipDone')) return;
    setTimeout(() => {
      const row = btn.closest('.set-row');
      if (!row || !row.classList.contains('set-done')) return;   /* set wasn't confirmed */
      const body = row.closest('.sets-body');
      if (!body || document.querySelector('.set-swipe-tip')) return;
      localStorage.setItem('setSwipeTipDone', '1');
      const tip = document.createElement('div');
      tip.className = 'set-swipe-tip';
      tip.textContent = '← Tip: swipe a set left to delete it';
      body.insertAdjacentElement('afterend', tip);
      const hide = () => { tip.classList.add('hide'); setTimeout(() => tip.remove(), 250); };
      tip.addEventListener('click', hide);
      setTimeout(hide, 8000);
    }, 300);
  });

  function renumberSets(exId) {
    document.querySelectorAll('#' + exId + ' .sets-body .set-row')
      .forEach((r, i) => r.querySelector('.set-badge').textContent = i + 1);
  }

  function _refreshSetStates(exId) {
    const rows = document.querySelectorAll('#' + exId + ' .sets-body .set-row');
    let anyDone = false;
    rows.forEach(row => { if (row.classList.contains('set-done')) anyDone = true; });
    rows.forEach(row => {
      if (row.classList.contains('set-done')) return;
      const inputs = row.querySelectorAll('.set-input');
      const hasData = Array.from(inputs).some(inp => inp.value.trim() !== '');
      if (hasData) {
        row.classList.add('set-active');
        row.classList.remove('set-upcoming');
      } else if (anyDone) {
        row.classList.add('set-upcoming');
        row.classList.remove('set-active');
      } else {
        row.classList.remove('set-active', 'set-upcoming');
      }
    });
  }

  // === REST TIMER / STOPWATCH ===
  function _getBreakTimerMode() { return localStorage.getItem('breakTimerMode') || 'stopwatch'; }

  function _setBreakTimerMode(m) {
    localStorage.setItem('breakTimerMode', m);
    _syncBreakModeUI();
  }

  function _getRestPerfData(name) {
    /* garbage (not an array) reads as no data, so a bad import can't break the stats */
    try { const a = JSON.parse(localStorage.getItem('restPerf:' + name) || '[]'); return Array.isArray(a) ? a : []; } catch(e) { return []; }
  }

  function _saveRestPerfPoint(name, restSecs, reps, weight) {
    const arr = _getRestPerfData(name);
    arr.push({ rest: restSecs, reps, weight: weight || 0 });
    localStorage.setItem('restPerf:' + name, JSON.stringify(arr));
  }

  function _calcOptimalRest(name) {
    const data = _getRestPerfData(name);
    if (data.length < 6) return null;
    const hasWeight = data.some(d => d.weight > 0);
    const buckets = {};
    for (const d of data) {
      const b = Math.floor(d.rest / 30) * 30;
      if (!buckets[b]) buckets[b] = [];
      buckets[b].push(hasWeight && d.weight > 0 ? d.reps * d.weight : d.reps);
    }
    const avgOf = arr => arr.reduce((a, v) => a + v, 0) / arr.length;
    const bucketAvgs = Object.entries(buckets).map(([b, vals]) => ({ b: +b, avg: avgOf(vals) }));
    const best = Math.max(...bucketAvgs.map(x => x.avg));
    const threshold = best * 0.9;
    const qualifying = bucketAvgs.filter(x => x.avg >= threshold).sort((a, b) => a.b - b.b);
    if (!qualifying.length) return null;
    return Math.round(qualifying[0].b / 15) * 15;
  }

  // === REST STATS: ONLY BREAKS BETWEEN SETS (item 62, 23 Dec 2026) ===
  /* Source = restPerf:<exercise> only. A point is saved when you confirm a set right
     after a rest that started on a set of the SAME exercise, so it covers the breaks
     from after the first set up to the break before the last set, and the rest is
     paired with the set that followed it (the set it prepared you for).
     The old extra source (restSecs on saved sets) is no longer used here: it paired a
     rest with the set BEFORE it, counted the walk to the next exercise as a rest, and
     counted stopwatch rests twice (they are in restPerf too). */
  function _calcOptimalRestRec(name) {
    const points = _restStatsPoints(name);
    if (points.length < 2) return null;

    const avgOf = arr => arr.reduce((a, v) => a + v, 0) / arr.length;
    let best = null;
    for (const bk of _REST_BUCKETS) {
      const vals = points.filter(p => p.rest >= bk.min && p.rest < bk.max).map(p => p.perf);
      if (vals.length === 0) continue;
      const efficiency = avgOf(vals) / bk.mid;
      if (best === null || efficiency > best.efficiency) best = { mid: bk.mid, efficiency };
    }
    return best ? best.mid : null;
  }

  function _fmtRestRec(secs) {
    if (secs < 60) return `~${secs}s`;
    const m = Math.floor(secs / 60), s = secs % 60;
    return s > 0 ? `~${m}m ${s}s` : `~${m}m`;
  }

  function _updateRestRec(exId) {
    const card = document.getElementById(exId);
    if (!card) return;
    const el = card.querySelector('.ex-rest-rec');
    if (!el) return;
    const name = card.querySelector('.exercise-head input')?.value?.trim() || '';
    if (!name) { el.textContent = ''; return; }
    const secs = _calcOptimalRestRec(name);
    el.textContent = secs != null ? `💤 Optimal rest: ${_fmtRestRec(secs)}` : '';
  }

  function _restStatsPoints(name) {
    const pts = [];
    for (const d of _getRestPerfData(name)) {
      const rest = parseFloat(d && d.rest), reps = parseFloat(d && d.reps) || 0, kg = parseFloat(d && d.weight) || 0;
      if (rest >= 5 && rest <= 900 && reps > 0)
        pts.push({ rest, perf: kg > 0 ? reps * kg : reps, reps, kg });
    }
    return pts;
  }

  function _restStatsOpen(name) {
    const pts = _restStatsPoints(name);
    if (pts.length < 2) return;

    const optMid = _calcOptimalRestRec(name);
    const avgOf  = arr => arr.reduce((a, v) => a + v, 0) / arr.length;

    /* ── Summary stats ── */
    const rests = pts.map(p => p.rest);
    const avg   = Math.round(avgOf(rests));
    const min   = Math.min(...rests);
    const max   = Math.max(...rests);

    /* ── Bucket data ── */
    const bucketData = [];
    for (const bk of _REST_BUCKETS) {
      const bPts = pts.filter(p => p.rest >= bk.min && p.rest < bk.max);
      if (!bPts.length) continue;
      const avgPerf = avgOf(bPts.map(p => p.perf));
      const avgReps = avgOf(bPts.map(p => p.reps));
      const eff     = avgPerf / bk.mid;
      const isOpt   = bk.mid === optMid;
      bucketData.push({ bk, count: bPts.length, avgReps: Math.round(avgReps * 10) / 10, eff, isOpt });
    }

    /* ── Build label for bucket ── */
    const bkLabel = bk => bk.max === Infinity ? `${bk.min}s+` : `${bk.min}-${bk.max}s`;

    /* ── Render ── */
    document.getElementById('rest-stats-subtitle').textContent = name;

    const maxCount = Math.max(...bucketData.map(b => b.count));

    /* summary stat column */
    const statCol = (label, val) =>
      `<div style="flex:1;text-align:center">
        <div style="font-size:.6875rem;color:#8E8E93;text-transform:uppercase;letter-spacing:.5px;margin-bottom:.375rem">${label}</div>
        <div style="font-size:1.75rem;font-weight:700;color:#fff;letter-spacing:-.5px;line-height:1">${_fmtRestRec(val).replace('~','')}</div>
      </div>`;
    const sep = `<div style="width:.5px;background:#2C2C2E;align-self:stretch"></div>`;

    /* efficiency list rows */
    const effRows = bucketData.map((b, i) =>
      `<div style="display:flex;align-items:center;padding:.875rem 0;${i > 0 ? 'border-top:.5px solid #2C2C2E;' : ''}">
        <div style="flex:1;font-size:.9375rem;color:#fff">${bkLabel(b.bk)}</div>
        <div style="font-size:.8125rem;color:#8E8E93;margin-right:1rem">${b.avgReps} reps</div>
        <div style="font-size:.9375rem;font-weight:${b.isOpt ? '700' : '400'};color:${b.isOpt ? '#A18BFF' : '#8E8E93'}">${b.eff.toFixed(3)}<span style="font-size:.6875rem;font-weight:400;color:#8E8E93"> r/s</span></div>
      </div>`).join('');

    document.getElementById('rest-stats-body').innerHTML = `
      <div style="display:flex;align-items:center;padding:.75rem 0 1.5rem;border-bottom:.5px solid #2C2C2E">
        ${statCol('Avg', avg)}${sep}${statCol('Min', min)}${sep}${statCol('Max', max)}
      </div>
      <div style="font-size:.6875rem;font-weight:600;text-transform:uppercase;letter-spacing:.6px;color:#8E8E93;margin-top:1.25rem;margin-bottom:.625rem">Distribution</div>
      <canvas id="rest-stats-canvas" style="width:100%;display:block;margin-bottom:1.5rem"></canvas>
      <div style="font-size:.6875rem;font-weight:600;text-transform:uppercase;letter-spacing:.6px;color:#8E8E93;margin-bottom:.25rem">Efficiency by Rest Duration</div>
      <div>${effRows}</div>`;

    /* ── Draw canvas histogram ── */
    requestAnimationFrame(() => {
      const canvas = document.getElementById('rest-stats-canvas');
      if (!canvas) return;
      const dpr  = window.devicePixelRatio || 1;
      const W    = canvas.parentElement.clientWidth;
      const LBL_H = 22;
      const H    = 150 + LBL_H;
      canvas.style.width  = W + 'px';
      canvas.style.height = H + 'px';
      canvas.width  = W * dpr;
      canvas.height = H * dpr;
      const ctx = canvas.getContext('2d');
      ctx.scale(dpr, dpr);

      const PAD = { top: 8, right: 0, bottom: LBL_H, left: 0 };
      const cW  = W - PAD.left - PAD.right;
      const cH  = H - PAD.top  - PAD.bottom;
      const n   = bucketData.length;
      const gap   = cW / n;
      const barW  = Math.max(4, gap * 0.60);

      /* subtle grid lines only */
      const ticks = 3;
      for (let i = 1; i <= ticks; i++) {
        const y = PAD.top + cH - (i / ticks) * cH;
        ctx.beginPath();
        ctx.strokeStyle = '#2C2C2E';
        ctx.lineWidth = 1;
        ctx.moveTo(PAD.left, y); ctx.lineTo(PAD.left + cW, y);
        ctx.stroke();
      }

      /* bars */
      bucketData.forEach((b, i) => {
        const x    = PAD.left + i * gap + (gap - barW) / 2;
        const barH = maxCount > 0 ? Math.max(4, (b.count / maxCount) * cH) : 4;
        const y    = PAD.top + cH - barH;
        ctx.fillStyle = b.isOpt ? '#8B6CFF' : '#2C2C2E';
        const r = Math.min(5, barW / 2);
        ctx.beginPath();
        ctx.roundRect(x, y, barW, barH, [r, r, 0, 0]);
        ctx.fill();

        /* x label horizontal */
        ctx.fillStyle = b.isOpt ? '#A18BFF' : '#8E8E93';
        ctx.font = `${11}px -apple-system,sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillText(bkLabel(b.bk), x + barW / 2, PAD.top + cH + LBL_H - 5);
      });
    });

    const bd = document.getElementById('rest-stats-backdrop');
    bd.style.display = 'flex';
    requestAnimationFrame(() => { bd.style.opacity = '1'; });
  }

  function _restStatsClose() {
    const bd = document.getElementById('rest-stats-backdrop');
    bd.style.display = 'none';
  }

  function _fmtSecs(s) { return `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`; }

  // === GLOBAL REST CARD ===
  /* The rest card is a floating element on the body, so it stays visible on every
     exercise and every tab while a break timer runs */
  function _restMount(rc) { document.body.appendChild(rc); }

  /* Stop whichever break timer runs and take the card off the screen.
     Used when a workout ends, so no card is left behind */
  function _restStopAll() {
    if (_sw) _swStop();          /* records elapsed time on the set row first */
    _restClear();
    _lastCompletedRest = null;   /* a break never carries into the next workout */
    document.getElementById('rest-card')?.remove();
  }

  function _restRemainingSecs() {
    if (!_rest) return 0;
    return Math.max(0, Math.round((_rest.endsAt - Date.now()) / 1000));
  }

  function _restUpdateLabel() {
    if (!_rest) return;
    const secs = _restRemainingSecs();
    const cd = document.getElementById('rest-card-countdown');
    if (cd) cd.textContent = _fmtSecs(secs);
    const barEl = document.getElementById('rest-card-bar');
    if (barEl && _rest.totalSecs) barEl.style.width = (secs / _rest.totalSecs * 100) + '%';
    /* === REST ALMOST OVER === */
    /* last 10 s: amber glow, last 3 s: red glow (countdown mode only; the stopwatch has no end) */
    const card = document.getElementById('rest-card');
    if (card) {
      card.classList.toggle('rest-soon', secs <= 10 && secs > 3);
      card.classList.toggle('rest-now', secs <= 3);
    }
  }

  function _restComplete() {
    if (!_rest) return;
    /* no beep: any sound from the app interrupts the user's music; the card's glow and the vibration signal the end */
    try { navigator.vibrate?.(300); } catch(e) {}
    _lastCompletedRest = { exId: _rest.exId, secs: _rest.totalSecs };
    clearInterval(_rest.interval);
    if (_rest.btn) _rest.btn.classList.remove('logged');
    _rest = null;
    localStorage.removeItem('activeRest');
    const card = document.getElementById('rest-card');
    if (card) {
      card.classList.remove('active');
      setTimeout(() => card.remove(), 300);
    }
  }

  function _restAdjust(delta) {
    if (!_rest) return;
    const remaining = _restRemainingSecs();
    const newSecs = Math.max(15, remaining + delta);
    _rest.endsAt = Date.now() + newSecs * 1000;
    _rest.totalSecs += (newSecs - remaining);   /* −15 s shortens the recorded rest too (item 62) */
    localStorage.setItem('activeRest', JSON.stringify({ endsAt: _rest.endsAt, totalSecs: _rest.totalSecs, exId: _rest.exId, exName: _rest.exName }));
    _restUpdateLabel();
  }

  function _restRestore() {
    if (_rest || !_workoutActive) return;
    let data;
    try { data = JSON.parse(localStorage.getItem('activeRest') || 'null'); } catch(e) {}
    if (!data) return;
    if (data.mode === 'stopwatch') { _swRestore(); return; }
    const { endsAt, totalSecs, exId, exName } = data;
    if (Date.now() >= endsAt) { localStorage.removeItem('activeRest'); return; }
    /* recreate the rest card */
    const existing = document.getElementById('rest-card');
    if (existing) existing.remove();
    const rc = document.createElement('div');
    rc.id = 'rest-card';
    rc.innerHTML = `<div class="rest-card-top">
      <span class="rest-card-lbl">Rest</span>
      <span id="rest-card-countdown">0:00</span>
      <button class="rest-card-skip" onclick="_restClear()">Skip</button>
    </div>
    <div class="rest-card-bar-wrap"><div id="rest-card-bar"></div></div>
    <div class="rest-card-adj">
      <button class="rest-adj-pill" onclick="_restAdjust(-15)">−15s</button>
      <button class="rest-adj-pill" onclick="_restAdjust(15)">+15s</button>
    </div>`;
    /* insert after the exercise card, or at the top of the scroll area */
    _restMount(rc);
    _rest = { interval: null, endsAt, totalSecs, exId: exId || '', exName: exName || '', btn: null };
    _restUpdateLabel();
    requestAnimationFrame(() => requestAnimationFrame(() => rc.classList.add('active')));
    _rest.interval = setInterval(() => {
      if (!_rest) return;
      if (Date.now() >= _rest.endsAt) { _restComplete(); return; }
      _restUpdateLabel();
    }, 250);
  }

  function _restClear() {
    if (!_rest) return;
    const elapsed = _rest.totalSecs - _restRemainingSecs();
    _lastCompletedRest = { exId: _rest.exId, secs: Math.max(0, elapsed) };
    clearInterval(_rest.interval);
    if (_rest.btn) _rest.btn.classList.remove('logged');
    _rest = null;
    localStorage.removeItem('activeRest');
    const card = document.getElementById('rest-card');
    if (card) {
      card.classList.remove('active');
      setTimeout(() => card.remove(), 300);
    }
  }

  function _swElapsedSecs() {
    if (!_sw) return 0;
    return Math.round((Date.now() - _sw.startedAt) / 1000);
  }

  function _swUpdateLabel() {
    if (!_sw) return;
    const secs = _swElapsedSecs();
    const el = document.getElementById('rest-card-countdown');
    if (el) el.textContent = _fmtSecs(secs);
    _swCheckAlert(secs);
  }

  // === REST STOPWATCH AUDIO ALERT (Joel, 23 Dec 2026) ===
  /* Setting "restStopwatchAlert" = seconds (0 / missing = off). When the rest
     stopwatch reaches it, a short double beep plays once per rest. No voice, no vibration.
     Music keeps playing: the page's audio is set to the mixable "ambient" mode (same
     trick as the warm-up voice, item 30) and one AudioContext is kept open for the
     whole app session instead of being created/closed per beep (that churn is what
     used to pause music). Note: ambient audio follows the iPhone silent switch. */
  function _getRestSwAlert() { const n = parseInt(localStorage.getItem('restStopwatchAlert') || '0', 10); return (n > 0 && n <= 3600) ? n : 0; }   /* garbage, negative or huge = off */
  function _setRestSwAlert(secs) { localStorage.setItem('restStopwatchAlert', String(parseInt(secs, 10) || 0)); }
  let _restBeepCtx = null;
  function _restBeepContext() {
    try {
      _warmupAudioMix(true);
      if (!_restBeepCtx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        _restBeepCtx = new AC();
      }
      if (_restBeepCtx.state === 'suspended') _restBeepCtx.resume();
      return _restBeepCtx;
    } catch (e) { return null; }
  }
  /* iPhone only lets a page play sound later if audio was started during a tap:
     called from the ✓ tap that starts the stopwatch. */
  function _primeRestSpeech() {
    if (!_getRestSwAlert()) return;
    const ctx = _restBeepContext();
    if (!ctx) return;
    try {   /* a silent blip unlocks the context */
      const src = ctx.createBufferSource();
      src.buffer = ctx.createBuffer(1, 1, 22050);
      src.connect(ctx.destination); src.start(0);
    } catch (e) {}
  }
  function _restBeep() {
    const ctx = _restBeepContext();
    if (!ctx) return;
    const t0 = ctx.currentTime + 0.05;
    [0, 0.22].forEach(off => {
      const osc = ctx.createOscillator(), g = ctx.createGain();
      osc.type = 'sine'; osc.frequency.value = 880;
      g.gain.setValueAtTime(0, t0 + off);
      g.gain.linearRampToValueAtTime(0.35, t0 + off + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + off + 0.16);
      osc.connect(g); g.connect(ctx.destination);
      osc.start(t0 + off); osc.stop(t0 + off + 0.18);
    });
  }
  function _swCheckAlert(secs) {
    const target = _getRestSwAlert();
    if (!_sw || !target || _sw.alerted) return;
    if (secs >= target) {
      _sw.alerted = true;
      /* stay silent for stale alerts when the app is reopened long after */
      if (secs - target <= 5) { try { _restBeep(); } catch (e) {} }
    }
  }

  // === REST STATS: KEEP A BREAK ENDED WITH "STOP" (item 62) ===
  /* Stop on the stopwatch remembers the break, so the next confirmed set of the
     same exercise still records it (stopwatch is the default mode). */
  function _swStopByUser() {
    if (_sw) _lastCompletedRest = { exId: _sw.exId, secs: _swElapsedSecs() };
    _swStop();
  }

  function _swStop() {
    if (!_sw) return;
    const secs = _swElapsedSecs();
    if (_sw.setRow) _sw.setRow.dataset.restSecs = String(secs);
    if (_sw.btn) _sw.btn.classList.remove('logged');
    clearInterval(_sw.interval);
    _sw = null;
    localStorage.removeItem('activeRest');
    const card = document.getElementById('rest-card');
    if (card) {
      card.classList.remove('active');
      setTimeout(() => card.remove(), 300);
    }
  }

  function _swStart(exId, exName, setRow, btn) {
    _primeRestSpeech();
    _swStop();
    _restClear();
    const existing = document.getElementById('rest-card');
    if (existing) existing.remove();

    const startedAt = Date.now();
    localStorage.setItem('activeRest', JSON.stringify({ mode: 'stopwatch', startedAt, exId, exName }));

    const rc = document.createElement('div');
    rc.id = 'rest-card';
    rc.innerHTML = `<div class="rest-card-top">
      <span class="rest-card-lbl">Rest</span>
      <span id="rest-card-countdown">0:00</span>
      <button class="rest-card-skip" onclick="_swStopByUser()">Stop</button>
    </div>`;

    _restMount(rc);

    _sw = { interval: null, startedAt, exId: exId || '', exName: exName || '', setRow: setRow || null, btn: btn || null };
    _swUpdateLabel();
    requestAnimationFrame(() => requestAnimationFrame(() => rc.classList.add('active')));
    _sw.interval = setInterval(() => { if (!_sw) return; _swUpdateLabel(); }, 250);
  }

  function _swRestore() {
    if (_sw || _rest || !_workoutActive) return;
    let data;
    try { data = JSON.parse(localStorage.getItem('activeRest') || 'null'); } catch(e) {}
    if (!data || data.mode !== 'stopwatch') return;
    const { startedAt, exId, exName } = data;
    const existing = document.getElementById('rest-card');
    if (existing) existing.remove();

    const rc = document.createElement('div');
    rc.id = 'rest-card';
    rc.innerHTML = `<div class="rest-card-top">
      <span class="rest-card-lbl">Rest</span>
      <span id="rest-card-countdown">0:00</span>
      <button class="rest-card-skip" onclick="_swStopByUser()">Stop</button>
    </div>`;
    _restMount(rc);

    _sw = { interval: null, startedAt, exId: exId || '', exName: exName || '', setRow: null, btn: null };
    _swUpdateLabel();
    requestAnimationFrame(() => requestAnimationFrame(() => rc.classList.add('active')));
    _sw.interval = setInterval(() => { if (!_sw) return; _swUpdateLabel(); }, 250);
  }

  function logSet(exId, sid, btn) {
    /* A set with no reps (empty or 0) can never be confirmed */
    const _guardRow = btn?.closest('.set-row');
    const _guardReps = _guardRow ? parseFloat(_guardRow.querySelectorAll('.set-input')[1]?.value) : NaN;
    if (!(isFinite(_guardReps) && _guardReps > 0)) return;
    /* Dismiss keyboard first so the tap isn't intercepted by the keyboard overlay */
    if (document.activeElement && document.activeElement !== document.body) {
      document.activeElement.blur();
    }
    /* ── Record perf data for previous countdown rest ──────── */
    const exCard = document.getElementById(exId);
    const exName = (exCard?.querySelector('.exercise-head input')?.value || '').trim();   /* same name the stats read */
    let restTaken = null;
    if (_rest && _rest.exId === exId) {
      restTaken = _rest.totalSecs - _restRemainingSecs();
    } else if (_lastCompletedRest && _lastCompletedRest.exId === exId) {
      restTaken = _lastCompletedRest.secs;
    }
    /* stop any running stopwatch for this exercise and record its time */
    if (_sw && _sw.exId === exId) { restTaken = _swElapsedSecs(); _swStop(); }
    _lastCompletedRest = null;
    if (restTaken !== null && restTaken >= 20 && restTaken <= 600) {
      const row = btn?.closest('.set-row');
      const inputs = row?.querySelectorAll('.set-input');
      if (inputs && inputs.length >= 2) {
        const weight = parseFloat(inputs[0].value) || 0;
        const reps   = parseFloat(inputs[1].value) || 0;
        if (reps > 0) _saveRestPerfPoint(exName, restTaken, reps, weight);
      }
    }

    /* ── Confirm the set ────────────────────────────────────── */
    _restClear();
    if (btn) btn.classList.add('logged');
    const _loggedRow = btn?.closest('.set-row');
    if (_loggedRow) {
      /* accept any prefilled values as confirmed */
      const _cIns = _loggedRow.querySelectorAll('.set-input');
      _cIns.forEach(i => { i.classList.remove('set-input-prefill'); delete i.dataset.prefilled; _clearPrefillStyle(i); });
      /* snapshot confirmed values so intensity reads are stable after DOM state changes */
      _loggedRow.dataset.confirmedKg   = _cIns[0]?.value || '';
      _loggedRow.dataset.confirmedReps = _cIns[1]?.value || '';
      _loggedRow.classList.add('set-done');
      _loggedRow.classList.remove('set-active', 'set-future', 'set-upcoming');
    }
    _applySetStates(exId);
    updateExIntensity(exId);
    _syncAddSetBtn(exId);

    /* auto-add next set only for non-plan exercises (plan exercises use "Add Set" button) */
    if (_loggedRow && !document.getElementById(exId)?.dataset.planSets) {
      const allRows = Array.from(document.querySelectorAll('#' + exId + ' .sets-body .set-row'));
      const isLastRow = allRows[allRows.length - 1] === _loggedRow;
      if (isLastRow) addSet(exId);
    }

    if (!_getRestTimerEnabled()) return;

    /* ── Start break timer (stopwatch or countdown) ─────────── */
    const mode = _getBreakTimerMode();
    const setRow = btn?.closest('.set-row');
    if (mode === 'stopwatch') {
      _swStart(exId, exName, setRow, btn);
      return;
    }

    /* countdown mode */
    const optimal = _calcOptimalRest(exName);
    const dur = optimal !== null ? optimal : REST_DEFAULT_SECS;
    const hasSuggestion = optimal !== null;

    const existing = document.getElementById('rest-card');
    if (existing) existing.remove();

    const rc = document.createElement('div');
    rc.id = 'rest-card';
    rc.innerHTML = `<div class="rest-card-top">
      <span class="rest-card-lbl">Rest</span>
      <span id="rest-card-countdown">0:00</span>
      <button class="rest-card-skip" onclick="_restClear()">Skip</button>
    </div>
    <div class="rest-card-bar-wrap"><div id="rest-card-bar"></div></div>
    <div class="rest-card-adj">
      <button class="rest-adj-pill" onclick="_restAdjust(-15)">−15s</button>
      <button class="rest-adj-pill" onclick="_restAdjust(15)">+15s</button>
    </div>
    ${hasSuggestion ? `<div class="rest-card-hint">Suggested: ${_fmtSecs(optimal)} — based on your performance</div>` : ''}`;

    _restMount(rc);

    const endsAt = Date.now() + dur * 1000;
    localStorage.setItem('activeRest', JSON.stringify({ endsAt, totalSecs: dur, exId, exName }));
    _rest = { interval: null, endsAt, totalSecs: dur, exId, exName, btn: btn || null };
    _restUpdateLabel();
    requestAnimationFrame(() => requestAnimationFrame(() => rc.classList.add('active')));

    _rest.interval = setInterval(() => {
      if (!_rest) return;
      if (Date.now() >= _rest.endsAt) { _restComplete(); return; }
      _restUpdateLabel();
    }, 250);
  }

  function _openWorkoutSheet() {
    document.getElementById('workout-sheet-main').style.display = '';
    document.getElementById('workout-sheet-finish').style.display = 'none';
    document.getElementById('workout-sheet-discard').style.display = 'none';
    document.getElementById('workout-sheet-backdrop').classList.add('open');
  }

  function _closeWorkoutSheet() {
    document.getElementById('workout-sheet-backdrop').classList.remove('open');
  }

  function _wsBack() {
    document.getElementById('workout-sheet-main').style.display = '';
    document.getElementById('workout-sheet-finish').style.display = 'none';
    document.getElementById('workout-sheet-discard').style.display = 'none';
  }

  function _wsFinish() {
    _journeyFinishWarning();   /* item 65: warn about unfinished journey exercises */
    document.getElementById('workout-sheet-main').style.display = 'none';
    document.getElementById('workout-sheet-finish').style.display = '';
  }

  function _wsDiscard() {
    document.getElementById('workout-sheet-main').style.display = 'none';
    document.getElementById('workout-sheet-discard').style.display = '';
  }

  function finishWorkout() { _openWorkoutSheet(); _wsFinish(); }

  function discardWorkout() { _openWorkoutSheet(); _wsDiscard(); }

  function _doFinishWorkout() {
    document.getElementById('workout-sheet-backdrop').classList.remove('open');
    _workoutPaused   = false;
    document.getElementById('pause-overlay')?.classList.remove('open');
    clearInterval(timerInterval);
    /* stop any break timer and record elapsed stopwatch time on its set row */
    _restStopAll();
    const exercises = [];

    // Regular exercises (killer set is no longer in #exercise-list)
    document.querySelectorAll('#exercise-list .exercise-card').forEach(card => {
      const name      = card.querySelector('.exercise-head input').value.trim() || 'Unnamed';
      const timeBased = !!card.dataset.tb;
      const sets      = [];
      card.querySelectorAll('.sets-body .set-row').forEach(row => {
        const inputs   = row.querySelectorAll('input');
        const isDone   = row.classList.contains('set-done');
        const isFuture = row.classList.contains('set-future');
        let kg, reps;
        if (isDone) {
          /* always use the snapshot captured at confirmation — immune to any DOM state */
          kg   = row.dataset.confirmedKg   || '';
          reps = row.dataset.confirmedReps || '';
        } else {
          kg   = (isFuture || inputs[0].dataset.prefilled) ? '' : (inputs[0].value || '0');
          reps = (isFuture || inputs[1].dataset.prefilled) ? '' : (inputs[1].value || '0');
        }
        const restSecs = row.dataset.restSecs ? parseInt(row.dataset.restSecs, 10) : undefined;
        sets.push({ kg, reps, tb: timeBased || undefined, restSecs });
      });
      exercises.push({ name, sets });
    });

    // Killer Set: read from compact workout card if present
    const killerCard = document.getElementById('workout-killer-card');
    if (killerCard && killerCard.style.display !== 'none' && _killerRoutine.length) {
      // Sync any in-progress edits from the DOM inputs
      killerCard.querySelectorAll('.wsc-ex-input').forEach((inp, i) => {
        _killerResults[i] = inp.value;
      });
      _killerRoutine.forEach((name, i) => {
        const val = parseFloat(_killerResults[i]) || 0;
        if (val > 0) {
          const tb = !!getExMeta(name).tb;
          exercises.push({ name, sets: [{ kg: '0', reps: String(val), ...(tb && { tb: true }) }], killer: true });
        }
      });
    }

    const finalSeconds = _workoutStartTs ? _calcElapsedSeconds() : timerSeconds;
    const workout = { id: Date.now(), date: new Date().toISOString(), duration: finalSeconds, exercises,
      ...(activePlanData?.planName && { planName: activePlanData.planName }),
      ...(_completedWarmup && { warmup: _completedWarmup }) };
    _completedWarmup = null;
    workouts.unshift(workout);
    persist();

    /* check journey sessions added mid-workout (strict: all planned sets/reps confirmed) */
    _checkJourneySessionsOnFinish();

    /* a workout started from a journey session counts only if the same completion rule is met */
    if (_activeJourneyRef) { _finishActiveJourneySession(); }

    /* XP: +20 for finishing, +15 per new PR, then weekly goal / streak bonuses */
    if (typeof addXP === 'function') {
      addXP(XP_RULES.workout, 'workout');
      let _prCount = 0;
      try { _prCount = (typeof findNewPRs === 'function' ? findNewPRs() : []).length; } catch (e) {}
      for (let i = 0; i < _prCount; i++) addXP(XP_RULES.pr, 'pr');
      if (typeof checkWeeklyBonuses === 'function') checkWeeklyBonuses();
    }

    // === BADGE AWARDS ON FINISH ===
    /* once per finished workout, after all other XP (incl. journey sessions logged above) */
    _pwNewBadges = [];
    try { if (typeof awardBadges === 'function') _pwNewBadges = awardBadges(); } catch (e) {}

    /* clear workout state */
    _workoutActive   = false;
    activePlanData   = null;
    exerciseCount    = 0;
    _killerRoutine   = [];
    _killerResults   = [];
    _killerStep      = 0;
    clearActiveWorkout();
    document.getElementById('plan-banner').style.display = 'none';
    document.getElementById('plan-prestart')?.classList.remove('open');
    _wscHideAll();

    renderFreqGoal();
    _showPostWorkout(workout);
  }

  // === POST-WORKOUT SUMMARY ===
  let _pwNewBadges = [];   /* badges earned by the workout being finished; consumed by _showPostWorkout */
  function _showPostWorkout(w) {
    const mins = Math.floor(w.duration / 60), secs = w.duration % 60;
    const durStr = mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
    const exCount  = (w.exercises || []).filter(e => !e.killer).length;
    const setCount = (w.exercises || []).reduce((s, ex) =>
      s + (ex.sets || []).filter(st => (parseFloat(st.reps) || 0) > 0 || (parseFloat(st.kg) || 0) > 0).length, 0);
    const totalInt = (w.exercises || []).reduce((s, ex) =>
      s + (ex.sets || []).reduce((ss, st) =>
        ss + calcSetIntensity(ex.name, parseFloat(st.reps) || 0, parseFloat(st.kg) || 0, w.date), 0), 0);
    const intStr = totalInt > 0 ? fmtInt(totalInt) : '—';

    /* total volume: kg × reps, only for sets where kg was explicitly entered */
    const totalVol = Math.round((w.exercises || []).reduce((s, ex) =>
      s + (ex.sets || []).reduce((ss, st) => {
        const kg = parseFloat(st.kg);
        const r  = parseFloat(st.reps) || 0;
        if (!(isFinite(kg) && kg > 0) || r <= 0) return ss;
        return ss + kg * r;
      }, 0), 0));
    const volStr = totalVol > 0 ? `${totalVol} kg` : '—';

    /* stat rows */
    const stat = (icon, label, val, wide) =>
      `<div style="background:#1C1C1E;border-radius:12px;padding:10px 14px;${wide ? 'grid-column:span 2;display:flex;align-items:center;justify-content:space-between;' : ''}">
        <div style="display:flex;align-items:center;gap:.5rem;">
          <span style="font-size:1rem;line-height:1">${icon}</span>
          <span style="font-size:.75rem;color:#8E8E93;text-transform:uppercase;letter-spacing:.5px;font-weight:500">${label}</span>
        </div>
        <div style="${wide ? '' : 'margin-top:4px;'}font-size:1.375rem;font-weight:700;color:#fff;letter-spacing:-.3px">${val}</div>
      </div>`;
    document.getElementById('pw-stats').innerHTML =
      stat('🕐', 'Duration',     durStr) +
      stat('⚡', 'Intensity',    intStr) +
      stat('🏋️', 'Exercises',   exCount) +
      stat('📋', 'Sets',         setCount) +
      stat('⚖️', 'Total Volume', volStr, true);

    // === POST-WORKOUT JOURNEY RESULT ===
    /* Says whether each journey session of this workout counted, and if not, exactly why */
    (function () {
      const rep = _pwJourneyReport; _pwJourneyReport = [];
      let box = document.getElementById('pw-journey');
      if (!box) {
        box = document.createElement('div');
        box.id = 'pw-journey';
        box.style.cssText = 'width:100%;margin-top:10px;display:flex;flex-direction:column;gap:10px;';
        const statsEl = document.getElementById('pw-stats');
        statsEl.parentNode.insertBefore(box, statsEl.nextSibling);
      }
      box.innerHTML = '';
      rep.forEach(r => {
        const card = document.createElement('div');
        card.style.cssText = 'background:#1C1C1E;border-radius:12px;padding:14px 16px;border-left:3px solid ' + (r.ok ? '#30D158' : '#FF9F0A') + ';';
        const title = document.createElement('div');
        title.style.cssText = 'font-size:.9375rem;font-weight:600;color:' + (r.ok ? '#30D158' : '#FF9F0A') + ';';
        title.textContent = r.ok ? 'Journey session counted' : 'Journey session not counted';
        const sub = document.createElement('div');
        sub.style.cssText = 'font-size:.8125rem;color:#8E8E93;margin-top:2px;';
        sub.textContent = r.name + ' · Week ' + (r.wi + 1) + ' · Session ' + (r.si + 1);
        card.append(title, sub);
        if (!r.ok) {
          r.issues.forEach(i => {
            const line = document.createElement('div');
            line.style.cssText = 'font-size:.8125rem;color:#EBEBF5;margin-top:6px;';
            const parts = [];
            if (i.sets < i.plannedSets) parts.push(i.sets + ' of ' + i.plannedSets + ' sets logged');
            if (i.total < i.needed) parts.push(i.total + ' of at least ' + i.needed + ' reps');
            line.textContent = i.name + ': ' + parts.join(', ');
            card.append(line);
          });
          const rule = document.createElement('div');
          rule.style.cssText = 'font-size:.75rem;color:#8E8E93;margin-top:8px;';
          rule.textContent = 'A session counts when every planned set is logged with at least ' + Math.round(JOURNEY_COMPLETION_THRESHOLD * 100) + '% of the planned reps.';
          card.append(rule);
        }
        box.append(card);
      });
      box.style.display = rep.length ? 'flex' : 'none';
    })();

    // === POST-WORKOUT BADGES BLOCK ===
    const _pwBadges = _pwNewBadges; _pwNewBadges = [];
    let bBox = document.getElementById('pw-badges');
    if (!bBox) {
      bBox = document.createElement('div');
      bBox.id = 'pw-badges';
      bBox.className = 'pw-badges';
      const statsEl = document.getElementById('pw-stats');
      statsEl.parentNode.insertBefore(bBox, statsEl.nextSibling);
    }
    bBox.innerHTML = _pwBadges.length
      ? `<div class="pw-badges-title">Badges earned</div>` + _pwBadges.map(b =>
        `<div class="pw-badge-row"><span class="bdg-ring pw-badge-ring" style="--tc:${_BADGE_TIER_COLOR[b.tier]}"><span class="bdg-emoji">${b.emoji}</span></span><span class="pw-badge-name"></span><span class="pw-badge-xp">+${BADGE_XP[b.tier]} XP</span></div>`).join('')
      : '';
    bBox.querySelectorAll('.pw-badge-name').forEach((el, i) => { el.textContent = _pwBadges[i].name; });
    bBox.style.display = _pwBadges.length ? '' : 'none';

    /* highlights */
    const prs     = findNewPRs ? findNewPRs()              : [];
    const firsts  = findFirstTimeExercises ? findFirstTimeExercises() : [];
    const hlParts = [];
    if (prs.length)    hlParts.push(`🏆 ${prs.length} new PR${prs.length > 1 ? 's' : ''}: ${prs.map(p => p.name).join(', ')}`);
    if (firsts.length) hlParts.push(`✦ First time: ${firsts.join(', ')}`);
    const hlEl = document.getElementById('pw-highlights');
    hlEl.innerHTML = hlParts.length
      ? hlParts.map(h => `<div style="background:#1C1C1E;border-radius:12px;padding:14px 20px;font-size:.875rem;color:#fff;">${h}</div>`).join('<div style="height:10px"></div>')
      : '';

    /* motivational message */
    const lastIdx = parseInt(localStorage.getItem('pwLastMsgIdx') || '-1', 10);
    let idx;
    do { idx = Math.floor(Math.random() * _PW_MSGS.length); } while (idx === lastIdx && _PW_MSGS.length > 1);
    localStorage.setItem('pwLastMsgIdx', String(idx));
    const msg = _PW_MSGS[idx]
      .replace(/\{\{duration\}\}/g, durStr)
      .replace(/\{\{exercises\}\}/g, exCount)
      .replace(/\{\{sets\}\}/g, setCount)
      .replace(/\{\{intensity\}\}/g, intStr);
    document.getElementById('pw-message').textContent = `"${msg}"`;

    // === PLANT SNIPPET (POST-WORKOUT) ===
    /* Animated plant and one short journal line at the top of the summary, replacing the trophy */
    try {
      const _slot = document.getElementById('pw-plant');
      if (_slot && typeof plantLogTraining === 'function' && typeof plantPostWorkoutHTML === 'function') {
        _slot.classList.remove('xp-go');
        _slot.innerHTML = plantPostWorkoutHTML(plantLogTraining(w));
        requestAnimationFrame(() => requestAnimationFrame(() => _slot.classList.add('xp-go')));
      }
    } catch (e) {}

    /* show screen */
    const tabBar = document.querySelector('.tab-bar');
    if (tabBar) tabBar.style.display = 'none';
    document.body.classList.add('nav-hidden');
    const el = document.getElementById('post-workout-screen');
    el.scrollTop = 0;
    el.style.display = 'block';
  }

  function _closePostWorkout() {
    document.getElementById('post-workout-screen').style.display = 'none';
    const tabBar = document.querySelector('.tab-bar');
    if (tabBar) tabBar.style.display = '';
    document.body.classList.remove('nav-hidden');
    showTab('home');
  }

  function _doDiscardWorkout() {
    document.getElementById('workout-sheet-backdrop').classList.remove('open');
    _workoutPaused   = false;
    _workoutStartTs  = 0;
    _workoutPausedMs = 0;
    _workoutPausedAt = 0;
    document.getElementById('pause-overlay')?.classList.remove('open');
    clearInterval(timerInterval);
    _workoutActive = false;
    _restStopAll();
    activePlanData = null;
    exerciseCount  = 0;
    _completedWarmup = null;
    _killerRoutine   = [];
    _killerResults   = [];
    clearActiveWorkout();
    document.getElementById('exercise-list').innerHTML = '';
    document.getElementById('plan-banner').style.display = 'none';
    document.getElementById('plan-prestart')?.classList.remove('open');
    _wscHideAll();
    showTab('home');
  }

  function persist() {
    localStorage.setItem('workouts', JSON.stringify(workouts));
  }

  function persistActiveWorkout() {
    if (!_workoutActive) return;
    const exercises = [];
    document.querySelectorAll('#exercise-list .exercise-card').forEach(card => {
      const nameInput = card.querySelector('.exercise-head input');
      const name   = nameInput ? nameInput.value.trim() || '' : '';
      const tb     = !!card.dataset.tb;
      const killer = !!card.dataset.killer;
      const sets   = [];
      card.querySelectorAll('.sets-body .set-row').forEach(row => {
        const inputs = row.querySelectorAll('input');
        const isDone = row.classList.contains('set-done');
        const restSecs = row.dataset.restSecs ? parseInt(row.dataset.restSecs, 10) : undefined;
        sets.push({
          kg:   inputs[0]?.value || '',
          reps: inputs[1]?.value || '',
          done: isDone || undefined,
          confirmedKg:   isDone ? (row.dataset.confirmedKg   || '') : undefined,
          confirmedReps: isDone ? (row.dataset.confirmedReps || '') : undefined,
          pf: (!isDone && (inputs[0]?.dataset.prefilled || inputs[1]?.dataset.prefilled))
                ? [!!inputs[0]?.dataset.prefilled, !!inputs[1]?.dataset.prefilled] : undefined,   /* still a grey suggestion */
          restSecs,
        });
      });
      exercises.push({ name, tb, sets, ...(killer && { killer: true }),
        ...(card.dataset.journeyTag && { journeyTag: card.dataset.journeyTag }),
        ...(card.dataset.journeyKey && { journeyKey: card.dataset.journeyKey, plannedSets: card.dataset.plannedSets, plannedReps: card.dataset.plannedReps, plannedName: card.dataset.plannedName }) });
    });
    const killerCard = document.getElementById('workout-killer-card');
    const killerVisible = killerCard && killerCard.style.display !== 'none' && _killerRoutine.length > 0;
    if (killerVisible) {
      // sync DOM edits before persisting
      killerCard.querySelectorAll('.wsc-ex-input').forEach((inp, i) => { _killerResults[i] = inp.value; });
    }
    const snap = {
      timerSeconds,
      workoutStartTs:  _workoutStartTs,
      workoutPausedMs: _workoutPausedMs,
      workoutPausedAt: _workoutPausedAt,
      exercises,
      activePlanData:  activePlanData ? JSON.parse(JSON.stringify(activePlanData)) : null,
      killerRoutine:   killerVisible ? [..._killerRoutine]  : null,
      killerResults:   killerVisible ? [..._killerResults]  : null,
      warmup:          _completedWarmup || null,
      journeyAdds:     JSON.parse(JSON.stringify(_workoutJourneyAdds)),
    };
    localStorage.setItem('activeWorkout', JSON.stringify(snap));
  }

  function clearActiveWorkout() {
    localStorage.removeItem('activeWorkout');
    localStorage.removeItem('activeWorkoutExerciseIndex');
    document.getElementById('resume-banner').classList.remove('visible');
    document.body.classList.remove('has-resume-banner');
    _updateHomeFab();
  }

  function restoreActiveWorkout() {
    const raw = localStorage.getItem('activeWorkout');
    if (!raw) return;
    let snap;
    try { snap = JSON.parse(raw); } catch (e) { localStorage.removeItem('activeWorkout'); return; }

    /* Rebuild state */
    _workoutActive = true;
    activePlanData = snap.activePlanData || null;
    exerciseCount  = 0;
    document.getElementById('exercise-list').innerHTML = '';
    _workoutJourneyAdds = Array.isArray(snap.journeyAdds) ? snap.journeyAdds : [];

    snap.exercises.forEach((ex, exIdx) => {
      if (ex.killer) return;  // killer set is now shown as a compact card, not individual cards
      exerciseCount++;
      const id  = 'ex-' + Date.now() + '-' + exerciseCount;
      const tb  = !!ex.tb;
      const div = document.createElement('div');
      div.className = 'exercise-card';
      div.id = id;
      if (tb)       div.dataset.tb     = '1';
      if (ex.journeyTag) div.dataset.journeyTag = ex.journeyTag;
      if (ex.journeyKey) {
        div.dataset.journeyKey  = ex.journeyKey;
        div.dataset.plannedSets = String(ex.plannedSets || 1);
        div.dataset.plannedReps = String(ex.plannedReps || 0);
        div.dataset.plannedName = ex.plannedName || ex.name || '';
      }
      /* restore plan set count so auto-add limit still applies after page refresh */
      if (activePlanData) {
        const planEx = activePlanData.exercises[exIdx];
        const ps = planEx ? (planEx.sets || 1) : ex.sets?.length;
        if (ps >= 1) div.dataset.planSets = String(ps);
      }
      div.innerHTML = `
        <div class="exercise-head">
          <input type="text" placeholder="Exercise name" value="${(ex.name || '').replace(/"/g, '&quot;')}"${ex.journeyKey ? ' readonly' : ''}
            oninput="updateExIntensity('${id}'); persistActiveWorkout();" />
          ${_exInfoBtnHTML(id)}
          <button class="btn-delete-ex" onclick="removeExercise('${id}')" title="Remove exercise">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
              <path d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1zm3.03 9.47a.75.75 0 0 1-1.06 1.06L8 9.06l-1.97 1.97a.75.75 0 0 1-1.06-1.06L6.94 8 4.97 6.03a.75.75 0 0 1 1.06-1.06L8 6.94l1.97-1.97a.75.75 0 0 1 1.06 1.06L9.06 8l1.97 1.97z"/>
            </svg>
          </button>
        </div>
        ${_exInfoBodyHTML(id)}
        ${ex.journeyTag ? `<div class="ex-journey-tag"><span class="ex-journey-name">📍 ${_esc(ex.journeyTag)}</span>${ex.journeyKey ? '<button type="button" class="ex-swap-btn">Swap</button>' : ''}<span class="ex-swap-note"></span></div>` : ''}
        <div class="ex-rest-rec"></div>
        <div class="sets-table">
          <div class="sets-col-header">
            <span>Set</span><span>kg</span><span>${tb ? 'Secs' : 'Reps'}</span><span>⚡</span><span></span><span></span>
          </div>
          <div class="sets-body"></div>
          <div class="ghost-hint" id="ghost-${id}"></div>
          <div class="ex-intensity-total"></div>
          <button class="btn-add-set" onclick="addSet('${id}')">
            <span class="btn-add-set-icon">+</span> Add Set
          </button>
        </div>`;
      document.getElementById('exercise-list').appendChild(div);
      _initExInfo(div, id);
      div.querySelector('.ex-swap-btn')?.addEventListener('click', () => openJourneySwap(id));
      _swapNoteRefresh(div);

      /* Restore sets */
      const body = div.querySelector('.sets-body');
      ex.sets.forEach((setData, idx) => {
        const sid = 'set-' + Date.now() + '-' + idx;
        const row = document.createElement('div');
        row.className = 'set-row';
        row.id = sid;
        row.innerHTML = `
          <div class="set-badge">${idx + 1}</div>
          <input class="set-input" type="number" placeholder="—" min="0" step="0.5" inputmode="decimal" value="${setData.kg || ''}" />
          <input class="set-input" type="number" placeholder="—" min="0" step="1" inputmode="decimal" value="${setData.reps || ''}" />
          <span class="set-intensity-badge"></span>
          <button class="btn-log-set" onclick="logSet('${id}','${sid}',this)" title="Log set">✓</button>
          <button class="btn-delete-set" onclick="removeSet('${sid}','${id}')" title="Remove set">
            <svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor">
              <path d="M7 .5a6.5 6.5 0 1 0 0 13A6.5 6.5 0 0 0 7 .5zm2.78 8.72a.75.75 0 0 1-1.06 1.06L7 8.56l-1.72 1.72a.75.75 0 0 1-1.06-1.06L5.94 7.5 4.22 5.78a.75.75 0 0 1 1.06-1.06L7 6.44l1.72-1.72a.75.75 0 0 1 1.06 1.06L8.06 7.5l1.72 1.72z"/>
            </svg>
          </button>`;
        body.appendChild(row);
        /* restore confirmed state so _applySetStates doesn't wipe done rows */
        if (setData.done) {
          row.classList.add('set-done');
          row.dataset.confirmedKg   = setData.confirmedKg   ?? setData.kg   ?? '';
          row.dataset.confirmedReps = setData.confirmedReps ?? setData.reps ?? '';
          if (setData.restSecs != null) row.dataset.restSecs = String(setData.restSecs);
        }
        /* a value that was still a grey suggestion when the app closed stays a suggestion */
        if (!setData.done && Array.isArray(setData.pf)) {
          const _pIns = row.querySelectorAll('.set-input');
          setData.pf.forEach((isPf, k) => { if (isPf && _pIns[k] && _pIns[k].value) _markPrefill(_pIns[k], _pIns[k].value); });
        }
        row.querySelectorAll('.set-input').forEach(inp => {
          inp.addEventListener('focus', () => { if (inp.dataset.prefilled) inp.select(); });
          inp.addEventListener('input', () => {
            inp.classList.remove('set-input-prefill'); delete inp.dataset.prefilled; _clearPrefillStyle(inp);
            _updateLogBtnState(row);
            updateExIntensity(id); updateGhostHint(id); persistActiveWorkout(); _applySetStates(id);
          });
        });
      });
      updateExIntensity(id);
      updateGhostHint(id);
      _applySetStates(id);
      _syncAddSetBtn(id);
      _updateRestRec(id);
    });

    /* Restore Killer Set compact card */
    if (snap.killerRoutine && snap.killerRoutine.length) {
      _killerRoutine = snap.killerRoutine;
      _killerResults = snap.killerResults || [];
      _showKillerWorkoutCard();
    }

    /* Restore warmup compact card */
    if (snap.warmup) {
      _completedWarmup = snap.warmup;
      _showWarmupWorkoutCard();
    }

    /* Restore plan UI */
    if (activePlanData) { updatePlanBanner(); }
    document.getElementById('plan-prestart')?.classList.remove('open');

    /* Resume timer — use saved timestamps if available, fall back to timerSeconds */
    if (snap.workoutStartTs) {
      _workoutStartTs  = snap.workoutStartTs;
      _workoutPausedMs = snap.workoutPausedMs || 0;
      _workoutPausedAt = snap.workoutPausedAt || 0;
      _workoutPaused   = false;
      document.getElementById('pause-overlay')?.classList.remove('open');
      const btn = document.getElementById('btn-pause');
      if (btn) btn.textContent = '⏸';
      clearInterval(timerInterval);
      timerInterval = setInterval(() => {
        _tickTimer();
        if (timerSeconds % 5 === 0) persistActiveWorkout();
      }, 1000);
      _tickTimer();
    } else {
      startTimer(snap.timerSeconds || 0);
    }

    /* Don't auto-navigate to workout — show the banner on whatever tab is active */
    updateResumeBanner();
    _exCurrentIdx = Math.max(0, _exGetCards().length - 1);
    _exNavUpdate();
    /* Restore rest timer if one was active when the app closed */
    _restRestore();
  }

  // === SET IMPROVEMENT INDICATOR ===
  // === SET VS LAST TIME (Joel, 23 Dec 2026) ===
  /* Compare a set to the same set number from the last training of this
     exercise (any workout, plan or not). Shown live while typing reps and
     after confirming. Returns '' when nothing to compare. */
  function _setImproveHTML(exName, setIndex, curReps, curKg) {
    if (!exName || !(parseFloat(curReps) > 0)) return '';
    const last = _getLastSessionSets(exName);
    const prevSet = last && last[setIndex];
    if (!prevSet) return '';
    const pReps = parseFloat(prevSet.reps) || 0, pKg = parseFloat(prevSet.kg) || 0;
    /* total work = weight × reps (or × seconds). Bodyweight exercises count
       your bodyweight + added kg. Same weight → pure reps change (10 → 14 = +40%);
       more weight with the same reps also counts (60 kg → 66 kg × 10 = +10%).
       Gym sets logged without kg fall back to reps only. */
    const meta = getExMeta(exName);
    const cKg = parseFloat(curKg) || 0;
    const noKg = meta.type === 'w' && (!cKg || !pKg);
    const work = (r, kg) => noKg ? r : r * _effortLoad(meta, kg);
    const cur  = work(parseFloat(curReps) || 0, cKg);
    const prev = work(pReps, pKg);
    if (!(prev > 0)) return '';                 /* can't compute % without previous performance */
    const pct = Math.round(((cur - prev) / prev) * 100);
    let txt, color;
    if (pct > 0)      { txt = '+' + pct + '%'; color = '#34C759'; }
    else if (pct < 0) { txt = pct + '%';       color = '#FF3B30'; }
    else              { txt = '=';             color = '#8E8E93'; }
    return `<span class="set-improve" style="font-size:11px;font-weight:700;color:${color}">${txt}</span>`;
  }

  /* Force a fixed 7-column grid on a set row and ensure a dedicated % column
     exists between the ⚡ intensity cell and the ✓ button (so nothing shifts
     and % never overlaps ✓). */
  function _layoutSetRow(row) {
    row.style.gridTemplateColumns = 'var(--set-cols)';
    const badge = row.querySelector('.set-intensity-badge');
    if (badge) { badge.style.textAlign = 'right'; badge.style.color = '#A18BFF'; }
    let imp = row.querySelector('.set-improve-col');
    if (!imp && badge) {
      imp = document.createElement('span');
      imp.className = 'set-improve-col';
      imp.style.cssText = 'min-width:0;overflow:hidden;white-space:nowrap;text-align:left;font-size:11px;font-weight:700;';
      badge.insertAdjacentElement('afterend', imp);
    }
    return imp;
  }

  function updateExIntensity(exId) {
    const card = document.getElementById(exId);
    if (!card) return;
    /* Align the column header with the 7-column set-row grid (SET·KG·REPS·⚡ only) */
    const header = card.querySelector('.sets-col-header');
    if (header) {
      header.style.gridTemplateColumns = 'var(--set-cols)';
      while (header.children.length < 7) header.appendChild(document.createElement('span'));
    }
    const name = (card.querySelector('.exercise-head input[type="text"]')?.value || '').trim();
    let total  = 0;
    /* confirmed sets of this exercise today: the effort reference when today beats your history */
    const doneSets = [...card.querySelectorAll('.sets-body .set-row.set-done')].map(r => ({
      reps: parseFloat(r.dataset.confirmedReps) || 0, kg: parseFloat(r.dataset.confirmedKg) || 0 }));
    card.querySelectorAll('.sets-body .set-row').forEach((row, setIndex) => {
      const ins    = row.querySelectorAll('.set-input');
      const isDone = row.classList.contains('set-done');
      /* use snapshot values for confirmed sets so live DOM state never corrupts them */
      const kg   = isDone ? (parseFloat(row.dataset.confirmedKg)   || 0)
                          : (parseFloat(ins[0]?.value)             || 0);
      const reps = isDone ? (parseFloat(row.dataset.confirmedReps) || 0)
                          : (parseFloat(ins[1]?.value)             || 0);
      const v = calcSetIntensity(name, reps, kg, undefined, doneSets);
      if (isDone) total += v;   /* only confirmed sets count toward the exercise total */
      const badge = row.querySelector('.set-intensity-badge');
      const impCol = _layoutSetRow(row);
      if (badge) badge.textContent = v > 0 ? fmtInt(v) : '';
      /* open sets: compare as soon as reps are typed (not while reps are only a grey suggestion) */
      const typedReps = ins[1] && ins[1].dataset.prefilled !== '1' && ins[1].value !== '';
      if (impCol) impCol.innerHTML = (isDone || typedReps) ? _setImproveHTML(name, setIndex, reps, kg) : '';
    });
    const el = card.querySelector('.ex-intensity-total');
    if (el) el.textContent = total > 0 ? `⚡ ${fmtInt(total)}` : '';
    _updateJourneyProgress(card);   /* item 65 */
  }

  // === KILLER SET ===
  function getKillerRoutine() {
    try {
      const s = localStorage.getItem('killerSetRoutine');
      if (s) { const a = JSON.parse(s); if (Array.isArray(a) && a.length) return a; }
    } catch(e) {}
    return [...KILLER_SET_DEFAULT_NAMES];
  }

  function _killerLabel(name) {
    return !!getExMeta(name).tb ? 'secs' : 'reps';
  }

  function openKillerSet() {
    _killerRoutine = getKillerRoutine();
    _killerResults = new Array(_killerRoutine.length).fill('');
    _killerStep    = 0;
    /* Lock overlay height to current full-screen height (before keyboard opens)
       so iOS keyboard collapse can't shrink the flex container */
    const overlay = document.getElementById('killer-overlay');
    overlay.style.height = document.documentElement.clientHeight + 'px';
    overlay.classList.add('open');
    _renderKillerStep();
  }

  function closeKillerSet() {
    const overlay = document.getElementById('killer-overlay');
    overlay.classList.remove('open');
    overlay.style.height = ''; /* reset for next open */
  }

  function _renderKillerStep(skipFocus) {
    const name   = _killerRoutine[_killerStep];
    const label  = _killerLabel(name);
    const total  = _killerRoutine.length;
    const isLast = _killerStep === total - 1;

    // update nav
    document.getElementById('killer-prog').textContent = `${_killerStep + 1} / ${total}`;
    document.querySelector('.killer-back-btn').style.visibility = _killerStep === 0 ? 'hidden' : 'visible';

    // render done list (all exercises before current step)
    _renderKillerDoneList();

    // update active section
    document.getElementById('killer-ex-name').textContent = name;
    document.getElementById('killer-ex-sub').textContent  = label === 'secs' ? 'Max hold · no rest' : 'Max reps · no rest';
    document.getElementById('killer-input-label').textContent = label;
    const inp = document.getElementById('killer-input');
    inp.value = _killerResults[_killerStep] ?? '';

    const btn = document.getElementById('killer-btn-action');
    btn.textContent = isLast ? '✓ Finish' : 'Next →';
    btn.className   = isLast ? 'killer-btn-done' : 'killer-btn-next';

    // scroll done list to bottom so latest item is visible
    const dl = document.getElementById('killer-done-list');
    if (dl) dl.scrollTop = dl.scrollHeight;

    if (!skipFocus) {
      setTimeout(() => { try { inp.focus(); } catch(e) {} }, 320);
    }
  }

  function _renderKillerDoneList() {
    const dl = document.getElementById('killer-done-list');
    if (!dl) return;
    if (_killerStep === 0) { dl.innerHTML = ''; return; }
    dl.innerHTML = _killerRoutine.slice(0, _killerStep).map((name, i) => {
      const label = _killerLabel(name);
      const val   = _killerResults[i];
      const num   = parseFloat(val) || 0;
      return `<div class="killer-done-row">
        <span class="kd-idx">${i + 1}.</span>
        <span class="kd-name">${name}</span>
        <input class="kd-val" type="number" inputmode="numeric" min="0"
          value="${num > 0 ? num : ''}" placeholder="—"
          onchange="_killerSaveDone(${i}, this.value)"
          onkeydown="if(event.key==='Enter')this.blur()" />
        <span class="kd-unit">${label}</span>
      </div>`;
    }).join('');
  }

  function _killerSaveDone(idx, val) {
    _killerResults[idx] = val;
  }

  function killerSetNext() {
    _killerResults[_killerStep] = document.getElementById('killer-input').value;
    if (_killerStep < _killerRoutine.length - 1) {
      _killerStep++;
      _renderKillerStep();
    } else {
      _killerSetFinish();
    }
  }

  function killerSetSkip() {
    _killerResults[_killerStep] = '';
    if (_killerStep < _killerRoutine.length - 1) {
      _killerStep++;
      _renderKillerStep();
    } else {
      _killerSetFinish();
    }
  }

  function killerSetBack() {
    if (_killerStep === 0) { closeKillerSet(); return; }
    _killerResults[_killerStep] = document.getElementById('killer-input').value;
    _killerStep--;
    _renderKillerStep();
  }

  function _killerSetFinish() {
    // Keep the killer-overlay open — the summary (z-index 1001) slides on top of it
    // (z-index 1000) so the workout screen never shows through during the transition.
    // Both overlays are closed together when the user acts on the summary.
    _showKillerSummary();
  }

  function _showKillerSummary() {
    const history = _getKillerHistory();
    const prev    = history.length > 0 ? history[0] : null;
    const total   = _killerRoutine.reduce((s, _, i) => s + (parseFloat(_killerResults[i]) || 0), 0);

    const rows = _killerRoutine.map((name, i) => {
      const val     = parseFloat(_killerResults[i]) || 0;
      const label   = _killerLabel(name);
      const skipped = val <= 0;
      return `
        <div class="killer-sum-row">
          <span class="killer-sum-ex-name">${name}</span>
          ${skipped
            ? '<span class="killer-sum-ex-skip">—</span>'
            : `<span><span class="killer-sum-ex-val">${val}</span><span class="killer-sum-ex-unit"> ${label}</span></span>`}
        </div>`;
    }).join('');

    let deltaHTML = '';
    if (prev !== null) {
      const diff = total - prev.total;
      if (diff > 0)      deltaHTML = `<div class="killer-sum-delta up">▲ ${diff} reps vs last time</div>`;
      else if (diff < 0) deltaHTML = `<div class="killer-sum-delta down">▼ ${Math.abs(diff)} reps vs last time</div>`;
      else               deltaHTML = `<div class="killer-sum-delta same">= Same total as last time</div>`;
    }

    document.getElementById('killer-sum-body').innerHTML = `
      <div>${rows}</div>
      <div class="killer-sum-total" style="margin-top:.75rem">
        <div class="killer-sum-total-label">Total reps</div>
        <div class="killer-sum-total-num">${total}</div>
      </div>
      ${deltaHTML}
      <div style="height:.75rem"></div>`;

    document.getElementById('killer-summary').classList.add('open');
  }

  function _killerSummaryAdd() {
    const total   = _killerRoutine.reduce((s, _, i) => s + (parseFloat(_killerResults[i]) || 0), 0);
    const entry   = {
      date:      new Date().toISOString(),
      exercises: _killerRoutine.map((name, i) => ({ name, val: parseFloat(_killerResults[i]) || 0 })),
      total
    };
    const history = _getKillerHistory();
    history.unshift(entry);
    localStorage.setItem('killerSetHistory', JSON.stringify(history.slice(0, 20)));

    document.getElementById('killer-summary').classList.remove('open');
    closeKillerSet();  // removes open + resets height
    showTab('workout');

    // Show as single compact card above exercises (no individual cards)
    _showKillerWorkoutCard();
    persistActiveWorkout();
    showToast('Killer Set added! 💣');
  }

  function _killerSummaryDiscard() {
    if (!confirm('Discard this Killer Set? Results will not be saved to your workout.')) return;
    document.getElementById('killer-summary').classList.remove('open');
    closeKillerSet();  // removes open + resets height
    showTab('workout');
  }

  function _wscToggle(type) {
    const card = document.getElementById('workout-' + type + '-card');
    if (!card) return;
    const body = card.querySelector('.wsc-body');
    const open = card.classList.toggle('open');
    if (body) body.style.display = open ? 'block' : 'none';
  }

  function _showKillerWorkoutCard() {
    const card = document.getElementById('workout-killer-card');
    if (!card || !_killerRoutine.length) return;
    _wscKillerRefresh();
    card.style.display = '';
  }

  function _wscKillerRefresh() {
    const total   = _killerRoutine.reduce((s, _, i) => s + (parseFloat(_killerResults[i]) || 0), 0);
    const summary = document.getElementById('wsc-killer-summary');
    const body    = document.getElementById('wsc-killer-body');
    if (summary) summary.textContent = total + ' total reps';
    if (body) {
      body.innerHTML = _killerRoutine.map((name, i) => {
        const label = _killerLabel(name);
        const val   = parseFloat(_killerResults[i]) || 0;
        return `<div class="wsc-ex-row">
          <span class="wsc-ex-name">${name}</span>
          <input class="wsc-ex-input" type="number" inputmode="numeric" min="0"
            value="${val > 0 ? val : ''}" placeholder="—"
            onchange="_wscKillerSave(${i}, this.value)"
            onkeydown="if(event.key==='Enter')this.blur()" />
          <span class="wsc-ex-unit">${label}</span>
        </div>`;
      }).join('');
    }
  }

  function _wscKillerSave(idx, val) {
    _killerResults[idx] = val;
    const total   = _killerRoutine.reduce((s, _, i) => s + (parseFloat(_killerResults[i]) || 0), 0);
    const summary = document.getElementById('wsc-killer-summary');
    if (summary) summary.textContent = total + ' total reps';
    persistActiveWorkout();
  }

  function _showWarmupWorkoutCard() {
    if (!_completedWarmup) return;
    const card = document.getElementById('workout-warmup-card');
    if (!card) return;
    const fmtT   = s => (Math.floor(s / 60) > 0 ? Math.floor(s / 60) + 'm ' : '') + (s % 60) + 's';
    const elapsed = _completedWarmup.elapsed;
    const summary = document.getElementById('wsc-warmup-summary');
    const body    = document.getElementById('wsc-warmup-body');
    if (summary) summary.textContent = elapsed != null ? fmtT(elapsed) + ' strength' : 'general only';
    if (body && _completedWarmup.routine) {
      body.innerHTML = _completedWarmup.routine.map(step =>
        `<div class="wsc-ex-row">
          <span class="wsc-ex-name">${step.name}</span>
          <span class="wsc-ex-val" style="color:var(--tertiary);font-size:.8125rem">${step.reps != null ? step.reps + ' target' : ''}</span>
        </div>`
      ).join('');
    }
    card.style.display = '';
  }

  function _wscHideAll() {
    ['workout-warmup-card', 'workout-killer-card'].forEach(id => {
      const el = document.getElementById(id);
      if (el) { el.style.display = 'none'; el.classList.remove('open'); }
      const body = el && el.querySelector('.wsc-body');
      if (body) body.style.display = 'none';
    });
  }

  function _getKillerHistory() {
    try {
      const s = localStorage.getItem('killerSetHistory');
      if (s) { const a = JSON.parse(s); if (Array.isArray(a)) return a; }
    } catch(e) {}
    return [];
  }

  function _ksEditDraw() {
    const list = document.getElementById('ks-edit-list');
    if (!list) return;
    /* touch-action:none at element level beats -webkit-overflow-scrolling:touch */
    list.style.touchAction = 'none';
    const n = _ksEditNames.length;
    list.innerHTML = _ksEditNames.map((name, idx) => `
      <div class="ks-edit-row" data-idx="${idx}"
           style="display:flex;align-items:center;gap:.5rem;padding:.625rem 1rem;
                  border-bottom:${idx<n-1?'0.5px solid var(--separator)':'none'}">
        <span class="ks-drag-handle"
              style="color:var(--tertiary);font-size:1.25rem;cursor:grab;line-height:1;
                     padding:.375rem .25rem;flex-shrink:0;touch-action:none;
                     user-select:none;-webkit-user-select:none">≡</span>
        <input id="ks-name-${idx}" value="${name.replace(/"/g,'&quot;')}"
          style="flex:1;background:var(--fill);border:none;border-radius:.5rem;
                 padding:.5rem .75rem;font-size:.9375rem;color:var(--label);font-family:inherit"
          oninput="_ksEditNames[${idx}]=this.value" />
        <button onclick="ksEditDelete(${idx})"
          style="background:none;border:none;color:var(--red);font-size:1.25rem;
                 cursor:pointer;padding:.25rem .375rem;line-height:1" title="Remove">✕</button>
      </div>
    `).join('');
    _ksInitDrag(list);
  }

  function _ksFlushDOM() {
    _ksEditNames.forEach((_, i) => {
      const el = document.getElementById('ks-name-' + i);
      if (el) _ksEditNames[i] = el.value;
    });
  }

  function _ksInitDrag(list) {
    list.addEventListener('pointerdown', function(e) {
      if (!e.isPrimary) return;
      const handle = e.target.closest('.ks-drag-handle');
      if (!handle) return;
      const dragRow = handle.closest('.ks-edit-row');
      if (!dragRow) return;

      /* Capture — all future pointer events route here regardless of position */
      list.setPointerCapture(e.pointerId);
      e.preventDefault();

      let dragIdx = parseInt(dragRow.dataset.idx, 10);
      let lastY   = e.clientY;

      /* Floating ghost */
      const rect  = dragRow.getBoundingClientRect();
      const ghost = dragRow.cloneNode(true);
      Object.assign(ghost.style, {
        position: 'fixed', left: rect.left + 'px', top: rect.top + 'px',
        width: rect.width + 'px', margin: '0', zIndex: '9999',
        opacity: '0.92', boxShadow: '0 8px 28px rgba(0,0,0,.30)',
        background: 'var(--card)', borderRadius: 'var(--radius-card)',
        pointerEvents: 'none',
      });
      document.body.appendChild(ghost);
      dragRow.style.opacity = '0.3';

      function onMove(e) {
        if (!e.isPrimary) return;
        ghost.style.top = (parseFloat(ghost.style.top) + (e.clientY - lastY)) + 'px';
        lastY = e.clientY;

        for (const row of list.querySelectorAll('.ks-edit-row')) {
          if (row === dragRow) continue;
          const r      = row.getBoundingClientRect();
          const mid    = r.top + r.height / 2;
          const rowIdx = parseInt(row.dataset.idx, 10);
          const shouldSwap = (rowIdx > dragIdx && e.clientY > mid) ||
                             (rowIdx < dragIdx && e.clientY < mid);
          if (!shouldSwap) continue;

          _ksFlushDOM();
          [_ksEditNames[dragIdx], _ksEditNames[rowIdx]] =
            [_ksEditNames[rowIdx], _ksEditNames[dragIdx]];
          dragIdx = rowIdx;

          const n = _ksEditNames.length;
          list.querySelectorAll('.ks-edit-row').forEach((r, i) => {
            r.dataset.idx = i;
            r.style.borderBottom = i < n-1 ? '0.5px solid var(--separator)' : 'none';
            const inp = r.querySelector('input');
            if (inp) { inp.id = 'ks-name-'+i; inp.value = _ksEditNames[i];
                       inp.setAttribute('oninput', `_ksEditNames[${i}]=this.value`); }
            const del = r.querySelector('button');
            if (del) del.setAttribute('onclick', `ksEditDelete(${i})`);
            r.style.opacity = i === dragIdx ? '0.3' : '1';
          });
          break;
        }
      }

      function onEnd(e) {
        if (!e.isPrimary) return;
        /* Reset ALL rows — the in-place swap loop dims rows by DOM position
           (not by dragRow reference), so any row may have been left at 0.3. */
        list.querySelectorAll('.ks-edit-row').forEach(r => r.style.opacity = '1');
        ghost.remove();
        list.removeEventListener('pointermove',   onMove);
        list.removeEventListener('pointerup',     onEnd);
        list.removeEventListener('pointercancel', onEnd);
      }

      list.addEventListener('pointermove',   onMove);
      list.addEventListener('pointerup',     onEnd);
      list.addEventListener('pointercancel', onEnd);
    });
  }

  // === GHOST MODE ===
  function getGhostMode() { return localStorage.getItem('ghostMode') !== '0'; }

  function setGhostMode(on) {
    localStorage.setItem('ghostMode', on ? '1' : '0');
    // refresh all visible ghost hints
    document.querySelectorAll('#exercise-list .exercise-card').forEach(card => updateGhostHint(card.id));
  }

  function _getRestTimerEnabled() {
    return _sessionRestEnabled !== null ? _sessionRestEnabled : localStorage.getItem('restTimerEnabled') !== '0';
  }

  function _setRestTimerEnabled(on) { localStorage.setItem('restTimerEnabled', on ? '1' : '0'); _syncBreakModeUI(); }

  function _updateRestToggleBtn() {
    const toggle = document.getElementById('btn-rest-toggle');
    if (!toggle) return;
    toggle.classList.toggle('rest-on', _getRestTimerEnabled());
  }

  function _toggleSessionRest() {
    _sessionRestEnabled = !_getRestTimerEnabled();
    if (!_sessionRestEnabled) _restClear();
    _updateRestToggleBtn();
  }

  function getExPR(name, tb) {
    let best = null;
    workouts.forEach(w => {
      (w.exercises || []).forEach(ex => {
        if (ex.name !== name) return;
        (ex.sets || []).forEach(s => {
          const rep = parseFloat(s.reps) || 0;
          const kg  = parseFloat(s.kg)   || 0;
          if (rep <= 0) return;
          const vol = rep * Math.max(1, kg);
          if (!best || vol > best.vol) best = { rep, kg, vol };
        });
      });
    });
    return best;
  }

  function updateGhostHint(exId) {
    const hint = document.getElementById('ghost-' + exId);
    if (!hint) return;
    const card = document.getElementById(exId);
    if (!card) return;

    if (!getGhostMode()) { hint.className = 'ghost-hint'; return; }

    const name = (card.querySelector('.exercise-head input[type="text"]')?.value || '').trim();
    if (!name) { hint.className = 'ghost-hint'; return; }
    const tb = !!card.dataset.tb;

    // Best set currently typed in this session
    let curBest = null;
    card.querySelectorAll('.sets-body .set-row').forEach(row => {
      const ins = row.querySelectorAll('.set-input');
      const kg  = parseFloat(ins[0]?.value) || 0;
      const rep = parseFloat(ins[1]?.value) || 0;
      if (rep <= 0) return;
      const vol = rep * Math.max(1, kg);
      if (!curBest || vol > curBest.vol) curBest = { rep, kg, vol };
    });

    if (!curBest) { hint.className = 'ghost-hint'; return; }

    const pr = getExPR(name, tb);

    if (!pr) {
      hint.className = 'ghost-hint show pr';
      hint.textContent = '👻 No previous best — go for a PR!';
      return;
    }

    if (tb) {
      // time-based: compare seconds
      if (curBest.rep >= pr.rep) {
        hint.className = 'ghost-hint show pr';
        hint.textContent = `👻 New PR! 🔥  (best was ${pr.rep} s)`;
      } else {
        hint.className = 'ghost-hint show';
        hint.textContent = `👻 Best: ${pr.rep} s — now: ${curBest.rep} s`;
      }
    } else {
      const prLabel  = pr.kg > 0  ? `${pr.rep} reps @ ${pr.kg} kg`      : `${pr.rep} reps`;
      const curLabel = curBest.kg > 0 ? `${curBest.rep} reps @ ${curBest.kg} kg` : `${curBest.rep} reps`;
      if (curBest.vol >= pr.vol) {
        hint.className = 'ghost-hint show pr';
        hint.textContent = `👻 New PR! 🔥  (beat ${prLabel})`;
      } else {
        hint.className = 'ghost-hint show';
        hint.textContent = `👻 Best: ${prLabel} — now: ${curLabel}`;
      }
    }
  }

  // === JOURNEY EXERCISE SWAP ===
  /* Item 38: swap a journey exercise for a similar one (e.g. equipment is missing). Allowed alternatives
     stay close to the planned exercise: same category, same way of logging (reps or seconds) and a
     difficulty within one level of the planned exercise, so it can never become much easier or something
     completely different. Only before a set of that exercise is confirmed. The journey keeps counting
     against the planned exercise (data-planned-name). */
  const SWAP_DIFF_RANGE = 1;

  function _swapNoteRefresh(card) {
    const note = card && card.querySelector('.ex-swap-note');
    if (!note) return;
    const planned = card.dataset.plannedName || '';
    const cur = card.querySelector('.exercise-head input')?.value.trim() || '';
    note.textContent = planned && cur && cur !== planned ? ' · planned: ' + planned : '';
  }

  // === SWAP: MATCH THE TARGET TO THE NEW EXERCISE (Joel, 26 Dec 2026) ===
  /* When a journey exercise is swapped, the planned reps/seconds are converted so the
     set stays about as hard as planned:
     • Personal (preferred): your own capacity in both exercises from your history
       (same estimate the ⚡ effort score uses). Planned 8 of your possible 12 → the same
       share of what you can do in the new exercise.
     • Fallback (no history for one of them): library difficulty, each level harder
       = 25 % fewer reps/seconds, each level easier = 33 % more.
     The original target always comes from the journey itself, so swapping back restores it.
     Results are whole reps (min 1) or seconds rounded to 5 (min 5). */
  const SWAP_LEVEL_FACTOR = 0.75;
  function _swapPossibleReps(name) {
    const meta = getExMeta(name);
    const noKg = meta.type === 'w';
    const cap  = _effortCapacity(name, Date.now() + 1, noKg);
    if (!(cap > 0)) return 0;
    if (meta.tb) return cap / (_effortLoad(meta, 0) || 1);
    if (noKg) return cap;
    const L = _effortLoad(meta, 0);
    return L > 0 ? 30 * (cap / L - 1) : 0;
  }
  function _journeyOriginalReps(card) {
    const key = card.dataset.journeyKey || '', planned = card.dataset.plannedName || '';
    const parts = key.split('-');
    if (parts.length >= 3) {
      const si = +parts.pop(), wi = +parts.pop(), id = +parts.join('-');
      const j = (typeof _journeys !== 'undefined' ? _journeys : []).find(x => x.id === id);
      const sess = j && ((j.weeks || [])[wi] || {}).sessions?.[si];
      const pe = sess && (sess.exercises || []).find(e => e.name === planned);
      if (pe && parseFloat(pe.reps) > 0) return parseFloat(pe.reps);
    }
    if (!card.dataset.origPlannedReps) card.dataset.origPlannedReps = card.dataset.plannedReps || '0';
    return parseFloat(card.dataset.origPlannedReps) || 0;
  }
  function _swapTargetFor(card, name) {
    const planned = card.dataset.plannedName || '';
    const orig = _journeyOriginalReps(card);
    if (!(orig > 0) || name === planned) return orig;
    const pA = _swapPossibleReps(planned), pB = _swapPossibleReps(name);
    let ratio;
    if (pA > 0 && pB > 0) ratio = Math.min(3, Math.max(1 / 3, pB / pA));
    else ratio = Math.pow(SWAP_LEVEL_FACTOR, (getExMeta(name).diff || 0) - (getExMeta(planned).diff || 0));
    const raw = orig * ratio;
    return getExMeta(name).tb ? Math.max(5, Math.round(raw / 5) * 5) : Math.max(1, Math.round(raw));
  }
  function _applySwapTarget(card, name) {
    const target = _swapTargetFor(card, name);
    if (!(target > 0)) return;
    card.dataset.plannedReps = String(target);
    /* journey sessions added with the + button keep their own planned list: update it too */
    (_workoutJourneyAdds || []).forEach(rec => {
      if (rec.key !== card.dataset.journeyKey) return;
      (rec.exercises || []).forEach(pe => { if (pe.name === card.dataset.plannedName) pe.plannedReps = target; });
    });
  }

  function _swapCandidates(card) {
    const planned = card.dataset.plannedName || '';
    const lib = getExLib();
    const catOf = n => EX_CATS.find(c => (lib[c] || []).includes(n)) || null;
    const cat = catOf(planned);
    if (!cat) return [];
    const base = getExMeta(planned), baseTb = !!base.tb;
    const cur = card.querySelector('.exercise-head input')?.value.trim() || '';
    const used = new Set(_exGetCards().filter(c => c !== card).map(c => c.querySelector('.exercise-head input')?.value.trim()));
    return (lib[cat] || [])
      .filter(n => n !== cur && !used.has(n))
      .map(n => ({ name: n, meta: getExMeta(n) }))
      .filter(x => !!x.meta.tb === baseTb && Math.abs(x.meta.diff - base.diff) <= SWAP_DIFF_RANGE)
      .map(x => ({ name: x.name, diff: x.meta.diff, rel: x.meta.diff - base.diff, isPlanned: x.name === planned }))
      .sort((a, b) => (b.isPlanned - a.isPlanned) || (Math.abs(a.rel) - Math.abs(b.rel)) || a.name.localeCompare(b.name));
  }

  function openJourneySwap(cardId) {
    const card = document.getElementById(cardId);
    if (!card) return;
    if (card.querySelectorAll('.sets-body .set-row.set-done').length) { showToast('Swap before you log a set of this exercise'); return; }
    const planned = card.dataset.plannedName || '';
    const list = _swapCandidates(card);
    let el = document.getElementById('jswap-backdrop');
    if (el) el.remove();
    el = document.createElement('div');
    el.id = 'jswap-backdrop';
    el.className = 'sds-backdrop';
    el.innerHTML = '<div class="sds-sheet"><div class="sds-title">Swap exercise</div><div class="jswap-sub"></div><div class="jswap-list"></div><button class="sds-later" id="jswap-close">Cancel</button></div>';
    document.body.appendChild(el);
    el.querySelector('.jswap-sub').textContent = 'Planned: ' + planned + '. Only similar exercises are offered: same category, same way of logging and within one difficulty level. Your target is adjusted to the exercise you pick.';
    const box = el.querySelector('.jswap-list');
    if (!list.length) {
      const d = document.createElement('div');
      d.className = 'jswap-empty';
      d.textContent = 'No similar exercise in your library. Add one to the same category with a similar difficulty first.';
      box.appendChild(d);
    }
    list.forEach(x => {
      const b = document.createElement('button');
      b.className = 'jswap-item';
      const n = document.createElement('span'); n.className = 'jswap-name'; n.textContent = x.name;
      const t = document.createElement('span'); t.className = 'jswap-rel';
      const _tg = _swapTargetFor(card, x.name), _unit = getExMeta(x.name).tb ? ' s' : ' reps';
      t.textContent = x.isPlanned ? 'Planned exercise' : (x.rel === 0 ? 'Same level' : (x.rel < 0 ? 'A bit easier' : 'A bit harder'));
      if (_tg > 0) { const g = document.createElement('span'); g.className = 'jswap-tgt'; g.textContent = _tg + _unit; t.appendChild(g); }
      b.append(n, t);
      b.addEventListener('click', () => { _doJourneySwap(card, x.name); close(); });
      box.appendChild(b);
    });
    const close = () => { el.classList.remove('open'); setTimeout(() => el.remove(), 320); };
    el.addEventListener('click', e => { if (e.target === el) close(); });
    el.querySelector('#jswap-close').addEventListener('click', close);
    requestAnimationFrame(() => el.classList.add('open'));
  }

  function _doJourneySwap(card, name) {
    const inp = card.querySelector('.exercise-head input');
    if (!inp || inp.value.trim() === name) return;
    _applySwapTarget(card, name);   /* planned reps/seconds follow the new exercise */
    inp.value = name;
    inp.dispatchEvent(new Event('input', { bubbles: true }));   /* refreshes intensity, ghost hint and how-to */
    /* the open set still shows grey suggestions of the old exercise: replace them with the new exercise's.
       Values the user typed are left alone. */
    const _swRows = Array.from(card.querySelectorAll('.sets-body .set-row'));
    const _swRow = _swRows.find(r => r.classList.contains('set-active'));
    if (_swRow) {
      const _swIns = _swRow.querySelectorAll('.set-input');
      const _allPf = Array.from(_swIns).some(i => i.dataset.prefilled)
                  && Array.from(_swIns).every(i => !i.value.trim() || i.dataset.prefilled);
      if (_allPf) {
        _swIns.forEach(i => { i.value = ''; i.classList.remove('set-input-prefill'); delete i.dataset.prefilled; _clearPrefillStyle(i); });
        _prefillSetRow(_swRow, _swRows.indexOf(_swRow), name);
        _updateLogBtnState(_swRow);
        updateExIntensity(card.id);
      }
    }
    _updateRestRec(card.id);
    _swapNoteRefresh(card);
    persistActiveWorkout();
    const _tgt = parseFloat(card.dataset.plannedReps) || 0;
    showToast('Swapped to ' + name + (_tgt > 0 ? ' · target ' + _tgt + (getExMeta(name).tb ? ' s' : ' reps') : ''));
  }

  // === JOURNEY PROGRESS DURING THE WORKOUT (item 65) ===
  /* Same rule as at finish (all planned sets logged, reps total ≥ 80 % of planned),
     shown live on each journey exercise and as a warning on the Finish sheet, so a
     forgotten set is noticed before the session silently doesn't count. */
  function _journeyCardStatus(card) {
    const plannedSets = Math.max(1, parseInt(card.dataset.plannedSets) || 1);
    const plannedReps = parseFloat(card.dataset.plannedReps) || 0;
    let sets = 0, total = 0;
    card.querySelectorAll('.sets-body .set-row.set-done').forEach(row => {
      const reps = parseFloat(row.dataset.confirmedReps) || 0;
      if (reps > 0) { sets++; total += reps; }
    });
    const needed = Math.ceil(plannedSets * plannedReps * 0.8 - 1e-9);
    return { sets, plannedSets, total, needed, ok: sets >= plannedSets && total >= needed };
  }
  function _updateJourneyProgress(card) {
    if (!card || !card.dataset.journeyKey) return;
    const tag = card.querySelector('.ex-journey-tag');
    if (!tag) return;
    let el = card.querySelector('.ex-journey-status');
    if (!el) {
      el = document.createElement('div');
      el.className = 'ex-journey-status';
      tag.insertAdjacentElement('afterend', el);
    }
    const st = _journeyCardStatus(card);
    el.classList.toggle('ok', st.ok);
    if (st.ok) el.textContent = '✓ Journey target reached';
    else if (st.sets < st.plannedSets) el.textContent = `${st.sets} of ${st.plannedSets} sets done for the journey`;
    else el.textContent = `Reps ${st.total} of ${st.needed} needed for the journey`;
  }
  function _journeyFinishWarning() {
    const box = document.getElementById('ws-journey-warning');
    if (!box) return;
    /* same source and matching as _checkJourneySessionsOnFinish, so an exercise removed from the workout is listed too */
    const cards = [...document.querySelectorAll('#exercise-list .exercise-card')];
    const open = [];
    _workoutJourneyAdds.forEach(rec => (rec.exercises || []).forEach(pe => {
      let sets = 0, total = 0;
      cards.filter(c => c.dataset.journeyKey === rec.key &&
        ((c.dataset.plannedName || c.querySelector('.exercise-head input')?.value.trim()) === pe.name))
        .forEach(c => c.querySelectorAll('.sets-body .set-row.set-done').forEach(row => {
          const reps = parseFloat(row.dataset.confirmedReps) || 0;
          if (reps > 0) { sets++; total += reps; }
        }));
      const needed = Math.ceil(pe.plannedSets * pe.plannedReps * JOURNEY_COMPLETION_THRESHOLD - 1e-9);
      if (sets < pe.plannedSets || total < needed) open.push({ name: pe.name, st: { sets, plannedSets: pe.plannedSets, total, needed } });
    }));
    if (!open.length) { box.style.display = 'none'; box.textContent = ''; return; }
    box.style.display = '';
    box.textContent = '';
    const head = document.createElement('div');
    head.className = 'ws-jw-head';
    head.textContent = '⚠️ The journey session will not count yet';
    box.appendChild(head);
    open.forEach(x => {
      const line = document.createElement('div');
      line.className = 'ws-jw-line';
      line.textContent = x.st.sets < x.st.plannedSets
        ? `${x.name}: ${x.st.sets} of ${x.st.plannedSets} sets`
        : `${x.name}: ${x.st.total} of ${x.st.needed} reps`;
      box.appendChild(line);
    });
  }

  // === JOURNEY SESSION INTEGRATION ===
  const JOURNEY_COMPLETION_THRESHOLD = 0.8;
  /* Result of the journey sessions of the workout just finished, shown on the post-workout summary:
     [{ name, wi, si, ok, issues: [{ name, sets, plannedSets, total, needed }] }] */
  let _pwJourneyReport = [];
  function _checkJourneySessionsOnFinish() {
    _pwJourneyReport = [];
    if (!_workoutJourneyAdds.length) return;
    const cards = Array.from(document.querySelectorAll('#exercise-list .exercise-card'));
    _workoutJourneyAdds.forEach(rec => {
      let unfinished = 0;
      const issues = [];
      rec.exercises.forEach(pe => {
        const matching = cards.filter(c => c.dataset.journeyKey === rec.key &&
          ((c.dataset.plannedName || c.querySelector('.exercise-head input')?.value.trim()) === pe.name));
        let sets = 0, total = 0;
        matching.forEach(c => c.querySelectorAll('.sets-body .set-row.set-done').forEach(row => {
          const reps = parseFloat(row.dataset.confirmedReps) || 0;
          if (reps > 0) { sets++; total += reps; }
        }));
        const needed = Math.ceil(pe.plannedSets * pe.plannedReps * JOURNEY_COMPLETION_THRESHOLD - 1e-9);
        if (sets < pe.plannedSets || total < needed) { unfinished++; issues.push({ name: pe.name, sets, plannedSets: pe.plannedSets, total, needed }); }
      });
      _pwJourneyReport.push({ name: rec.journeyName || 'Journey', wi: rec.wi, si: rec.si, ok: unfinished === 0, issues });
      if (unfinished === 0) {
        const j = _journeys.find(x => x.id === rec.journeyId);
        if (j) {
          j.completedSessions = j.completedSessions || [];
          const token = rec.wi + '-' + rec.si;
          if (!j.completedSessions.includes(token)) {
            j.completedSessions.push(token);
            if (typeof addXP === 'function') addXP(XP_RULES.journeySession, 'journey_session');
          }
          j.completedDates = j.completedDates || {};
          j.completedDates[token] = new Date().toISOString();
          if (workouts[0] && workouts[0].duration > 0) { j.completedDurations = j.completedDurations || {}; j.completedDurations[token] = workouts[0].duration; }
        }
      }
    });
    _persistJourneys();
    _workoutJourneyAdds = [];
    /* the post-workout summary shows the result (see POST-WORKOUT JOURNEY RESULT), so no toast here */
  }

  function _beginJourneyWorkout(journeyId, wi, si, planName, normEx) {
    const go = () => {
      _activeJourneyRef = { id: journeyId, w: wi, s: si };
      _closeJourneySession();
      _closeJourneyDetail();
      _startWorkoutFromExercises(planName, normEx);
    };
    if (_journeyWarmupNext) {   /* warm-up was on in the + sheet: do it first, then start the session */
      _journeyWarmupNext = false;
      _closeJourneySession();
      _closeJourneyDetail();
      startWithWarmup(null, go);
      return;
    }
    go();
  }

  function _startWorkoutFromExercises(planName, normEx) {
    _workoutJourneyAdds = [];
    exerciseCount  = 0;
    _workoutActive = true;
    _sessionRestEnabled = null;
    _killerRoutine = [];
    _killerResults = [];
    _killerStep    = 0;
    _wscHideAll();
    document.getElementById('exercise-list').innerHTML = '';
    document.getElementById('timer').textContent = '00:00';
    startTimer();
    showWorkoutScreen();
    activePlanData = { planName, exercises: normEx, nextIndex: normEx.length };
    const _startJ = _activeJourneyRef ? _journeys.find(x => x.id === _activeJourneyRef.id) : null;
    const _startSess = (_startJ && _activeJourneyRef) ? ((_startJ.weeks || [])[_activeJourneyRef.w] || {}).sessions?.[_activeJourneyRef.s] : null;
    normEx.forEach((ex, i) => {
      const planned = _startSess ? ((_startSess.exercises || [])[i] || {}) : null;
      createExCard(ex.name, false, ex.sets, _startJ ? {
        journeyTag: _startJ.name,
        journeyKey: _activeJourneyRef.id + '-' + _activeJourneyRef.w + '-' + _activeJourneyRef.s,
        plannedSets: ex.sets,
        plannedReps: parseFloat(planned && planned.reps) || 0,
        plannedName: ex.name
      } : {});
    });
    _exCurrentIdx = 0;
    _exNavUpdate();
    updatePlanBanner();
    persistActiveWorkout();
  }

  /* The workout was started from a journey session (_activeJourneyRef): count it only when every planned
     set is logged with at least JOURNEY_COMPLETION_THRESHOLD of the planned reps; otherwise add the
     reasons to the post-workout report instead of awarding the session and its XP. */
  function _finishActiveJourneySession() {
    const ref = _activeJourneyRef; _activeJourneyRef = null;
    if (!ref) return;
    const key = ref.id + '-' + ref.w + '-' + ref.s;
    const cards = Array.from(document.querySelectorAll('#exercise-list .exercise-card')).filter(c => c.dataset.journeyKey === key);
    const issues = [];
    cards.forEach(c => {
      const name = c.querySelector('.exercise-head input')?.value.trim() || 'Exercise';
      const plannedSets = Math.max(1, parseInt(c.dataset.plannedSets) || 1), plannedReps = parseFloat(c.dataset.plannedReps) || 0;
      let sets = 0, total = 0;
      c.querySelectorAll('.sets-body .set-row.set-done').forEach(row => {
        const reps = parseFloat(row.dataset.confirmedReps) || 0;
        if (reps > 0) { sets++; total += reps; }
      });
      const needed = Math.ceil(plannedSets * plannedReps * JOURNEY_COMPLETION_THRESHOLD - 1e-9);
      if (sets < plannedSets || total < needed) issues.push({ name, sets, plannedSets, total, needed });
    });
    const j = _journeys.find(x => x.id === ref.id);
    const ok = issues.length === 0 && cards.length > 0;
    _pwJourneyReport.push({ name: j ? j.name : 'Journey', wi: ref.w, si: ref.s, ok, issues });
    if (ok) _markJourneySessionComplete(ref);
  }

  function _markJourneySessionComplete(ref) {
    const j = _journeys.find(x => x.id === ref.id);
    if (!j) return;
    j.completedSessions = j.completedSessions || [];
    const token = ref.w + '-' + ref.s;
    if (workouts[0] && workouts[0].duration > 0) { j.completedDurations = j.completedDurations || {}; j.completedDurations[token] = workouts[0].duration; _persistJourneys(); }
    if (!j.completedSessions.includes(token)) {
      j.completedSessions.push(token);
      /* week planner (item 70) needs the day it was done */
      j.completedDates = j.completedDates || {};
      j.completedDates[token] = new Date().toISOString();
      _persistJourneys();
      if (typeof addXP === 'function') addXP(XP_RULES.journeySession, 'journey_session');
    }
  }

  function startWorkoutFromPlan(planId) {
    const plan = plans.find(p => p.id === planId);
    if (!plan || !plan.exercises.length) return;

    _activeJourneyRef = null;
    _workoutJourneyAdds = [];
    exerciseCount  = 0;
    _workoutActive = true;
    _sessionRestEnabled = null;
    _killerRoutine = [];
    _killerResults = [];
    _killerStep    = 0;
    _wscHideAll();
    document.getElementById('exercise-list').innerHTML = '';
    document.getElementById('timer').textContent = '00:00';
    startTimer();

    showWorkoutScreen();

    const normEx = plan.exercises.map(_normPlanEx);
    activePlanData = { planName: plan.name, exercises: normEx, nextIndex: normEx.length };
    normEx.forEach(ex => createExCard(ex.name, false, ex.sets));
    updatePlanBanner();
    _showPlanPrestart(plan);
    persistActiveWorkout();
  }

  function updatePlanBanner() {
    const banner = document.getElementById('plan-banner');
    if (!banner) return;
    banner.style.display = 'none';  /* banner removed — per-exercise journey tags replace it */
  }

  function _showPlanPrestart(plan) {
    const el = document.getElementById('plan-prestart');
    if (!el) return;

    const fmtDur = s => { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m` : '<1m'; };
    const fmtInt = n => n >= 10000 ? `${Math.round(n / 1000)}k` : n.toLocaleString();
    const fmtDate = iso => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

    const last = workouts.find(w => w.planName === plan.name);

    /* Last session stats */
    let lastSessionHtml = '';
    if (last) {
      const totalIntensity = (last.exercises || []).reduce((sum, ex) =>
        sum + (ex.sets || []).reduce((s2, set) => {
          const v = calcSetIntensity(ex.name, set.reps, set.kg, last.date);
          return s2 + (isFinite(v) ? v : 0);
        }, 0), 0);
      lastSessionHtml = `
        <div class="pps-section-label">Last Session</div>
        <div class="pps-card">
          <div class="pps-stat-row"><span class="pps-stat-label">Last trained</span><span class="pps-stat-val">${fmtDate(last.date)}</span></div>
          <div class="pps-stat-row"><span class="pps-stat-label">Duration</span><span class="pps-stat-val">${fmtDur(last.duration || 0)}</span></div>
          <div class="pps-stat-row"><span class="pps-stat-label">Intensity ⚡</span><span class="pps-stat-val">${totalIntensity > 0 ? fmtInt(totalIntensity) : '—'}</span></div>
        </div>`;
    } else {
      lastSessionHtml = `
        <div class="pps-card"><div class="pps-first-time">First time with this plan — let's go! 💪</div></div>`;
    }

    /* Plan exercise list (from plan definition, not last session) */
    const normEx = plan.exercises.map(_normPlanEx);
    const exRows = normEx.map(ex =>
      `<div class="pps-ex-row">
        <span class="pps-ex-name">${ex.name}</span>
        <span class="pps-ex-sets">${ex.sets} set${ex.sets !== 1 ? 's' : ''}</span>
      </div>`
    ).join('');

    el.innerHTML = `
      <div class="pps-scroll">
        <div class="pps-header">
          <div class="pps-header-text">
            <div class="pps-plan-name">${plan.name}</div>
            <div class="pps-subtitle">Training Plan</div>
          </div>
        </div>
        ${lastSessionHtml}
        <div class="pps-section-label">Exercises</div>
        <div class="pps-card">
          <div class="pps-ex-list">${exRows}</div>
        </div>
      </div>
      <div class="pps-footer">
        <button class="pps-cancel-btn" onclick="_cancelPlanPrestart()">Cancel</button>
        <button class="pps-start-btn" onclick="_dismissPlanPrestart()">Start</button>
      </div>`;

    el.classList.add('open');
    const bar = document.getElementById('workout-bottom-bar');
    if (bar) bar.style.setProperty('display', 'none', 'important');
  }

  function _dismissPlanPrestart() {
    const el = document.getElementById('plan-prestart');
    if (el) el.classList.remove('open');
    const bar = document.getElementById('workout-bottom-bar');
    if (bar) bar.style.removeProperty('display');
    _exCurrentIdx = 0;
    _exNavUpdate();
  }

  function _cancelPlanPrestart() {
    document.getElementById('plan-prestart')?.classList.remove('open');
    const bar = document.getElementById('workout-bottom-bar');
    if (bar) bar.style.removeProperty('display');
    _doDiscardWorkout();
  }

  function _getStrengthTimes() {
    try { return JSON.parse(localStorage.getItem('warmupStrengthTimes') || '[]'); }
    catch { return []; }
  }

  function _saveStrengthTime(secs) {
    const arr = _getStrengthTimes();
    arr.push({ date: new Date().toISOString(), secs });
    localStorage.setItem('warmupStrengthTimes', JSON.stringify(arr.slice(-16)));
  }

  function _getLinkedStrengthTimes() {
    return workouts
      .filter(w => w && w.warmup && typeof w.warmup.elapsed === 'number' && w.warmup.elapsed > 0)
      .map(w => ({ date: w.date, secs: w.warmup.elapsed }))
      .reverse();
  }

  // === WARMUP ===
  /* afterWarmup (optional): runs instead of starting a plan/blank workout once the warm-up is done or skipped */
  let _warmupPostStart = null;
  function startWithWarmup(planId, afterWarmup) {
    closeStartChoice();
    _warmupPostPlanId = planId;
    _warmupPostStart = typeof afterWarmup === 'function' ? afterWarmup : null;
    _warmupStrStart = null;

    const genOn = _getWarmupGeneralEnabled() && WARMUP_GENERAL_LIVE.length > 0;
    const strOn = _getWarmupStrengthEnabled();

    /* Both phases disabled — skip warmup entirely */
    if (!genOn && !strOn) {
      if (_warmupPostStart) { const f = _warmupPostStart; _warmupPostStart = null; f(); return; }
      if (planId !== null) startWorkoutFromPlan(planId);
      else startBlankWorkout();
      return;
    }

    document.getElementById('warmup-overlay').classList.add('open');

    if (genOn) {
      _warmupPhase = 'general';
      _warmupIdx   = 0;
      document.getElementById('warmup-nav-title').textContent = 'General Warm-up';
      _warmupRenderGeneral();
    } else {
      /* General disabled — jump straight to strength */
      _warmupPhase = 'strength';
      _warmupIdx   = 0;
      document.getElementById('warmup-nav-title').textContent = 'Strength Warm-up';
      _warmupRenderStrengthIntro();
    }
  }

  function warmupSkip() {
    _warmupCleanup();
    _warmupShowPostChoice();
  }

  function _warmupCleanup() {
    clearInterval(_warmupTimer);
    _warmupTimer = null;
    window.speechSynthesis?.cancel();
  }

  function _warmupShowPostChoice() {
    document.getElementById('warmup-overlay').classList.remove('open');
    _warmupAudioMix(false);   /* warm-up over: normal audio mode again */
    if (_warmupPostStart) { const f = _warmupPostStart; _warmupPostStart = null; f(); return; }
    if (_warmupPostPlanId !== null) {
      startWorkoutFromPlan(_warmupPostPlanId);
    } else {
      startBlankWorkout();
    }
  }

  function _warmupRenderGeneral() {
    const strOn = _getWarmupStrengthEnabled();
    if (_warmupIdx >= WARMUP_GENERAL_LIVE.length) {
      if (strOn) {
        _warmupPhase = 'strength';
        _warmupIdx   = 0;
        document.getElementById('warmup-nav-title').textContent = 'Strength Warm-up';
        document.getElementById('warmup-body').innerHTML =
          `<div class="warmup-move-name" style="margin-top:2.5rem">🎉 General warmup done!</div>
           <div class="warmup-move-sub" style="margin-top:.625rem">Preparing strength sequence…</div>`;
        _warmupSpeak("General warmup done — amazing work! Now let's hit the strength sequence!");
        setTimeout(_warmupRenderStrengthIntro, 3500);
      } else {
        /* Strength disabled — finish after general */
        _warmupCleanup();
        _warmupShowPostChoice();
      }
      return;
    }

    const step = WARMUP_GENERAL_LIVE[_warmupIdx];
    const totalSteps = WARMUP_GENERAL_LIVE.length;
    const dotsHTML = WARMUP_GENERAL_LIVE.map((_, i) =>
      `<div class="warmup-dot ${i < _warmupIdx ? 'done' : i === _warmupIdx ? 'active' : ''}"></div>`
    ).join('');

    document.getElementById('warmup-body').innerHTML = `
      <div class="warmup-phase-label">General Warm-up — Step ${_warmupIdx + 1} of ${totalSteps}</div>
      <div class="warmup-move-name">${step.name}</div>
      <div class="warmup-move-sub">${step.hint}</div>
      <div class="warmup-ring-wrap">
        <svg viewBox="0 0 120 120" width="144" height="144">
          <circle class="warmup-ring-track" cx="60" cy="60" r="${RING_R}"/>
          <circle class="warmup-ring-fill" id="wu-ring" cx="60" cy="60" r="${RING_R}"
            stroke-dasharray="${RING_C}" stroke-dashoffset="0"/>
        </svg>
        <div class="warmup-ring-time" id="wu-secs">${step.secs}</div>
      </div>
      <div class="warmup-dots">${dotsHTML}</div>
      <button class="warmup-next-btn" onclick="_warmupAdvanceGeneral()">Next →</button>`;

    _warmupSpeak(step.cue);
    _warmupStartCountdown(step.secs, () => _warmupAdvanceGeneral());
  }

  function _warmupStartCountdown(secs, onDone) {
    clearInterval(_warmupTimer);
    _warmupSecsLeft = secs;
    _warmupUpdateRing(secs, secs);
    _warmupTimer = setInterval(() => {
      _warmupSecsLeft--;
      _warmupUpdateRing(_warmupSecsLeft, secs);
      const el = document.getElementById('wu-secs');
      if (el) el.textContent = _warmupSecsLeft;
      if (_warmupSecsLeft <= 0) {
        clearInterval(_warmupTimer);
        _warmupTimer = null;
        onDone();
      }
    }, 1000);
  }

  function _warmupUpdateRing(remaining, total) {
    const ring = document.getElementById('wu-ring');
    if (!ring) return;
    ring.style.strokeDashoffset = RING_C * (1 - remaining / total);
  }

  function _warmupAdvanceGeneral() {
    // Disable the button immediately to block any second tap or countdown race
    const btn = document.querySelector('#warmup-body .warmup-next-btn');
    if (btn) btn.disabled = true;
    _warmupCleanup();
    _warmupIdx++;
    _warmupRenderGeneral();
  }

  function _warmupRenderStrengthIntro() {
    const seqHTML = WARMUP_STRENGTH.map(s =>
      `<span style="font-size:.875rem;color:var(--label)">${s.reps} ${s.name}</span>`
    ).join('<span style="color:var(--tertiary);margin:0 .25rem">→</span>');

    document.getElementById('warmup-body').innerHTML = `
      <div class="warmup-phase-label">Strength Warm-up</div>
      <div class="warmup-move-name" style="margin-bottom:.75rem">Ready?</div>
      <div style="font-size:.875rem;color:var(--tertiary);margin-bottom:1.25rem;line-height:1.5;text-align:center">
        Complete the full sequence back-to-back.<br>No rest between exercises.<br>Press Start when you're set.
      </div>
      <div style="background:var(--card);border-radius:var(--radius-card);box-shadow:var(--shadow);padding:.875rem 1rem;width:100%;margin-bottom:1.5rem;display:flex;flex-wrap:wrap;gap:.375rem;justify-content:center">
        ${seqHTML}
      </div>
      <button class="warmup-next-btn" onclick="_warmupStrengthStart()">Start →</button>
      <button onclick="_warmupSkipStrength()"
        style="margin-top:.75rem;background:none;border:none;color:var(--tertiary);
               font-size:.875rem;cursor:pointer;font-family:inherit;padding:.375rem .5rem">
        Skip strength warmup
      </button>`;
  }

  function _warmupSkipStrength() {
    _warmupCleanup();
    _completedWarmup = { elapsed: null, routine: [], generalOnly: true };
    _warmupShowPostChoice();
  }

  function _warmupStrengthStart() {
    _warmupStrStart = Date.now();
    _warmupSpeak("Here we go — full sequence, no stopping! Let's crush it!");
    _warmupRenderStrengthRunning();
  }

  function _warmupRenderStrengthRunning() {
    const seqHTML = WARMUP_STRENGTH.map((s, i) => {
      const cls = i % 2 === 0 ? 'color:var(--blue)' : 'color:var(--label)';
      return `<div style="font-size:.9375rem;${cls};padding:.25rem 0">${s.reps}× ${s.name}</div>`;
    }).join('');

    document.getElementById('warmup-body').innerHTML = `
      <div class="warmup-phase-label">Go! Back-to-back, no rest</div>
      <div style="background:var(--card);border-radius:var(--radius-card);box-shadow:var(--shadow);padding:.875rem 1rem;width:100%;margin-bottom:1.5rem;text-align:left">
        ${seqHTML}
      </div>
      <div style="font-size:.8125rem;color:var(--tertiary);margin-bottom:1.5rem">Timer running…</div>
      <button class="warmup-next-btn green" onclick="_warmupStrengthFinish()">✓ Finished!</button>`;
  }

  function _warmupStrengthFinish() {
    const elapsed = Math.round((Date.now() - _warmupStrStart) / 1000);
    _saveStrengthTime(elapsed);
    _completedWarmup = {
      elapsed,
      routine: WARMUP_STRENGTH.map(s => ({ name: s.name, reps: s.reps })),
    };
    _warmupRenderComplete(elapsed);
    _warmupSpeak("Incredible — strength warmup done! You are absolutely ready to train!");
  }

  function _warmupRenderComplete(elapsedSecs) {
    /* Only compare against warmups from workouts still in History. The current
       workout hasn't been saved yet, so these are purely past sessions. */
    const past   = _getLinkedStrengthTimes().slice(-15).filter(t => t.secs > 0); /* last 15, exclude zero-duration entries */
    let compareHTML = '';
    if (past.length >= 1) {
      const avg   = Math.round(past.reduce((a, t) => a + t.secs, 0) / past.length);
      const diff  = avg - elapsedSecs;
      const fmtT  = s => `${Math.floor(s/60) > 0 ? Math.floor(s/60) + 'm ' : ''}${s%60}s`;
      if (diff > 0) {
        compareHTML = `<div class="warmup-move-sub" style="color:var(--green)">⚡ ${diff}s faster than your average of ${fmtT(avg)}!</div>`;
      } else if (diff < 0) {
        compareHTML = `<div class="warmup-move-sub">Your average is ${fmtT(avg)} — ${Math.abs(diff)}s off today, you'll get it!</div>`;
      } else {
        compareHTML = `<div class="warmup-move-sub">Right on your average of ${fmtT(avg)} — consistent!</div>`;
      }
    } else {
      compareHTML = `<div class="warmup-move-sub" style="color:var(--tertiary)">First time recorded — this is your benchmark!</div>`;
    }

    const fmtElapsed = elapsedSecs != null
      ? `<div class="warmup-rep-count" style="font-size:2.5rem;margin-bottom:.25rem">${Math.floor(elapsedSecs/60) > 0 ? Math.floor(elapsedSecs/60)+'m ' : ''}${elapsedSecs%60}s</div>
         <div class="warmup-rep-label" style="margin-bottom:.5rem">Strength sequence time</div>
         ${compareHTML}`
      : '';

    document.getElementById('warmup-body').innerHTML = `
      <div class="warmup-phase-label">All done 🎉</div>
      <div class="warmup-move-name" style="margin-bottom:.5rem">Warm-up Complete!</div>
      ${fmtElapsed}
      <button class="warmup-next-btn green" onclick="_warmupShowPostChoice()" style="margin-top:1.5rem">
        Start Workout →
      </button>`;
  }

  function _pickVoice() {
    if (_duckVoice) return _duckVoice;
    const voices = window.speechSynthesis?.getVoices() || [];
    const en = voices.filter(v => v.lang && v.lang.startsWith('en'));
    const byPriority = [
      en.find(v => /Natural|Enhanced/i.test(v.name)),
      en.find(v => v.name === 'Samantha (Enhanced)'),
      en.find(v => v.lang === 'en-US' && !v.localService),
      en.find(v => v.lang === 'en-US'),
      en[0],
    ].filter(Boolean);
    _duckVoice = byPriority[0] || null;
    return _duckVoice;
  }

  // === WARM-UP SPEECH AUDIO MODE ===
  /* Experiment for item 30: instead of changing the audio session for every cue (which stopped the
     music), set the mixable "ambient" mode once when the warm-up starts and leave it until the
     warm-up closes. No silent audio and no context closing per cue, so there is no session churn. */
  function _warmupAudioMix(on) {
    try { if (navigator.audioSession) navigator.audioSession.type = on ? 'ambient' : 'auto'; } catch (e) {}
  }

  function _warmupSpeak(text) {
    if (!window.speechSynthesis) return;
    _warmupAudioMix(true);
    window.speechSynthesis.cancel();
    const utt = new SpeechSynthesisUtterance(text);
    const voice = _pickVoice();
    if (voice) utt.voice = voice;
    utt.rate   = 0.88;
    utt.pitch  = 1.0;
    utt.volume = 1.0;
    window.speechSynthesis.speak(utt);
  }

  function wuStrToggleChanged(checked) {
    _setWarmupStrengthEnabled(checked);
  }
