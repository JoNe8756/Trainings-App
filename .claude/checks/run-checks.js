#!/usr/bin/env node
/* Repeatable safety checks for the Trainings App (no packages, run: node .claude/checks/run-checks.js).
   1. every JS file parses            4. XP levels, ranks and XP-loss rules behave
   2. index.html loads every JS file  5. story / notes / journal content has the right shape
   3. every localStorage key is mapped for export/sync (or transient) 6. journey import validation works
   Exit code 1 when a check FAILS; warnings (e.g. unmapped keys that fall back to "settings") do not fail. */
const fs = require('fs'), path = require('path'), cp = require('child_process');
const root = path.resolve(__dirname, '..', '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const fails = [], warns = [];
const ok = (cond, msg) => { if (!cond) fails.push(msg); };
const section = (name) => console.log('\n== ' + name);

const jsFiles = fs.readdirSync(root).filter(f => f.endsWith('.js'));

/* 1. syntax */
section('1. JS syntax');
jsFiles.forEach(f => {
  const r = cp.spawnSync(process.execPath, ['--check', path.join(root, f)], { encoding: 'utf8' });
  ok(r.status === 0, 'Syntax error in ' + f + ': ' + (r.stderr || '').split('\n')[0]);
});
console.log(jsFiles.length + ' files checked');

/* 2. index.html loads every JS file, and every script tag points at a file */
section('2. Script tags');
const html = read('index.html');
const tags = [...html.matchAll(/<script[^>]+src="([^"?]+)[^"]*"/g)].map(m => m[1]).filter(s => !/^https?:/.test(s));
tags.forEach(t => ok(fs.existsSync(path.join(root, t)), 'index.html loads missing file ' + t));
jsFiles.filter(f => f !== 'sw.js' && !tags.includes(f)).forEach(f => warns.push(f + ' is not loaded by index.html (ok only if it is a worker or test file)'));
console.log(tags.length + ' script tags');

/* 3. localStorage keys mapped for export / sync */
section('3. Storage keys');
const settings = read('settings.js');
let cats = [];
try { cats = new Function('return ' + settings.match(/const EXPORT_CATEGORIES = (\[[\s\S]*?\n  \]);/)[1])(); } catch (e) { fails.push('Could not read EXPORT_CATEGORIES from settings.js'); }
let transient = new Set();
try { transient = new Set(new Function('return ' + settings.match(/const _TRANSIENT_KEYS = new Set\((\[[\s\S]*?\])\)/)[1])()); } catch (e) { fails.push('Could not read _TRANSIENT_KEYS from settings.js'); }
const mapped = k => cats.some(c => c.keys.includes(k) || c.prefixes.some(p => k.startsWith(p))) || transient.has(k) || k.startsWith('sb-') || k === 'geminiApiKey';
const used = new Set();
[...jsFiles.map(f => read(f)), html].forEach(src => {
  for (const m of src.matchAll(/localStorage\.(?:getItem|setItem|removeItem)\(\s*['"]([A-Za-z0-9_:\-]+)['"]/g)) used.add(m[1]);
});
const unmapped = [...used].filter(k => !mapped(k)).sort();
if (unmapped.length) warns.push('Keys not mapped in EXPORT_CATEGORIES or _TRANSIENT_KEYS (they fall back to the "settings" category, check each is intended): ' + unmapped.join(', '));
const required = ['plansArchive', 'journeysArchive', 'plantLog', 'plantName', 'plantType', 'xpData', 'badgeData', 'trainingJourneys', 'plans', 'workouts'];
required.forEach(k => ok(cats.some(c => c.keys.includes(k)), 'Key "' + k + '" must be listed in EXPORT_CATEGORIES'));
console.log(used.size + ' keys used, ' + unmapped.length + ' unmapped');

/* helpers to pull pieces of source into a sandbox */
const slice = (src, a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i + 1); if (i < 0 || j < 0) throw new Error('marker not found: ' + a + ' / ' + b); return src.slice(i, j); };

/* 4. XP levels, ranks, XP loss */
section('4. XP levels, ranks, XP loss');
try {
  const app = read('app.js'), xp = read('xp.js');
  const code = 'const XP_LEVEL_CAP = 100;\n' +
    slice(app, '  const _XP_THRESHOLDS = (function', '  /* Running XP total per source') +
    slice(app, '  function _levelForXP(xp)', '  // === XP DECAY ===') +
    slice(app, '  const _XP_RANK_NAMES', '  const XP_DECAY_RATE') + '  const XP_DECAY_RATE = 0.10;\n' +
    slice(app, '  function _xpRankStartLevel', '  let _xpDecayStamp') +
    slice(app, '  function _xpLevelLabel', '  /* The single entry point') +
    '\nreturn { T: _XP_THRESHOLDS, L: _levelForXP, N: _XP_RANK_NAMES, S: _XP_RANK_STARTS, label: _xpLevelLabel, loss: _xpDecayLoss };';
  const m = new Function(code)();
  ok(m.T[1] === 0 && m.T[2] > 0, 'Level 1 must need 0 XP and level 2 more than 0');
  ok(m.T.slice(2).every((v, i) => v > m.T[i + 1] || i === 0), 'XP thresholds must strictly increase');
  ok(m.T.length === 101, 'Expected thresholds for levels 1-100');
  ok(Math.abs(m.T[96] - 300000) < 5000, 'Level 96 (last rank) should start near 300,000 XP, got ' + m.T[96]);
  ok(m.N.length === 20 && m.S.length === 20 && m.S[19] === 96, 'Expected 20 ranks of 5 levels (last starts at 96)');
  ok(new Set(m.N).size === 20, 'Rank names must be unique');
  ok(m.label(1) === m.N[0] && m.label(100) === m.N[19] && m.label(6) === m.N[1], 'Rank labels must follow 5-level steps');
  /* XP loss: never negative, none without idle weeks, never below the start of the current rank, grows with weeks */
  for (let lvl = 1; lvl <= 100; lvl += 3) {
    const eff = m.T[lvl] + 40;
    ok(m.loss(eff, 0) === 0, 'No idle weeks must cost nothing (level ' + lvl + ')');
    let prev = 0;
    for (const w of [1, 2, 5, 30]) {
      const l = m.loss(eff, w);
      ok(l >= prev && l >= 0, 'XP loss must not shrink with more idle weeks (level ' + lvl + ')');
      const floorXP = m.T[m.S.filter(s => s <= lvl).pop()];
      ok(eff - l >= floorXP - 1e-9, 'XP loss must not drop below the current rank start (level ' + lvl + ')');
      prev = l;
    }
  }
  /* plant growth over levels 1-40 */
  const pg = new Function('XP_LEVEL_CAP', slice(xp, '  const _XP_PLANT_STAGES', '  // === PLANT WATER ===') + '\nreturn { g: _xpPlantGrowth };')(100);
  const g = L => pg.g({ level: L, currentLevelXP: 0, xpForNextLevel: 100, isMaxLevel: L === 100 });
  ok(g(1) === 0 && g(40) === 1 && g(100) === 1, 'Plant growth must run from 0 (level 1) to 1 (level 40 and up)');
  ok([...Array(39).keys()].every(i => g(i + 2) >= g(i + 1)), 'Plant growth must never shrink with the level');
  console.log('thresholds, ranks, XP loss and plant growth OK');
} catch (e) { fails.push('XP check could not run: ' + e.message); }

/* 5. content shape */
section('5. Story and notes content');
try {
  const xp = read('xp.js');
  const arr = (name) => new Function('return ' + xp.match(new RegExp('const ' + name + ' = (\\[[\\s\\S]*?\\n  \\]);'))[1])();
  const obj = (name) => new Function('return ' + xp.match(new RegExp('const ' + name + ' = (\\{[\\s\\S]*?\\n  \\});'))[1])();
  const story = arr('_XP_PLANT_STORY'), beats = arr('_XP_PLANT_BEATS'), lvlNotes = arr('_XP_LEVEL_NOTES'), forest = arr('_XP_FOREST_NOTES');
  const trees = obj('_XP_NATURE_NOTES');
  ok(story.length === 20 && story.every(s => s.length === 2 && s[0] && s[1]), 'Story needs 20 chapters with title and text');
  ok(beats.length === 50, 'Expected 50 level beats, got ' + beats.length);
  ok(lvlNotes.length === 100 && lvlNotes.every(Boolean), 'Expected 100 level notes');
  ok(forest.length === 12, 'Expected 12 forest notes');
  ok(Object.keys(trees).length === 5 && Object.values(trees).every(a => a.length === 8 && a.every(Boolean)), 'Each of the 5 trees needs 8 chapter notes');
  const sn = new Function('return ' + xp.match(/const _XP_PLANT_SNIPPETS = (\[[\s\S]*?\n  \]);/)[1])();
  ok(sn.length === 7, 'Expected 7 snippet pools');
  const all = [...story.map(s => s[1]), ...beats, ...lvlNotes, ...forest, ...Object.values(trees).flat(), ...sn.flat()];
  all.forEach(t => ok(typeof t === 'string' && t.trim().length > 10 && t.length < 400, 'Text with odd length: ' + String(t).slice(0, 40)));
  ok(new Set(lvlNotes).size >= 95, 'Level notes should be (almost) all different');
  console.log(all.length + ' texts checked');
} catch (e) { warns.push('Content check skipped: ' + e.message); }

/* 6. journey import validation */
section('6. Journey import');
try {
  const jx = read('journey-exchange.js');
  const stubs = {
    _journeyInputs: { goal: 'Test goal' }, _jWeeks: () => 2, _jDays: () => 2, _jDuration: () => 45, _buildJourneyPrompt: () => '',
    getExLib: () => ({ Push: ['Push-ups'], Pull: ['Pull-ups'], Core: [], Legs: [], 'Weighted/Gym': [], Cardio: [], Mobility: [] }),
    getExMeta: () => ({ diff: 5 }), EX_CATS: ['Push', 'Pull', 'Core', 'Legs', 'Weighted/Gym', 'Cardio', 'Mobility'],
    _ensureGoalExercise: () => {}, showToast: () => {}, _normFeasibility: f => (f && f.rating ? { rating: f.rating, message: '', suggestion: '' } : null)
  };
  const keys = Object.keys(stubs);
  const v = new Function(...keys, jx + '\nreturn jxValidate;')(...keys.map(k => stubs[k]));
  const good = '```json\n{"name":"A","weeks":[{"sessions":[{"exercises":[{"name":"pull-ups","sets":"3","reps":"5-8","rest":60,},{"name":"Dips","sets":3,"reps":8,"rest":60}]}]}]}\n```';
  const r = v(good);
  ok(r.ok && r.stats.weeks === 1 && r.journey.weeks[0].sessions[0].exercises[0].name === 'Pull-ups', 'A valid journey with small flaws must import and match library names');
  ok(r.warnings.some(w => /not in your library/.test(w)), 'Unknown exercises must give a warning');
  ok(!v('hello').ok && !v('{"weeks":[]}').ok && !v('{"weeks":[{"sessions":[]}]}').ok, 'Broken journeys must be rejected');
  console.log('import validation OK');
} catch (e) { fails.push('Journey import check could not run: ' + e.message); }

/* 7. journey feasibility field and archive keys */
section('7. Feasibility and archives');
try {
  const lib = read('library.js'), jx = read('journey-exchange.js');
  const code = slice(lib, '  function _normFeasibility(f)', '  const _FEAS_LABEL') +
    '  const _FEAS_LABEL = {realistic:"a",ambitious:"b",unlikely:"c"}, _FEAS_COLOR = {realistic:"#1",ambitious:"#2",unlikely:"#3"}, _esc = s => String(s);\n' +
    slice(lib, '  function _feasibilityCardHTML(f)', '  /* shown right after');
  const { n, card } = new Function(code + '\nreturn { n: _normFeasibility, card: _feasibilityCardHTML };')();
  ok(n(undefined) === null && n(null) === null && n('x') === null && n({}) === null && n({ rating: 'maybe' }) === null, 'Missing or invalid feasibility must normalise to null (old journeys, bad AI output)');
  ok(n({ rating: ' Ambitious ', message: 'm', suggestion: 's' }).rating === 'ambitious', 'Feasibility rating must be case/space tolerant');
  ok(n({ realistic: false, message: 'x' }).rating === 'unlikely', 'Legacy boolean feasibility must map to a rating');
  ok(n({ rating: 'unlikely', message: 'a'.repeat(900) }).message.length === 500, 'Feasibility message must be capped');
  ok(card(undefined) === '' && card(null) === '', 'Journeys saved before feasibility existed must render without an assessment card');
  /* both AI paths must store the normalised object, and import must keep it when saving */
  ok(/saved\.feasibility = _feas/.test(lib) && /saved\.feasibility = parsed\.feasibility/.test(jx) && /feasibility: typeof _normFeasibility/.test(jx), 'Journey generation and import must both store feasibility');
  /* archives must load safely when the key is missing or corrupt, and be listed in the right category */
  ['plansArchive', 'journeysArchive'].forEach(k => {
    const m = lib.match(new RegExp("JSON\\.parse\\(localStorage\\.getItem\\('" + k + "'\\)\\); return Array\\.isArray\\(a\\) \\? a : \\[\\]; \\} catch"));
    ok(!!m, k + ' must load as an empty list when missing or corrupt');
  });
  const catOf = k => (cats.find(c => c.keys.includes(k)) || {}).id;
  ok(catOf('plansArchive') === catOf('plans') && catOf('journeysArchive') === catOf('trainingJourneys'), 'Archives must sit in the same export category as the plans / journeys they came from');
  console.log('feasibility and archive checks OK');
} catch (e) { fails.push('Feasibility/archive check could not run: ' + e.message); }

section('8. In-progress workout snapshot (pf)');
try {
  const wk = read('workouts.js');
  const persist = slice(wk, '  function persistActiveWorkout()', '  function clearActiveWorkout()');
  const restore = slice(wk, '  function restoreActiveWorkout()', '    /* Rebuild state */') + slice(wk, '        /* a value that was still a grey suggestion', '        row.querySelectorAll(\'.set-input\').forEach(inp => {');
  const finish = slice(wk, '  function _doFinishWorkout()', '    // Killer Set: read from compact workout card');
  ok(/'activeWorkout'/.test(read('settings.js').slice(read('settings.js').indexOf('_TRANSIENT_KEYS = new Set'), read('settings.js').indexOf('_TRANSIENT_KEYS = new Set') + 200)), 'activeWorkout must stay a transient key (never exported or synced)');
  ok(!/\bpf\b/.test(finish), 'Finishing a workout must not copy the pf flag into saved history');
  ok(/dataset\.prefilled\) \? '' :/.test(finish) || /prefilled\) \? ''/.test(finish), 'Finish must save an unconfirmed grey suggestion as empty, never as a real value');
  ok(/pf:\s*\(!isDone/.test(persist), 'pf must only be written for unconfirmed sets');
  ok(/Array\.isArray\(setData\.pf\)/.test(restore) && /!setData\.done/.test(restore), 'Restore must tolerate snapshots without pf and only apply it to unconfirmed sets');
  console.log('snapshot pf checks OK');
} catch (e) { fails.push('Snapshot pf check could not run: ' + e.message); }

section('9. Rest stopwatch alert setting and swipe tip flag');
try {
  const wk = read('workouts.js'), st = read('settings.js');
  const code = slice(wk, '  function _getRestSwAlert()', '  function _setRestSwAlert') +
    slice(wk, '  function _setRestSwAlert', '  let _restBeepCtx') +
    slice(wk, '  function _swCheckAlert(secs)', '  function _swStop()');
  const run = (stored, secs, sw) => {
    const store = { restStopwatchAlert: stored }; const spoken = [];
    const f = new Function('localStorage', '_restBeep', '_sw', code + '\nreturn { get:_getRestSwAlert, set:_setRestSwAlert, check:_swCheckAlert, sw:()=>_sw };');
    const ls = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
    const api = f(ls, () => spoken.push('beep'), sw);
    return { api, store, spoken };
  };
  ['0', null, 'abc', '', '-5', 'NaN', '99999999', '{}'].forEach(v => {
    const r = run(v === null ? undefined : v, 0, null);
    if (v === null) delete r.store.restStopwatchAlert;
    ok(r.api.get() === 0, 'restStopwatchAlert ' + JSON.stringify(v) + ' must read as off (0)');
  });
  ok(run('90', 0, null).api.get() === 90 && run('90abc', 0, null).api.get() === 90, 'a valid number of seconds must be read');
  { const r = run('0', 0, null); r.api.set('abc'); ok(r.store.restStopwatchAlert === '0', 'setting garbage must store 0'); }
  ok(!/_warmupSpeak\(/.test(slice(wk, '  function _swCheckAlert(secs)', '  function _swStop()')), 'the rest alert must beep, not speak');
  { const sw = { alerted: false }; const r = run('60', 0, sw); r.api.check(59); r.api.check(60); r.api.check(61); ok(r.spoken.length === 1 && sw.alerted, 'alert must fire exactly once per rest'); }
  { const sw = { alerted: false }; const r = run('60', 0, sw); r.api.check(300); ok(r.spoken.length === 0 && sw.alerted, 'a stale alert (more than 5 s late) must stay silent'); }
  { const r = run('60', 0, null); r.api.check(61); ok(r.spoken.length === 0, 'no stopwatch means no alert'); }
  { const r = run('0', 0, { alerted: false }); r.api.check(500); ok(r.spoken.length === 0, 'alert off means silent'); }
  ok(/_sw = \{ interval: null, startedAt, exId[^}]*\}/.test(slice(wk, '  function _swRestore()', '  function logSet(')) && !/alerted/.test(slice(wk, '  function _swRestore()', '  function logSet(')), 'a restored stopwatch must be a fresh object without alerted state');
  ok(/function _swStart[\s\S]{0,80}_primeRestSpeech\(\)/.test(wk), '_swStart must unlock the alert sound');
  const cat = st.slice(st.indexOf('const EXPORT_CATEGORIES'), st.indexOf('/* Category id for a key'));
  const settingsCat = cat.slice(cat.indexOf("id: 'settings'"));
  ['restStopwatchAlert', 'setSwipeTipDone'].forEach(k => {
    ok(settingsCat.includes("'" + k + "'"), k + ' must be in the settings category of EXPORT_CATEGORIES');
  });
  console.log('rest alert and swipe tip checks OK');
} catch (e) { fails.push('Rest alert check could not run: ' + e.message); }

section('10. Rest stats: only breaks between sets (item 62)');
try {
  const wk = read('workouts.js'), ih = read('index.html');
  const buckets = slice(ih, '  const _REST_BUCKETS = [', '  /* ── Rest stats modal');
  const code = buckets + slice(wk, '  function _getRestPerfData(name)', '  function _calcOptimalRest(name)') +
    slice(wk, '  function _calcOptimalRestRec(name)', '  function _fmtRestRec') +
    slice(wk, '  function _restStatsPoints(name)', '  function _restStatsOpen(name)');
  const mk = stored => {
    const store = Object.assign({}, stored);
    const ls = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
    /* workouts holds old saved sets with restSecs: they must NOT be used any more */
    const wks = [{ exercises: [{ name: 'Bench', sets: [{ reps: 10, kg: 50, restSecs: 60 }, { reps: 10, kg: 50, restSecs: 60 }, { reps: 10, kg: 50, restSecs: 60 }] }] }];
    return new Function('localStorage', 'workouts', code + '\nreturn { rec:_calcOptimalRestRec, pts:_restStatsPoints };')(ls, wks);
  };
  const pt = (rest, reps, weight) => ({ rest, reps, weight });
  { const a = mk({}); ok(a.rec('Bench') === null && a.pts('Bench').length === 0, 'saved workouts (restSecs) must not feed the rest stats any more'); }
  { const a = mk({ 'restPerf:Bench': JSON.stringify([pt(60, 10, 50), pt(90, 10, 50)]) }); ok(a.pts('Bench').length === 2 && a.rec('Bench') !== null, 'two restPerf points must give a recommendation'); }
  ['not json', '{"a":1}', 'null', '5', '"x"', '[null, 3, "a", {}, {"rest":"abc","reps":5}, {"rest":-1,"reps":5}, {"rest":60}, {"rest":99999,"reps":5}, {"rest":60,"reps":0}]'].forEach(v => {
    let res; try { const a = mk({ 'restPerf:Bench': v }); res = [a.rec('Bench'), a.pts('Bench').length]; } catch (e) { res = 'threw ' + e.message; }
    ok(Array.isArray(res) && res[0] === null && res[1] === 0, 'garbage restPerf ' + v.slice(0, 20) + ' must be ignored safely (' + JSON.stringify(res) + ')');
  });
  { const a = mk({ 'restPerf:Bench': JSON.stringify([pt('75', '8', '40'), pt(5, 1, 0), pt(900, 1, 0), pt(901, 5, 0)]) }); ok(a.pts('Bench').length === 3, 'numeric strings and 5..900 s limits must be handled'); }
  { const a = mk({ 'restPerf:Bench ': JSON.stringify([pt(60, 10, 50), pt(90, 10, 50)]) }); ok(a.rec('Bench') === null, 'sanity: a name with a trailing space is a different key'); }
  /* stats must read nothing but restPerf */
  ok(!/restSecs|workouts/.test(slice(wk, '  function _calcOptimalRestRec(name)', '  function _fmtRestRec') + slice(wk, '  function _restStatsPoints(name)', '  function _restStatsOpen(name)')), 'rest stats must only read restPerf points, not saved workouts');
  const st10 = read('settings.js');
  ok(/prefixes:\s*\['restPerf:'\]/.test(st10), 'restPerf:<name> keys must stay in an export category (prefix restPerf:)');
  /* the point is saved under the SAME (trimmed) name the library / exercise card reads with */
  ok(/const exName = [^\n]*\.trim\(\)/.test(slice(wk, '  function logSet(', '/* ── Confirm the set')), 'logSet must save restPerf under the trimmed exercise name (readers use the trimmed name)');
  /* pressing Stop on the stopwatch must still let the next confirmed set record that break */
  {
    const sw = slice(wk, '  function _swStart(', '  function _swRestore()');
    const call = (sw.match(/onclick="(_swStop(?:ByUser)?\([^)]*\))"/) || [])[1];
    const body = slice(wk, '  function _swElapsedSecs()', '  function _swUpdateLabel()') + slice(wk, '  function _swStopByUser()', '  function _swStart(');
    if (!call) fails.push('Could not find the stopwatch Stop button');
    else {
      const env = new Function('localStorage', 'document', 'Date2', 'let _lastCompletedRest = null; let _sw = { interval: null, startedAt: Date.now() - 45000, exId: "ex1", exName: "Bench", setRow: null, btn: null };\n' + body + '\n' + call + ';\nreturn _lastCompletedRest;')(
        { removeItem() {} }, { getElementById: () => null }, null);
      ok(env && env.exId === 'ex1' && env.secs >= 44 && env.secs <= 46, 'pressing Stop on the stopwatch must keep the break (about 45 s) so the next confirmed set of that exercise saves it');
    }
  }
  /* shortening the countdown (-15 s) must not make the recorded rest longer than it really was */
  {
    const body = slice(wk, '  function _restRemainingSecs()', '  function _restUpdateLabel()') + slice(wk, '  function _restAdjust(delta)', '  function _restRestore()');
    const f = new Function('localStorage', 'let _restUpdateLabel = () => {}; let _rest = { endsAt: Date.now() + 90000, totalSecs: 90, exId: "e", exName: "x" };\n' + body +
      '\n_restAdjust(-15); const el1 = _rest.totalSecs - _restRemainingSecs(); _restAdjust(15); const el2 = _rest.totalSecs - _restRemainingSecs(); return [el1, el2];');
    const [e1, e2] = f({ setItem() {} });
    ok(e1 === 0 && e2 === 0, 'adjusting the countdown by -15 / +15 s must not change the elapsed rest that is recorded (got ' + e1 + ' and ' + e2 + ' s instead of 0)');
  }
  console.log('rest stats checks done');
} catch (e) { fails.push('Rest stats check could not run: ' + e.message); }

section('11. Journey swap: converted target');
try {
  const wk = read('workouts.js');
  const swapSrc = slice(wk, '  const SWAP_LEVEL_FACTOR', '  function _swapCandidates');
  const code = 'const EFFORT_LOOKBACK_DAYS = 180;\n' + slice(wk, '  function _effortNum', '  /* atDate: the date') + swapSrc +
    '\nreturn { T: _swapTargetFor, A: _applySwapTarget };';
  const META = { 'Push-ups': { type: 'bw', diff: 2 }, 'Diamond push-ups': { type: 'bw', diff: 3 }, 'Wall push-ups': { type: 'bw', diff: 1 },
    'Plank': { type: 'bw', diff: 2, tb: true }, 'Side plank': { type: 'bw', diff: 3, tb: true }, 'Bench': { type: 'w', diff: 5 }, 'Incline': { type: 'w', diff: 5 }, 'Cable': { type: 'w', diff: 4 }, 'Hold': { type: 'w', diff: 4, tb: true } };
  const day = d => new Date(Date.now() - d * 864e5).toISOString();
  const ex = (name, reps) => ({ name, sets: [{ reps, kg: 0 }] });
  const mk = (hist, journeys, adds, bw) => new Function('getExMeta', 'getUserBW', 'workouts', 'localStorage', '_journeys', '_workoutJourneyAdds', code)(
    n => META[n] || { type: 'bw', diff: 3 }, () => bw === undefined ? 75 : bw, hist, { getItem: () => null }, journeys, adds);
  const card = (key, name, reps) => ({ dataset: { journeyKey: key, plannedName: name, plannedReps: String(reps) } });
  const mkJ = () => [{ id: 1767000000000, weeks: [{ sessions: [{ exercises: [{ name: 'Push-ups', reps: '12' }, { name: 'Plank', reps: 45 }, { name: 'Bench', reps: '8-10' }, { name: 'Wall push-ups', reps: 0 }] }] }] },
                     { id: -7, weeks: [{ sessions: [{ exercises: [{ name: 'Push-ups', reps: 10 }] }] }] }];
  const K = '1767000000000-0-0';
  const hist = [{ date: day(3), exercises: [ex('Push-ups', 20), ex('Diamond push-ups', 10), ex('Plank', 90), ex('Side plank', 60), ex('Bench', 15), ex('Incline', 10)] }];
  { /* personal ratio from history */
    const m = mk(hist, mkJ(), []);
    ok(m.T(card(K, 'Push-ups', 12), 'Diamond push-ups') === 6, 'swap target: 12 push-ups (can do 20) -> diamond push-ups (can do 10) must be 6');
    ok(m.T(card(K, 'Plank', 45), 'Side plank') === 30, 'swap target: 45 s plank (best 90) -> side plank (best 60) must be 30 s');
    ok(m.T(card(K, 'Bench', 8), 'Incline') === 5, 'swap target: gym exercises logged without kg must use the personal ratio');
    ok(m.T(card('-7-0-0', 'Push-ups', 10), 'Diamond push-ups') === 5, 'a journey id with a minus sign must still be found');
    ok(m.T(card(K, 'Push-ups', 12), 'Push-ups') === 12, 'the planned exercise itself must keep the journey target');
  }
  { /* fallback by difficulty, no history */
    const m = mk([], mkJ(), []);
    ok(m.T(card(K, 'Push-ups', 12), 'Diamond push-ups') === 9, 'swap target without history: one level harder must be 25 % fewer (12 -> 9)');
    ok(m.T(card(K, 'Push-ups', 12), 'Wall push-ups') === 16, 'swap target without history: one level easier must be 33 % more (12 -> 16)');
    ok(m.T(card(K, 'Plank', 45), 'Side plank') === 35, 'swap target without history: seconds are rounded to 5 (45 -> 35)');
  }
  { /* clamp and degenerate input: never NaN / Infinity / 0 */
    const m = mk([{ date: day(1), exercises: [ex('Push-ups', 1), ex('Diamond push-ups', 60)] }], mkJ(), []);
    ok(m.T(card(K, 'Push-ups', 12), 'Diamond push-ups') === 36, 'swap target must be capped at 3x the planned target');
    const m0 = mk(hist, mkJ(), [], 0), mB = mk(hist, mkJ(), [], 'abc'), mC = mk([{ date: 'x', exercises: [{ name: 'Push-ups', sets: [{ reps: 'a' }] }] }, null].filter(Boolean), mkJ(), []);
    [[m0, 'bodyweight 0'], [mB, 'bodyweight NaN'], [mC, 'garbage history']].forEach(([mm, label]) => {
      ['Diamond push-ups', 'Wall push-ups'].forEach(n => { const v = mm.T(card(K, 'Push-ups', 12), n); ok(Number.isFinite(v) && v >= 1, 'swap target must be a whole number >= 1 with ' + label + ' (got ' + v + ')'); });
      const t = mm.T(card(K, 'Plank', 45), 'Side plank'); ok(Number.isFinite(t) && t >= 5 && t % 5 === 0, 'swap target seconds must be a multiple of 5 and >= 5 with ' + label + ' (got ' + t + ')');
    });
    ok(m.T(card(K, 'Push-ups', 1), 'Wall push-ups') >= 1, 'a target of 1 rep must never become 0');
    ok(m.T(card('', 'Push-ups', 12), 'Diamond push-ups') > 0 && m.T(card('abc', 'Push-ups', 0), 'Diamond push-ups') === 0 && m.T(card(K, 'Wall push-ups', 0), 'Push-ups') === 0, 'missing journey key falls back to the card; an unplanned target stays 0 (no NaN)');
  }
  { /* applying, swapping again and back; the journey itself must not change */
    const J = mkJ(), before = JSON.stringify(J);
    const adds = [{ key: K, exercises: [{ name: 'Push-ups', plannedSets: 3, plannedReps: 12 }, { name: 'Plank', plannedSets: 2, plannedReps: 45 }] }, { key: '5-0-0', exercises: [{ name: 'Push-ups', plannedSets: 3, plannedReps: 12 }] }];
    const m = mk(hist, J, adds), c = card(K, 'Push-ups', 12);
    m.A(c, 'Diamond push-ups');
    ok(c.dataset.plannedReps === '6' && adds[0].exercises[0].plannedReps === 6, 'a swap must update the card and the + sheet record');
    ok(adds[0].exercises[1].plannedReps === 45 && adds[1].exercises[0].plannedReps === 12, 'a swap must only touch the matching exercise of the matching session');
    m.A(c, 'Wall push-ups'); m.A(c, 'Diamond push-ups');
    ok(c.dataset.plannedReps === '6', 'swapping several times must always convert from the journey target, not from the last converted one');
    m.A(c, 'Push-ups');
    ok(c.dataset.plannedReps === '12' && adds[0].exercises[0].plannedReps === 12, 'swapping back must restore the original target');
    ok(JSON.stringify(J) === before, 'a swap must never change the journey data');
  }
  /* static: the swap code stores nothing, completion keeps matching by plannedName, and the converted target survives a restart */
  ok(!/localStorage|_persistJourneys|setItem/.test(swapSrc), 'the swap target code must not write to localStorage or the journeys');
  const persist11 = slice(wk, '  function persistActiveWorkout()', '  function clearActiveWorkout()');
  ok(/plannedReps: card\.dataset\.plannedReps/.test(persist11) && /journeyAdds:/.test(persist11), 'persistActiveWorkout must store plannedReps and journeyAdds');
  ok(/dataset\.plannedReps = String\(ex\.plannedReps/.test(wk) && /_workoutJourneyAdds = Array\.isArray\(snap\.journeyAdds\)/.test(wk), 'restore must read plannedReps and journeyAdds back');
  ok(/_applySwapTarget\(card, name\);[\s\S]*?persistActiveWorkout\(\)/.test(slice(wk, '  function _doJourneySwap', '  // === JOURNEY PROGRESS DURING')), 'a swap must save the in-progress workout after converting the target');
  const fin = slice(wk, '  function _checkJourneySessionsOnFinish', '  function _beginJourneyWorkout');
  ok(/c\.dataset\.plannedName/.test(fin) && /pe\.plannedReps/.test(fin), 'finish must match swapped cards by plannedName and use the (converted) plannedReps');
  ok(/dataset\.plannedReps/.test(slice(wk, '  function _journeyCardStatus', '  function _updateJourneyProgress')) && /jcard\.dataset\.plannedReps/.test(slice(wk, '  function _prefillSetRow', '  function _applySetStates')), 'live status and set prefill must read the card target');
  console.log('swap target checks done');
} catch (e) { fails.push('Swap target check could not run: ' + e.message); }

section('12. Week planner (item 70)');
try {
  const wp = read('week-planner.js');
  const code = slice(wp, 'const WP_KEY', '// === WEEK PLANNER: SUMMARY CARD ===') + '\n' +
    slice(html, '  function _journeyNextSession', '  /* ── Add a journey session to the active workout') + '\nreturn { sched: wpGetSchedule, build: wpBuildWeek, today: wpTodaysTraining, prio: wpGetPriority, set: wpSetSchedule };';
  let store = {};
  const ls = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
  const run = (schedule, journeys) => { store = schedule === undefined ? {} : { weekSchedule: typeof schedule === 'string' ? schedule : JSON.stringify(schedule) }; return new Function('localStorage', '_journeys', code)(ls, journeys); };
  const D = (m, d, h, mi) => new Date(2026, m - 1, d, h || 0, mi || 0);       /* local time, like the app */
  const iso = (m, d, h, mi) => D(m, d, h, mi).toISOString();
  const sess = (n, mins) => Array.from({ length: n }, (_, i) => ({ day: 'S' + (i + 1), ...(mins ? { duration: mins } : {}) }));
  const mkJ = (id, perWeek, weeks, o) => Object.assign({ id, name: 'J' + id, createdAt: iso(2, 1), completedSessions: [], completedDates: {},
    weeks: Array.from({ length: weeks || 4 }, (_, w) => ({ week: w + 1, sessions: sess(perWeek) })) }, o || {});
  const done = (j, token, date) => { j.completedSessions.push(token); if (date) j.completedDates[token] = date; return j; };
  const states = wk => wk.days.map(d => d.slots.map(s => s.state[0]).join('') || '-').join(' ');
  const tok = wk => wk.days.map(d => d.slots.map(s => s.item ? s.item.wi + '-' + s.item.si : '').filter(Boolean).join('+')).filter(Boolean).join(',');
  const MWF = { 1: { n: 1, mins: 60 }, 3: { n: 1, mins: 60 }, 5: { n: 1, mins: 60 } };
  /* the week of Mon 2 Mar to Sun 8 Mar 2026 (also the US daylight saving change on Sunday) */
  { /* nothing done: three sessions go to Mon, Wed, Fri in order */
    const m = run(MWF, [mkJ(1, 3)]), wk = m.build(D(3, 2, 8));
    ok(states(wk) === 'p - p - p - -' && tok(wk) === '0-0,0-1,0-2' && wk.unplaced.length === 0, 'week planner: 3 sessions, Mon/Wed/Fri must be planned in order (got ' + states(wk) + ' ' + tok(wk) + ')');
    ok(wk.days[0].isToday && wk.days.length === 7 && wk.days[0].dow === 1 && wk.days[6].dow === 0, 'week planner: the week must run Monday to Sunday');
    const t = m.today(D(3, 2, 8)); ok(t && t.item.si === 0 && t.mins === 60, "week planner: today's training on Monday must be session 1");
  }
  { /* Monday missed: it stays missed and the session moves to the next free slot; the third no longer fits */
    const wk = run(MWF, [mkJ(1, 3)]).build(D(3, 4, 9));
    ok(states(wk) === 'm - p - p - -' && tok(wk) === '0-0,0-1', 'week planner: a missed Monday must show as missed and its session moves to Wed (got ' + states(wk) + ' ' + tok(wk) + ')');
    ok(wk.unplaced.length === 1 && wk.unplaced[0].item.si === 2, 'week planner: the session that has no slot left must be reported as unplaced (next week)');
  }
  { /* done on Monday evening: placed on Monday, quota drops to 2 */
    const j = done(mkJ(1, 3), '0-0', iso(3, 2, 18, 30)), wk = run(MWF, [j]).build(D(3, 4, 9));
    ok(states(wk) === 'd - p - p - -' && tok(wk) === '0-0,0-1,0-2' && wk.unplaced.length === 0, 'week planner: a session done on Monday must sit on Monday and the rest on Wed/Fri (got ' + states(wk) + ' ' + tok(wk) + ')');
  }
  { /* done on a rest day (Tuesday): counts for the quota, shown as extra, does not take Wed's slot */
    const j = done(mkJ(1, 3), '0-0', iso(3, 3, 7)), wk = run(MWF, [j]).build(D(3, 4, 9));
    ok(wk.days[1].extraDone.length === 1 && states(wk) === 'm - p - p - -' && tok(wk) === '0-1,0-2', 'week planner: a session done on a rest day must count as extra and reduce the quota (got ' + states(wk) + ' ' + tok(wk) + ')');
  }
  { /* manual "mark as done" is stored at 12:00 local; a missing or garbage completion date must not crash or count */
    const j1 = done(mkJ(1, 3), '0-0', iso(3, 2, 12)); done(j1, '0-1'); done(j1, '0-2', 'garbage'); j1.completedDates['9-9'] = iso(3, 2, 12);
    const wk = run(MWF, [j1]).build(D(3, 4, 9));
    ok(wk.days[0].slots[0].state === 'done', 'week planner: a manual completion at 12:00 must sit on its own day');
    ok(Number.isFinite(wk.unplaced.length), 'week planner: completions without a date or with a garbage date must not break the planner');
  }
  { /* week boundary: Sunday 23:59 belongs to the previous week, Monday 00:00 to the new one, Sunday is the last day of the week */
    const j = done(done(mkJ(1, 3), '0-0', D(3, 1, 23, 59).toISOString()), '0-1', D(3, 2, 0, 0).toISOString());
    const wk = run(MWF, [j]).build(D(3, 4, 9));
    ok(states(wk) === 'd - p - p - -' && tok(wk) === '0-1,0-2,1-0', 'week planner: Monday 00:00 counts for the new week (quota 2 left), Sunday 23:59 for the old one (got ' + states(wk) + ' ' + tok(wk) + ')');
    ok(wk.unplaced.length === 0 && wk.days.filter(d => d.slots.some(s => s.state === 'planned')).length === 2, 'week planner: only the session done on Monday 00:00 may count (quota 2 left)');
    const sun = run({ 0: { n: 1, mins: 60 } }, [mkJ(1, 1)]).build(D(3, 8, 20));
    ok(sun.days[6].isToday && sun.days[6].dow === 0 && sun.days[6].slots[0].state === 'planned', 'week planner: on Sunday the week must still be the one that started on Monday');
  }
  { /* duration filter: 90 min session does not fit a 60 min slot, unknown duration fits */
    const wk = run(MWF, [mkJ(1, 1, 4, { sessionDuration: 90 })]).build(D(3, 2, 8));
    ok(wk.unplaced.length === 1 && !/p/.test(states(wk)), 'week planner: a 90 min session must not be planned into 60 min slots');
    const wk2 = run({ 1: { n: 1, mins: 90 } }, [mkJ(1, 1, 4, { sessionDuration: 90 })]).build(D(3, 2, 8));
    ok(states(wk2).startsWith('p'), 'week planner: a 90 min session must fit a 90 min slot');
    const wk3 = run(MWF, [mkJ(1, 1)]).build(D(3, 2, 8));
    ok(states(wk3).startsWith('p'), 'week planner: a session without a known duration must fit any slot');
    const wk4 = run({ 1: { n: 1, mins: 30 }, 3: { n: 1, mins: 120 } }, [mkJ(1, 1, 4, { sessionDuration: 90 })]).build(D(3, 2, 8));
    ok(states(wk4) === 'f - p - - - -', 'week planner: a session that does not fit Monday must go to the next slot it fits (got ' + states(wk4) + ')');
  }
  { /* one session of the same journey per day; two journeys can share a day with two slots */
    const wk = run({ 1: { n: 2, mins: 60 } }, [mkJ(1, 2)]).build(D(3, 2, 8));
    ok(wk.days[0].slots.filter(s => s.state === 'planned').length === 1 && wk.unplaced.length === 1, 'week planner: never two sessions of the same journey on one day');
    const wk2 = run({ 1: { n: 2, mins: 60 } }, [mkJ(1, 2), mkJ(2, 2)]).build(D(3, 2, 8));
    ok(wk2.days[0].slots.filter(s => s.state === 'planned').length === 2 && new Set(wk2.days[0].slots.map(s => s.journey.id)).size === 2, 'week planner: two journeys may share a day with two slots');
  }
  { /* priority: most sessions left this week first, then furthest behind */
    const a = mkJ(1, 2), b = mkJ(2, 3);
    const wk = run({ 1: { n: 1, mins: 60 } }, [a, b]).build(D(3, 2, 8));
    ok(wk.days[0].slots[0].journey.id === 2, 'week planner: the journey with more sessions left this week goes first');
    const c = mkJ(1, 2, 4, { createdAt: iso(1, 1) }), d = mkJ(2, 2, 4, { createdAt: iso(3, 1) });
    const wk2 = run({ 1: { n: 1, mins: 60 } }, [d, c]).build(D(3, 2, 8));
    ok(wk2.days[0].slots[0].journey.id === 1, 'week planner: with equal sessions left the journey that is further behind goes first');
  }
  { /* week template (several journeys per training) and priority levels for Auto trainings */
    /* per training: its entries as J<id> + p (planned) or d (done), joined by &; an empty training shows its state letter */
    const who = wk => wk.days.map(d => d.slots.map(s => s.entries.length ? s.entries.map(e => 'J' + e.journey.id + (e.done ? 'd' : 'p')).join('&') : s.state[0]).join('+') || '-').join(' ');
    const T = (slots, extra) => Object.assign({ 1: { n: 1, mins: 60, slots: [slots[0]] }, 3: { n: 1, mins: 60, slots: [slots[1]] }, 5: { n: 1, mins: 60, slots: [slots[2]] } }, extra || {});
    const lvl = o => JSON.stringify(Object.keys(o).sort().map(k => k + ':' + o[k]));
    { /* fixed slots win over Auto, Auto slots follow priority (old list format and new level format) */
      const wk = run(T([[2], [1], []], { priority: [2, 1] }), [mkJ(1, 2), mkJ(2, 2)]).build(D(3, 2, 8));
      ok(who(wk) === 'J2p - J1p - J2p - -', 'week planner template: Mon fixed J2, Wed fixed J1, Fri Auto by priority (old list [2,1]) (got ' + who(wk) + ')');
      const wk2 = run(T([[2], [1], []], { priority: [1, 2] }), [mkJ(1, 2), mkJ(2, 2)]).build(D(3, 2, 8));
      ok(who(wk2) === 'J2p - J1p - J1p - -', 'week planner template: old priority list [1,2] must give the Auto Friday slot to J1 (got ' + who(wk2) + ')');
      const wk3 = run(T([[2], [1], []], { priority: { 1: 3, 2: 1 } }), [mkJ(1, 2), mkJ(2, 2)]).build(D(3, 2, 8));
      ok(who(wk3) === 'J2p - J1p - J2p - -', 'week planner template: levels {1:3, 2:1} must give the Auto Friday slot to J2 (got ' + who(wk3) + ')');
      const wk4 = run(T([[2], [1], []], { priority: { 1: 1, 2: 3 } }), [mkJ(1, 2), mkJ(2, 2)]).build(D(3, 2, 8));
      ok(who(wk4) === 'J2p - J1p - J1p - -', 'week planner template: levels {1:1, 2:3} must give the Auto Friday slot to J1 (got ' + who(wk4) + ')');
    }
    { /* level beats "most still wanted" and "furthest behind"; equal levels (ties) fall back to those; unlisted = normal (2) */
      const a = mkJ(1, 2), b = mkJ(2, 3), c = mkJ(3, 3, 4, { createdAt: iso(1, 1) });
      const S = pr => run({ 1: { n: 1, mins: 60 }, priority: pr }, [a, b, c]).build(D(3, 2, 8)).days[0].slots[0].journey.id;
      ok(S({ 1: 1 }) === 1 && S({ 2: 1 }) === 2 && S({ 3: 1 }) === 3, 'week planner priority: a high level journey must go before journeys with more sessions left');
      ok(S({ 3: 3 }) === 2 && S({ 3: 3, 2: 3 }) === 1, 'week planner priority: a low level journey must go after normal ones (unlisted journeys are normal)');
      ok(S({}) === 3 && S(undefined) === 3, 'week planner priority: an empty or missing priority must keep the old order (most wanted, then furthest behind)');
      ok(S({ 1: 2, 2: 2, 3: 2 }) === 3 && S({ 1: 1, 2: 1, 3: 1 }) === 3, 'week planner priority: equal levels (ties) must fall back to most wanted, then furthest behind');
      ok(S({ 1: 1, 2: 1 }) === 2, 'week planner priority: a tie between two high journeys must be decided by most wanted this week');
      ok(S([1]) === 1 && S([2, 1]) === 2 && S([3]) === 3, 'week planner priority: an old list must read as levels by position (first = high)');
      ok(S([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 3]) === 1, 'week planner priority: an old list with duplicates must count the FIRST position of a journey (a later duplicate must not push it down)');
      const lv = run({ priority: [5, 6, 7, 8, 9] }, []).prio();
      ok(lvl(lv) === lvl({ 5: 1, 6: 2, 7: 3, 8: 3, 9: 3 }), 'week planner priority: an old list must read as levels capped at 3 (got ' + lvl(lv) + ')');
    }
    { /* old values without slots/priority and old slot formats */
      const m = run(MWF, [mkJ(1, 3)]), s = m.sched();
      ok(JSON.stringify(s[1].slots) === '[[]]' && lvl(m.prio()) === lvl({}), 'week planner template: an old weekSchedule must read as all Auto and no priority');
      const o = run({ 1: { n: 3, mins: 60, slots: [2, null, 1] }, 2: { n: 2, mins: 60, slots: [[1, 1, 2], [3]] }, 3: { n: 2, mins: 60, slots: [5] } }, []).sched();
      ok(JSON.stringify(o[1].slots) === '[[2],[],[1]]', 'week planner template: old slots [id|null] must read as one journey per training (got ' + JSON.stringify(o[1].slots) + ')');
      ok(JSON.stringify(o[2].slots) === '[[1,2],[3]]', 'week planner template: new slots keep several journeys per training without duplicates (got ' + JSON.stringify(o[2].slots) + ')');
      ok(JSON.stringify(o[3].slots) === '[[5],[]]', 'week planner template: missing slots must be padded with Auto (got ' + JSON.stringify(o[3].slots) + ')');
    }
    { /* garbage slots and priority */
      const j1 = mkJ(1, 3), j2 = mkJ(2, 3);
      const g = (slots, pr) => run({ 1: { n: 2, mins: 60, slots }, 3: { n: 1, mins: 60 }, priority: pr }, [j1, j2]);
      [[['abc', {}], 'x'], [[[], true], { a: 1 }], [[null, 999], [999, 'a', null, 2]], ['notalist', 12], [[1, 2, 1, 2, 1, 2, 1, 2], [2, 1, 2, 1]], [[-1, 1e999], [NaN, Infinity]], [[2], null], [[[true], [false, '', {}, [], null]], { 1: true, 2: 'x', 3: 9, 4: -1 }]].forEach(([slots, pr]) => {
        try {
          const m = g(slots, pr), wk = m.build(D(3, 2, 8)), sc = m.sched(), p = m.prio();
          ok(sc[1].slots.length === 2 && sc[1].slots.every(x => Array.isArray(x) && x.every(Number.isFinite)), 'week planner template: slots must be cut or padded to the number of trainings, each a list of numbers, never garbage (' + JSON.stringify(slots) + ')');
          ok(Object.keys(p).every(k => Number.isFinite(Number(k)) && [1, 2, 3].includes(p[k])), 'week planner template: priority must only hold journey ids with a level 1-3 (' + JSON.stringify(pr) + ')');
          ok(wk.days[0].slots.length === 2 && wk.days[0].slots.every(s => s.entries.every(e => [1, 2].includes(e.journey.id))), 'week planner template: garbage slots must still plan only real journeys (' + JSON.stringify(slots) + ')');
        } catch (e) { fails.push('week planner template: garbage slots ' + JSON.stringify(slots) + ' / priority ' + JSON.stringify(pr) + ' must not throw (' + e.message + ')'); }
      });
      /* garbage must never turn into a real journey id (true would become 1) */
      const tr = g([[true], [false, true]], undefined).sched();
      ok(!JSON.stringify(tr[1].slots).includes('1'), 'week planner template: "true" inside slots must not become journey id 1 (_wpIds uses Number(x), Number(true) is 1; accept only numbers and numeric strings) (got ' + JSON.stringify(tr[1].slots) + ')');
      const pt = lvl(g([], [true, 2]).prio());
      ok(!/"1:/.test(pt), 'week planner template: "true" inside an old priority list must not become journey id 1 (got ' + pt + ')');
      /* a deleted or finished journey in a slot works as Auto */
      const fin = mkJ(3, 1, 1); done(fin, '0-0', iso(2, 10, 12));
      const wk = run(T([[999], [3], []]), [mkJ(1, 3), fin]).build(D(3, 2, 8));
      ok(who(wk) === 'J1p - J1p - J1p - -', 'week planner template: a deleted or finished journey in a slot must work as Auto (got ' + who(wk) + ')');
    }
    { /* wpSetSchedule keeps priority when called without it, and replaces it when given */
      const m = run({ 1: { n: 1, mins: 60 }, priority: [2, 1] }, []);
      m.set({ 1: { n: 1, mins: 30, slots: [[]] } });
      ok(lvl(m.prio()) === lvl({ 2: 1, 1: 2 }) && m.sched()[1].mins === 30, 'week planner template: wpSetSchedule without priority must keep the saved priority (an old list becomes levels)');
      m.set({ 1: { n: 1, mins: 30, slots: [[1, 2]] } }, { 1: 1, 2: 3 });
      ok(lvl(m.prio()) === lvl({ 1: 1, 2: 3 }) && JSON.stringify(m.sched()[1].slots) === '[[1,2]]', 'week planner template: wpSetSchedule with priority must store levels and several journeys per training');
      const m2 = run(undefined, []); m2.set({ 2: { n: 1, mins: 45, slots: [[]] } });
      ok(lvl(m2.prio()) === lvl({}) && !m2.sched()[0] && Object.keys(m2.sched()).join() === '2', 'week planner template: first save without any stored value must work');
      ok(!run({ priority: { 1: 1 } }, []).sched()['priority'] && Object.keys(run({ priority: { 1: 1 } }, []).sched()).length === 0, 'week planner template: a priority alone must not count as a training day');
      /* the stored shape is what the next read gives back (round trip) */
      const m3 = run(undefined, []); m3.set({ 1: { n: 2, mins: 60, slots: [[1, 2], []] } }, { 1: 1, 2: 2, 3: 3 });
      const again = JSON.parse(store.weekSchedule);
      ok(JSON.stringify(again[1].slots) === '[[1,2],[]]' && again.priority[3] === 3, 'week planner template: the stored weekSchedule must keep slots as lists of journey ids and priority as levels');
    }
    { /* a fixed journey ignores the slot length, is capped at one per day, and stays in session order */
      const wk = run({ 1: { n: 1, mins: 30, slots: [[1]] } }, [mkJ(1, 1, 4, { sessionDuration: 90 })]).build(D(3, 2, 8));
      ok(who(wk) === 'J1p - - - - - -', 'week planner template: a fixed journey is planned even if the session is longer than the slot (got ' + who(wk) + ')');
      const wk2 = run({ 1: { n: 2, mins: 60, slots: [[1], [1]] } }, [mkJ(1, 2), mkJ(2, 2)]).build(D(3, 2, 8));
      ok(who(wk2) === 'J1p+J2p - - - - - -', 'week planner template: two trainings fixed to the same journey on one day give only one session, the other works as Auto (got ' + who(wk2) + ')');
      const wk3 = run({ 1: { n: 1, mins: 60, slots: [[]] }, 5: { n: 1, mins: 60, slots: [[1]] } }, [mkJ(1, 2)]).build(D(3, 2, 8));
      ok(tok(wk3) === '0-0,0-1' && who(wk3) === 'J1p - - - J1p - -', 'week planner template: sessions of one journey must stay in order over the days even when one slot is fixed and one Auto (got ' + tok(wk3) + ')');
      const wk4 = run({ 1: { n: 1, mins: 60, slots: [[1]] }, 3: { n: 1, mins: 60, slots: [[1]] }, 5: { n: 1, mins: 60, slots: [[1]] } }, [mkJ(1, 3)]).build(D(3, 4, 9));
      ok(who(wk4) === 'm - J1p - J1p - -' && tok(wk4) === '0-0,0-1' && wk4.unplaced.length === 1, 'week planner template: a missed fixed session moves to the next fixed slot (got ' + who(wk4) + ' ' + tok(wk4) + ')');
      const wk5 = run({ 1: { n: 3, mins: 60, slots: [[1], [1], [1]] } }, [mkJ(1, 2)]).build(D(3, 2, 8));
      ok(tok(wk5) === '0-0' && wk5.unplaced.length === 1, 'week planner template: one fixed journey cannot take more than one session a day (got ' + tok(wk5) + ')');
      const wk6 = run(T([[1], [1], [1]]), [mkJ(1, 2)]).build(D(3, 2, 8));
      ok(tok(wk6) === '0-0,0-1' && who(wk6) === 'J1p - J1p - f - -', 'week planner template: a journey with 2 sessions a week fills only 2 of its 3 fixed trainings (got ' + who(wk6) + ' ' + tok(wk6) + ')');
    }
    { /* several journeys fixed to one training: all get their session, no duration check; one per journey per day */
      const m = run({ 1: { n: 1, mins: 30, slots: [[1, 2]] }, 3: { n: 1, mins: 30, slots: [[2]] } }, [mkJ(1, 1, 4, { sessionDuration: 90 }), mkJ(2, 2, 4, { sessionDuration: 90 })]);
      const wk = m.build(D(3, 2, 8));
      ok(who(wk) === 'J1p&J2p - J2p - - - -', 'week planner combine: a training fixed to two journeys holds both sessions even when they are longer than the training (got ' + who(wk) + ')');
      ok(wk.days[0].slots[0].journey.id === 1 && wk.days[0].slots[0].item.si === 0 && wk.days[0].slots[0].state === 'planned', 'week planner combine: slot.journey / slot.item must be the first entry');
      const t = m.today(D(3, 2, 8));
      ok(t && t.entries.length === 2 && t.entries[0].journey.id === 1 && t.entries[1].journey.id === 2 && t.journey.id === 1 && t.item === t.entries[0].item && t.mins === 30, "week planner combine: today's training must list both entries and keep the journey/item shortcut");
      const dup = run({ 1: { n: 1, mins: 60, slots: [[1, 1, 1]] } }, [mkJ(1, 3)]).build(D(3, 2, 8));
      ok(who(dup) === 'J1p - - - - - -', 'week planner combine: the same journey listed twice in a training counts once (got ' + who(dup) + ')');
    }
    { /* spread first, combine second */
      const A = () => mkJ(1, 1, 4, { sessionDuration: 45 }), B = () => mkJ(2, 1, 4, { sessionDuration: 60 });
      const two = run({ 1: { n: 1, mins: 120 }, 3: { n: 1, mins: 120 } }, [A(), B()]).build(D(3, 2, 8));
      ok(/^J\dp - J\dp - - - -$/.test(who(two)) && who(two).match(/J\d/g).join() !== 'J1,J1', 'week planner combine: with two free trainings the sessions are spread (one each) before they are combined (got ' + who(two) + ')');
      const one = run({ 1: { n: 1, mins: 120 }, priority: { 2: 1 } }, [A(), B()]);
      const w1 = one.build(D(3, 2, 8));
      ok(who(w1) === 'J2p&J1p - - - - - -' && w1.unplaced.length === 0, 'week planner combine: two sessions of 60 + 45 min must share one 120 min training, high level first (got ' + who(w1) + ')');
      const t = one.today(D(3, 2, 8));
      ok(t && t.entries.length === 2 && t.mins === 120, "week planner combine: today's combined training must have two entries and the training length");
      const tight = run({ 1: { n: 1, mins: 100 }, priority: { 1: 1 } }, [mkJ(1, 1, 4, { sessionDuration: 60 }), B()]).build(D(3, 2, 8));
      ok(who(tight) === 'J1p - - - - - -' && tight.unplaced.length === 1, 'week planner combine: two 60 min sessions must not be combined into a 100 min training (got ' + who(tight) + ')');
      const unk = run({ 1: { n: 1, mins: 240 }, priority: { 1: 1 } }, [mkJ(1, 1), B()]).build(D(3, 2, 8));
      ok(who(unk) === 'J1p - - - - - -' && unk.unplaced.length === 1, 'week planner combine: a session without a known duration fills the training, nothing is added (got ' + who(unk) + ')');
      const unk2 = run({ 1: { n: 1, mins: 240 }, priority: { 2: 1 } }, [mkJ(1, 1), B()]).build(D(3, 2, 8));
      ok(who(unk2) === 'J2p - - - - - -' && unk2.unplaced.length === 1, 'week planner combine: a session without a known duration is never added as an extra to a training (got ' + who(unk2) + ')');
      const same = run({ 1: { n: 1, mins: 240 } }, [mkJ(1, 3, 4, { sessionDuration: 30 })]).build(D(3, 2, 8));
      ok(who(same) === 'J1p - - - - - -' && same.unplaced.length === 2, 'week planner combine: never two sessions of the same journey in one training or day (got ' + who(same) + ')');
      const sp = run({ 1: { n: 1, mins: 120 }, 3: { n: 1, mins: 120 } }, [mkJ(1, 2, 4, { sessionDuration: 45 }), mkJ(2, 2, 4, { sessionDuration: 45 })]).build(D(3, 2, 8));
      const ent = d => sp.days[d].slots[0].entries.map(e => e.journey.id + ':' + e.item.wi + '-' + e.item.si).sort().join();
      ok(ent(0) === '1:0-0,2:0-0' && ent(2) === '1:0-1,2:0-1' && sp.unplaced.length === 0, 'week planner combine: two journeys with two sessions each fill two trainings with both, each journey in session order (got ' + ent(0) + ' | ' + ent(2) + ')');
    }
    { /* done sessions: several per training, fixed slot first, then an empty Auto, then the first training */
      const mk3 = () => [done(mkJ(1, 1), '0-0', iso(3, 2, 7)), done(mkJ(2, 1), '0-0', iso(3, 2, 8)), done(mkJ(3, 1), '0-0', iso(3, 2, 9))];
      const wkA = run({ 1: { n: 2, mins: 60 } }, mk3()).build(D(3, 2, 20));
      ok(who(wkA) === 'J1d&J3d+J2d - - - - - -' && wkA.days[0].slots.every(s => s.state === 'done'), 'week planner combine: done sessions take empty Auto trainings first, further ones join the first training (got ' + who(wkA) + ')');
      const wkB = run({ 1: { n: 1, mins: 60, slots: [[1, 2]] } }, [done(mkJ(1, 1), '0-0', iso(3, 2, 7)), done(mkJ(2, 1), '0-0', iso(3, 2, 8))]).build(D(3, 2, 20));
      ok(who(wkB) === 'J1d&J2d - - - - - -' && wkB.days[0].slots[0].state === 'done', 'week planner combine: two journeys done in their shared training show both as done (got ' + who(wkB) + ')');
      const m = run({ 1: { n: 1, mins: 60, slots: [[1, 2]] } }, [done(mkJ(1, 1), '0-0', iso(3, 2, 7)), mkJ(2, 1)]);
      const wkC = m.build(D(3, 2, 20));
      ok(who(wkC) === 'J1d&J2p - - - - - -' && wkC.days[0].slots[0].state === 'planned', 'week planner combine: a training with one journey done and one still open stays planned (got ' + who(wkC) + ')');
      const t = m.today(D(3, 2, 20));
      ok(t && t.entries.length === 1 && t.journey.id === 2, "week planner combine: today's training must only offer the sessions not yet done");
      const wkD = run({ 1: { n: 1, mins: 60, slots: [[1, 2]] } }, [done(mkJ(1, 1), '0-0', iso(3, 2, 7)), done(mkJ(2, 1), '0-0', iso(3, 2, 8))]);
      ok(wkD.today(D(3, 2, 20)) === null, "week planner combine: when everything is done, today's training is empty");
      const wkE = run({ 1: { n: 1, mins: 60, slots: [[2]] }, 3: { n: 1, mins: 60 } }, [done(mkJ(1, 1), '0-0', iso(3, 2, 7))]).build(D(3, 2, 20));
      ok(who(wkE) === 'J1d - f - - - -', 'week planner combine: a done session whose journey is not fixed anywhere sits in the first training (got ' + who(wkE) + ')');
    }
    { /* done sessions use the training fixed to their own journey; the other fixed training stays open for its journey */
      const j2 = done(mkJ(2, 2), '0-0', iso(3, 2, 7));
      const wk = run({ 1: { n: 2, mins: 60, slots: [[1], [2]] } }, [mkJ(1, 2), j2]).build(D(3, 2, 20));
      ok(who(wk) === 'J1p+J2d - - - - - -', 'week planner template: a session done by J2 must fill the training fixed to J2, not the one fixed to J1 (got ' + who(wk) + ')');
      const j1 = done(mkJ(1, 2), '0-0', iso(3, 2, 7)), wk2 = run({ 1: { n: 1, mins: 60, slots: [[1]] } }, [j1, mkJ(2, 2)]).build(D(3, 2, 20));
      ok(who(wk2) === 'J1d - - - - - -', 'week planner template: a fixed training already done today must not be planned again (got ' + who(wk2) + ')');
      const j3 = mkJ(1, 2); done(done(j3, '0-0', iso(3, 2, 7)), '0-1', iso(3, 3, 7));
      const wk3 = run({ 1: { n: 1, mins: 60, slots: [[1]] }, 5: { n: 1, mins: 60, slots: [[1]] } }, [j3, mkJ(2, 3)]).build(D(3, 4, 9));
      ok(wk3.days[4].slots[0].journey.id === 2, 'week planner template: a fixed journey with nothing left this week must give its training to Auto (got ' + who(wk3) + ')');
    }
  }
  { /* finished and archived journeys are ignored; a finished one with a session done this week only shows it as done */
    const fin = mkJ(1, 1, 1); done(fin, '0-0', iso(2, 10, 12));
    const fin2 = mkJ(2, 1, 1); done(fin2, '0-0', iso(3, 3, 12));
    const wk = run(MWF, [fin, fin2]).build(D(3, 4, 9));
    ok(wk.unplaced.length === 0 && !wk.days.some(d => d.slots.some(s => s.state === 'planned')), 'week planner: finished journeys must not be planned');
    ok(wk.days[1].extraDone.length === 1 && wk.days.every(d => d.extraDone.every(x => x.journey.id === 2)), 'week planner: a finished journey with a session done this week still shows that session, an old finished one is ignored');
    ok(wpArchiveNotUsed(wp), 'week planner: only the active journeys list (_journeys) may feed the planner, not the archive');
  }
  { /* journey weeks that do not line up with calendar weeks: quota = size of the week of the next session minus done this calendar week */
    const j = mkJ(1, 3); done(done(j, '0-0', iso(2, 26, 12)), '0-1', iso(2, 27, 12)); done(j, '0-2', iso(3, 2, 9));
    const wk = run(MWF, [j]).build(D(3, 3, 9));
    ok(tok(wk) === '0-2,1-0,1-1' && wk.days[0].slots[0].state === 'done', 'week planner: 1 session done this week of a 3-per-week journey must leave 2 for this week (got ' + tok(wk) + ')');
    const j2 = mkJ(1, 3); [['0-0', 2, 23], ['0-1', 2, 25], ['0-2', 2, 27], ['1-0', 3, 2]].forEach(([t, m, d]) => done(j2, t, iso(m, d, 12)));
    const wk2 = run(MWF, [j2]).build(D(3, 4, 9));
    ok(tok(wk2) === '1-0,1-1,1-2' && wk2.unplaced.length === 0, 'week planner: after one new-week session, 2 more are planned (got ' + tok(wk2) + ')');
    const big = mkJ(1, 7); const wk3 = run(MWF, [big]).build(D(3, 2, 8));
    ok(wk3.unplaced.length === 4, 'week planner: a 7 per week journey with 3 slots must leave 4 unplaced');
  }
  { /* garbage or old weekSchedule values are safe */
    ['', 'null', '[]', '"abc"', '123', '{bad json', '{"1":null,"2":"x","3":[],"4":{"n":"abc"},"5":{"n":-2,"mins":0}}'].forEach(raw => {
      let r; try { r = run(raw, [mkJ(1, 3)]); r.build(D(3, 2, 8)); r.today(D(3, 2, 8)); } catch (e) { r = null; fails.push('week planner: garbage weekSchedule ' + raw + ' must not throw (' + e.message + ')'); }
      if (r) ok(Object.keys(r.sched()).length === 0, 'week planner: garbage weekSchedule ' + raw + ' must read as empty');
    });
    const s = run({ 1: { n: 99, mins: 9999 }, 2: { n: '2', mins: '45' }, 3: { n: 1 }, 4: { n: 1, mins: 1 }, 9: { n: 1, mins: 60 } }, []).sched();
    ok(s[1].n === 3 && s[1].mins === 240 && s[2].n === 2 && s[2].mins === 45 && s[3].mins === 60 && s[4].mins === 15 && !s[9], 'week planner: schedule values must be clamped to 1-3 trainings and 15-240 minutes, unknown days dropped');
    const e = run(MWF, [{ id: 5 }, { id: 6, weeks: [{ sessions: [] }, {}], completedSessions: null }, mkJ(7, 1, 1, { createdAt: 'nope' })]);
    let thrown = null; try { e.build(D(3, 2, 8)); } catch (x) { thrown = x.message; }
    ok(!thrown, 'week planner: journeys with missing weeks or garbage fields must not throw (' + thrown + ')');
    ok(run(MWF, []).build(D(3, 2, 8)).unplaced.length === 0 && run(MWF, []).today(D(3, 2, 8)) === null, 'week planner: no journeys means nothing planned');
  }
  { /* the clock: Sunday and the DST weekends must give seven distinct days that never skip or repeat */
    [D(3, 8, 23, 30), D(3, 29, 12), D(10, 25, 1), D(11, 1, 23)].forEach(now => {
      const wk = run(MWF, [mkJ(1, 3)]).build(now);
      const keys = wk.days.map(d => d.date.getFullYear() + '-' + d.date.getMonth() + '-' + d.date.getDate());
      ok(new Set(keys).size === 7 && wk.days[0].dow === 1 && wk.days.filter(d => d.isToday).length === 1, 'week planner: the 7 days of the week of ' + now.toDateString() + ' must be distinct, start Monday and contain today once');
    });
  }
  { /* combined start (several journey sessions in one workout): start, save/restore, finish */
    const wk = read('workouts.js');
    const st = slice(wk, '  function _startCombinedJourneyWorkout', '  function startFromPlanChoice');
    ok(/_workoutJourneyAdds = \[\]/.test(st) && /_activeJourneyRef = null/.test(st), 'combined journey start: must reset _workoutJourneyAdds and leave _activeJourneyRef empty (each session is checked by _checkJourneySessionsOnFinish)');
    ok(/_addJourneySessionToWorkout\(e\.journey\.id, e\.item\.wi, e\.item\.si\)/.test(st), 'combined journey start: must add every entry with _addJourneySessionToWorkout');
    ok(st.lastIndexOf('persistActiveWorkout()') > st.indexOf('_addJourneySessionToWorkout'), 'combined journey start: must save the in-progress workout AFTER adding the sessions, so journeyAdds and the cards survive a reload');
    ok(/journeyAdds:\s+JSON\.parse\(JSON\.stringify\(_workoutJourneyAdds\)\)/.test(wk) && /_workoutJourneyAdds = Array\.isArray\(snap\.journeyAdds\)/.test(wk), 'in-progress workout: journeyAdds must be saved and restored');
    ok(/journeyKey && \{ journeyKey: card\.dataset\.journeyKey/.test(wk.replace(/\s+/g, ' ')) || /\.\.\.\(card\.dataset\.journeyKey &&/.test(wk), 'in-progress workout: the journey key of each card must be saved');
    /* finish: run the real _checkJourneySessionsOnFinish with two sessions, one complete and one not */
    try {
      const fcode = 'const JOURNEY_COMPLETION_THRESHOLD = 0.8;\nlet _pwJourneyReport = [];\n' + slice(wk, '  function _checkJourneySessionsOnFinish', '  function _beginJourneyWorkout') + '\nreturn { run: _checkJourneySessionsOnFinish, report: () => _pwJourneyReport };';
      const row = reps => ({ dataset: { confirmedReps: String(reps) } });
      const card = (key, name, reps) => ({ dataset: { journeyKey: key, plannedName: name }, querySelector: () => ({ value: name }), querySelectorAll: () => reps.map(row) });
      const cards = [card('1-0-0', 'Squat', [10, 10]), card('2-0-1', 'Row', [10])];
      const jr = [{ id: 1, completedSessions: [], completedDates: {} }, { id: 2, completedSessions: [], completedDates: {} }];
      const adds = [{ journeyId: 1, wi: 0, si: 0, journeyName: 'A', key: '1-0-0', exercises: [{ name: 'Squat', plannedSets: 2, plannedReps: 10 }] },
                    { journeyId: 2, wi: 0, si: 1, journeyName: 'B', key: '2-0-1', exercises: [{ name: 'Row', plannedSets: 2, plannedReps: 10 }] }];
      let xp = 0;
      const f = new Function('document', '_workoutJourneyAdds', '_journeys', 'workouts', '_persistJourneys', 'XP_RULES', 'addXP', fcode);
      let a = adds.slice();
      const api = f({ querySelectorAll: () => cards }, a, jr, [{ duration: 1800 }], () => {}, { journeySession: 10 }, () => { xp++; });
      api.run();
      ok(jr[0].completedSessions.join() === '0-0' && !!jr[0].completedDates['0-0'] && !Number.isNaN(Date.parse(jr[0].completedDates['0-0'])), 'combined journey finish: a complete session must get its token and a completedDates entry (the week planner needs the day)');
      ok(jr[1].completedSessions.length === 0 && Object.keys(jr[1].completedDates).length === 0, 'combined journey finish: an incomplete session must not be marked done');
      ok(api.report().length === 2 && api.report()[0].ok === true && api.report()[1].ok === false && xp === 1, 'combined journey finish: each session must be reported on its own, XP only for the complete one');
    } catch (e) { fails.push('combined journey finish check could not run: ' + e.message); }
  }
  /* static: storage key mapping, sync, and the places that mark a journey session complete */
  const catOf = k => (cats.find(c => c.keys.includes(k) || c.prefixes.some(p => k.startsWith(p))) || {}).id;
  ok(catOf('weekSchedule') === 'settings', 'weekSchedule must be mapped in the settings category of EXPORT_CATEGORIES');
  ok(!/SYNC_EXCLUDED_KEYS = \[[^\]]*weekSchedule/.test(read('sync.js')), 'weekSchedule must not be excluded from sync');
  ok(/getItem\(WP_KEY\)/.test(wp) && !/let _wpSchedule|const _wpSchedule/.test(wp), 'week planner must read weekSchedule fresh from localStorage (so an import or sync download is picked up without a reload)');
  const mk = slice(read('workouts.js'), '  function _markJourneySessionComplete', '  function startWorkoutFromPlan');
  ok(/completedDates/.test(mk), 'week planner: a session finished from "Start journey session" (_markJourneySessionComplete in workouts.js) stores no completedDates, so the planner never sees it as done this week; set j.completedDates[token] = new Date().toISOString() there');
  console.log('week planner checks done');
} catch (e) { fails.push('Week planner check could not run: ' + e.message); }
function wpArchiveNotUsed(src) { return !/journeysArchive/.test(src); }

/* result */
console.log('\n' + '-'.repeat(40));
warns.forEach(w => console.log('WARN  ' + w));
fails.forEach(f => console.log('FAIL  ' + f));
console.log(fails.length ? fails.length + ' FAILED, ' + warns.length + ' warnings' : 'ALL CHECKS PASSED (' + warns.length + ' warnings)');
process.exit(fails.length ? 1 : 0);
