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

/* result */
console.log('\n' + '-'.repeat(40));
warns.forEach(w => console.log('WARN  ' + w));
fails.forEach(f => console.log('FAIL  ' + f));
console.log(fails.length ? fails.length + ' FAILED, ' + warns.length + ' warnings' : 'ALL CHECKS PASSED (' + warns.length + ' warnings)');
process.exit(fails.length ? 1 : 0);
