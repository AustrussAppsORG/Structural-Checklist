/**
 * test/ui.mjs — boots structural-checklist.html in jsdom and clicks through it
 * ---------------------------------------------------------------------------
 * Catches the failures that a parser test can't: a renamed element id, a
 * listener wired to the wrong button, a screen that renders nothing, progress
 * that doesn't add up. It runs the app's real inline JS, so it breaks when the
 * app breaks.
 *
 *   node test/ui.mjs
 *
 * pdf.js and pdf-lib are stubbed rather than loaded: this harness is about the
 * UI's wiring, and test/parsers.mjs already runs the real thing against real
 * PDFs. Neither Smartsheet nor Supabase is contacted; fetch is stubbed too.
 */
import { JSDOM } from 'jsdom';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.join(ROOT, 'structural-checklist.html');

let failures = 0;
function check(label, actual, expected){
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if(!ok) failures++;
  console.log((ok ? '  ok   ' : '  FAIL ') + label +
    (ok ? '  (' + JSON.stringify(actual) + ')'
        : '\n         expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual)));
}

/* ------------------------------------------------------------------- setup */
const src = fs.readFileSync(APP, 'utf8');
// jsdom has no network; the CDN tags are replaced by the stubs below.
const html = src.replace(/<script src="https:[^"]*"><\/script>/g, '');
// A real origin, otherwise localStorage throws for an opaque origin.
const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://local.test/' });
const w = dom.window;
const d = w.document;

function fakePdf(pages){
  return { numPages: pages, getPage: async () => ({
    rotate: 0,
    getViewport: () => ({ width: 800, height: 600, convertToViewportPoint: (x, y) => [x, y] }),
    getTextContent: async () => ({ items: [] }),
    render: () => ({ promise: Promise.resolve() })
  })};
}
w.pdfjsLib = { GlobalWorkerOptions: {}, getDocument: () => ({ promise: Promise.resolve(fakePdf(2)) }) };
w.PDFLib = {};
w.HTMLCanvasElement.prototype.getContext = () => ({});
w.fetch = async () => ({ ok: true, json: async () => ({ columns: [], rows: [] }), text: async () => '' });

const runtimeErrors = [];
w.addEventListener('error', e => runtimeErrors.push(e.message));

// Expose the app's internals so the harness can drive them directly. Keep this
// list in step with the app: a name that disappears here is a rename to notice.
const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(x => x[1]).join('\n');
const expose = '\n;Object.assign(window,{Store,AppState,CV,DV,renderJobList,renderCutList,' +
               'fileCounts,fileProgress,jobProgress,showScreen,setTabbarVisible,jobMatches,classifyAttachments,Outbox});';
try{
  w.eval(code + expose);
}catch(e){
  console.log('BOOT ERROR: ' + e.message);
  process.exit(1);
}
await new Promise(r => setTimeout(r, 200));
const click = el => el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));

/* ------------------------------------------------------------------- boot */
console.log('\nboot');
check('setup screen shown when unconfigured', d.getElementById('screen-setup').classList.contains('active'), true);

/* --------------------------------------------------------------- job list */
console.log('\njob list + search');
w.eval(`
  Store.setWorkerUrl('https://x.workers.dev'); Store.setAppKey('k');
  AppState.jobs = [
    {rowId:1, sheetId:2, workOrderId:'W-14116', zone:'UNIT 9', complete:'Not Started',
     itemTypes:'Girder Trusses', finishes:'Galvanised', designer:'N.N'},
    {rowId:3, sheetId:2, workOrderId:'W-14132', zone:'ZONE A3', complete:'Partially Complete',
     itemTypes:'Columns', finishes:'REC-Painted', totalWeightKg: 820}
  ];
  setTabbarVisible(true); showScreen('screen-jobs'); renderJobList();
`);
check('both jobs render', d.querySelectorAll('.job-card').length, 2);
check('weight chip shown', !!d.querySelector('.meta-chip.weight'), true);
w.eval("AppState.jobSearchTerm='a3 columns'; renderJobList();");
check('multi-word search across fields', d.querySelectorAll('.job-card').length, 1);
w.eval("AppState.jobSearchTerm='galv'; renderJobList();");
check('search matches finishes', d.querySelectorAll('.job-card').length, 1);
w.eval("AppState.jobSearchTerm='zzz'; renderJobList();");
check('no match shows empty state', !!d.querySelector('#jobListContainer .empty'), true);
w.eval("AppState.jobSearchTerm=''; renderJobList();");

console.log('\njob list: Completed reads the Work Order sheet');
{
  // The sheet's primary column is titled "Work Order ID", not "Primary".
  const COLS = [
    { id: 1, title: 'Work Order ID', primary: true }, { id: 2, title: 'Work Order Type' },
    { id: 3, title: 'Complete' }, { id: 4, title: 'Project & Zone Number' }, { id: 99, title: 'Something Else' }];
  const row = (id, wo, type, status, zone) => ({ id, cells: [
    { columnId: 1, value: wo }, { columnId: 2, value: type }, { columnId: 3, value: status }, { columnId: 4, value: zone }] });
  const sheetCalls = [];
  const before = w.fetch;
  w.eval("window.__seedJobs = AppState.jobs");
  w.fetch = async (url) => {
    url = String(url);
    const json = body => ({ ok: true, json: async () => body, text: async () => JSON.stringify(body) });
    if(url.includes('/sheets/8417646009601924')){
      sheetCalls.push(url);
      if(url.includes('/columns')) return json({ data: COLS });
      return json({ totalRowCount: 4, rows: [
        row(11, 'W-14100', 'Structural', 'Complete', 'OLD ZONE'),
        row(12, 'W-14150', 'Structural', 'Complete', 'NEW ZONE'),
        row(13, 'W-14160', 'FRAMECAD', 'Complete', 'FRAME ZONE'),
        row(14, 'W-14170', 'Structural', 'Partially Complete', 'OPEN ZONE')] });
    }
    return json({ columns: [], rows: [] });
  };
  click(d.querySelector('#jobListTabs button[data-list="completed"]'));
  await new Promise(r => setTimeout(r, 50));
  check('only completed structural jobs, newest work order first',
    [...d.querySelectorAll('.job-card .wo-id')].map(e => e.textContent), ['W-14150', 'W-14100']);
  check('completed jobs get the green badge', d.querySelectorAll('.job-card .badge.complete').length, 2);
  check('asks for only the job list columns, primary included',
    new URL(sheetCalls.find(u => u.includes('columnIds'))).searchParams.get('columnIds'), '1,2,3,4');
  check('completed rows carry the sheet id', w.eval("AppState.jobs[0].sheetId"), '8417646009601924');
  click(d.querySelector('#jobListTabs button[data-list="scheduled"]'));
  await new Promise(r => setTimeout(r, 50));
  check('Scheduled goes back to the report', d.querySelector('#jobListTabs button.active').dataset.list, 'scheduled');
  const n = sheetCalls.length;
  click(d.querySelector('#jobListTabs button[data-list="completed"]'));
  await new Promise(r => setTimeout(r, 50));
  check('switching back uses the loaded list, no new download', [sheetCalls.length - n, d.querySelectorAll('.job-card').length], [0, 2]);
  click(d.getElementById('btnRefreshJobs'));
  await new Promise(r => setTimeout(r, 50));
  check('Refresh downloads it again', sheetCalls.length > n, true);
  w.fetch = before;
  click(d.querySelector('#jobListTabs button[data-list="scheduled"]'));
  await new Promise(r => setTimeout(r, 50));
  // Later sections open jobs from the list seeded above.
  w.eval("AppState.jobs = window.__seedJobs; AppState.listJobs = {}; renderJobList();");
}

/* ------------------------------------------------------- attachment filter */
console.log('\nattachment filter');
const kinds = w.eval(`JSON.stringify(classifyAttachments([
  {name:'Cover Page_W-14132_x.pdf'}, {name:'Pack Label_W-14132.pdf'},
  {name:'Mapping for Work Order Weld Label.pdf'}, {name:'IN PROGRESS: x.pdf'},
  {name:'25363 ZONE A3 - CUT LENGTHS.pdf'}, {name:'25363_ZONE_A3_-_CUT_LENGTHS.pdf'},
  {name:'Combined Structural.pdf'}, {name:'notes.dxf'},
  {name:'25415-LGS-1-600 [A] BUILDING 1 - Detailer - Report - Girders.pdf'},
  {name:'22095-LGS-B1-040 (A) Unit 181 - Job Info File - Structural.pdf'}
]).map(a => a.name + '=' + a.kind))`);
check('excludes generated files and detailer reports, routes by name', JSON.parse(kinds), [
  '25363 ZONE A3 - CUT LENGTHS.pdf=cutlist',
  '25363_ZONE_A3_-_CUT_LENGTHS.pdf=cutlist',
  'Combined Structural.pdf=drawings',
  '22095-LGS-B1-040 (A) Unit 181 - Job Info File - Structural.pdf=cutlist'
]);

/* ---------------------------------------------------------- cut list screen */
console.log('\ncut list: ticks and counters');
w.eval(`
  AppState.currentJob = AppState.jobs[1];
  AppState.files = [{id:9, name:'CUT LENGTHS.pdf', kind:'cutlist'}];
  AppState.current = {name:'CUT LENGTHS.pdf', kind:'cutlist'};
  AppState.fileParsed['CUT LENGTHS.pdf'] = { kind:'cutlist', header:{}, rows:[
    {key:'C1000',mark:'C1000',label:'C1000',rev:'1',desc:'RHS_150x50x2',material:'RHS',
     size:'150x50x2.0',qty:4,lengthMm:5060,finish:'REC-Painted',comment:'',page:1},
    {key:'B1002',mark:'B1002',label:'B1002',rev:'1',desc:'RHS_150x100x4',material:'RHS',
     size:'150x50x2.0',qty:1,lengthMm:3424,finish:'REC-Painted',comment:'',page:1}
  ]};
  CV.setPdf({numPages:1}); CV.count = 1; CV.page = 1;
  showScreen('screen-cutlist'); renderCutList();
`);
check('a row per mark', d.querySelectorAll('#frameList .frame-row').length, 2);
check('every row has a tick box', d.querySelectorAll('#frameList .tickbox').length, 2);
check('counter only on the multi-piece mark', d.querySelectorAll('#frameList .counter').length, 1);

click(d.querySelectorAll('#frameList .frame-row')[1]);      // qty 1 -> ticks
check('tapping a qty-1 row completes it', w.eval("JSON.stringify(fileCounts('CUT LENGTHS.pdf'))"), '{"B1002":1}');
click(d.querySelector('#frameList .counter .plus'));
check('plus increments the multi-piece mark', w.eval("JSON.stringify(fileCounts('CUT LENGTHS.pdf'))"), '{"B1002":1,"C1000":1}');
check('partial row styled amber', d.querySelectorAll('#frameList .frame-row.partial').length, 1);
check('summary counts marks and pieces',
  [d.getElementById('doneCount').textContent, d.getElementById('totalCount').textContent,
   d.getElementById('pieceDoneCount').textContent, d.getElementById('pieceTotalCount').textContent],
  ['1', '2', '2', '5']);
click(d.querySelector('#frameList .counter .minus'));
check('minus decrements', w.eval("JSON.stringify(fileCounts('CUT LENGTHS.pdf'))"), '{"B1002":1}');

/* --------------------------------------------- cut list: unparseable sheet */
console.log('\ncut list: fallback when nothing parses');
w.eval(`
  AppState.files.push({id:10, name:'BAD CUT LENGTHS.pdf', kind:'cutlist'});
  AppState.current = {name:'BAD CUT LENGTHS.pdf', kind:'cutlist'};
  AppState.fileParsed['BAD CUT LENGTHS.pdf'] = { kind:'cutlist', header:{}, rows:[] };
  CV.count = 3; CV.page = 1; renderCutList();
`);
check('explains itself instead of going blank', !!d.querySelector('.cut-hint'), true);
check('one tick per page', d.querySelectorAll('#frameList .frame-row').length, 3);
click(d.querySelectorAll('#frameList .frame-row')[0]);   // page 1 is on screen -> ticks
check('ticking the visible page', w.eval("JSON.stringify(fileCounts('BAD CUT LENGTHS.pdf'))"), '{"PAGE 1":1}');
click(d.querySelectorAll('#frameList .frame-row')[2]);   // page 3 is not -> jumps first
check('a row for an off-screen page jumps there first', [w.eval('CV.page'), w.eval("JSON.stringify(fileCounts('BAD CUT LENGTHS.pdf'))")], [3, '{"PAGE 1":1}']);

/* --------------------------------------------------------- drawings screen */
console.log('\ndrawings: counter panel');
w.eval(`
  AppState.files.push({id:11, name:'STRUCTURAL PRODUCTION.pdf', kind:'drawings'});
  AppState.current = {name:'STRUCTURAL PRODUCTION.pdf', kind:'drawings'};
  AppState.drawingPages = [
    {page:1, key:'C1006', mark:'C1006', label:'C1006', qty:2, lengthMm:4425, weightKg:37, unitWeightKg:37, tags:['CHK DRAWING'], note:''},
    {page:2, key:'C1005', mark:'C1005', label:'C1005', qty:2, lengthMm:4425, weightKg:74, unitWeightKg:37, tags:[], note:''}
  ];
  AppState.fileParsed['STRUCTURAL PRODUCTION.pdf'] = { kind:'drawings', pages: AppState.drawingPages };
  DV.setPdf({numPages:2}); DV.count = 2; DV.page = 1;
  showScreen('screen-drawings'); updatePageTagRow(); updateCounterPanel();
`);
check('panel shows the page mark', d.getElementById('cpMark').textContent, 'C1006');
check('panel shows quantity', d.getElementById('cpQty').textContent, '2');
check('tag chip rendered', d.querySelectorAll('#pageTagRow .tag-chip').length, 1);
click(d.getElementById('cpPlus'));
check('plus counts one off', [d.getElementById('cpCount').textContent, d.getElementById('cpState').textContent], ['1', 'In progress']);
click(d.getElementById('cpPlus'));
check('reaching quantity completes the page', [d.getElementById('cpCount').textContent, d.getElementById('cpState').textContent], ['2', 'Complete']);
check('plus disabled at the cap', d.getElementById('cpPlus').disabled, true);

console.log('\ndrawings: three independent checks');
check('panel names the check being counted', d.getElementById('cpCheck').textContent, 'Plates / Plasma');
w.eval("renderCheckBar()");
check('check bar shows all three, first one active',
  [...d.querySelectorAll('#checkBar button')].map(b => [b.dataset.check, b.classList.contains('active')]),
  [['plates', true], ['beams', false], ['fab', false]]);
check('check button shows its own progress',
  d.querySelector('#checkBar button[data-check="plates"] .cp').textContent, '1 / 2 pages');
click(d.querySelector('#checkBar button[data-check="fab"]'));
w.eval("updateCounterPanel()");
check('switching check starts the page from zero',
  [d.getElementById('cpCheck').textContent, d.getElementById('cpCount').textContent, d.getElementById('cpState').textContent],
  ['Fabricated', '0', 'Not started']);
click(d.getElementById('cpPlus'));
check('counts under one check leave the others alone',
  w.eval("JSON.stringify(fileCounts('STRUCTURAL PRODUCTION.pdf'))"), '{"plates:C1006":2,"fab:C1006":1}');
check('fabricated progress is its own', d.querySelector('#checkBar button[data-check="fab"] .cp').textContent, '0 / 2 pages');
click(d.querySelector('#checkBar button[data-check="plates"]'));
w.eval("updateCounterPanel()");
check('switching back keeps the earlier count', d.getElementById('cpCount').textContent, '2');
check('counts saved before the checks existed become fabrication counts',
  w.eval("JSON.stringify(migrateDrawingCounts({'C1006':2,'beams:C1005':1}))"), '{"fab:C1006":2,"beams:C1005":1}');

/* ---------------------------------------------------------- job-wide totals */
console.log('\nprogress rollup');
// Known gap, deliberately pinned: a sheet that parsed to zero rows falls back
// to one tick per page, and those ticks do NOT roll up into the job totals
// (the file has no parsed items to total against). B1002 + C1006 x2 = 3, not
// the 4 you'd get if the fallback tick on BAD CUT LENGTHS.pdf counted. If that
// is ever fixed, this expectation moves to 4.
check('job progress across both files',
  w.eval("(function(){var p=jobProgress();return [p.items,p.itemsDone,p.pieces,p.piecesDone];})()"),
  [4, 2, 9, 3]);

console.log('\nsession metrics per check');
w.eval("AppState.sessionSnapshot = {}");
check('session names the checks it touched, in check order',
  w.eval("JSON.stringify(sessionMetrics().checks)"), '["plates","fab"]');
check('a completed page is labelled with its check',
  w.eval("sessionMetrics().completed.filter(c => c.includes('STRUCTURAL'))"), ['STRUCTURAL PRODUCTION: C1006 (Plates / Plasma)']);
check('only the Fabricated check counts as kg fabricated', w.eval("sessionMetrics().kg"), 37);

/* ------------------------------------------------ versions: which to count */
console.log('\nversions: which drawing to count against');
const APP_EMAIL = 'app@austruss.com.au', DES = 'designer@austruss.com.au';
const V = (id, day, who) => ({ id, createdAt: '2026-09-' + day + 'T00:00:00Z', createdBy: { email: who, name: who } });
const pick = (versions, note) => JSON.parse(w.eval('JSON.stringify((function(){' +
  'var p = pickWorkingVersion(' + JSON.stringify(versions) + ',' + JSON.stringify(APP_EMAIL) + ',' + JSON.stringify(note) + ');' +
  'return { base: p.base && p.base.id, newer: p.newer && p.newer.id, revised: p.revisedSinceSave }; })())'));
check('never saved: counts on the latest drawing',
  pick([V(1,'01',DES), V(2,'02',DES)], null), { base: 2, newer: null, revised: false });
check('after a save: back to the clean drawing, not the markup',
  pick([V(1,'01',DES), V(2,'02',APP_EMAIL)], { sourceId: '1' }), { base: 1, newer: null, revised: false });
check('designer revision after a save is offered and badged',
  pick([V(1,'01',DES), V(2,'02',APP_EMAIL), V(3,'03',DES)], { sourceId: '1' }), { base: 1, newer: 3, revised: true });
check('a declined revision is not offered again',
  pick([V(1,'01',DES), V(2,'02',APP_EMAIL), V(3,'03',DES), V(4,'04',APP_EMAIL)], { sourceId: '1', skipId: '3' }), { base: 1, newer: null, revised: false });
check('a revision switched to becomes the base',
  pick([V(1,'01',DES), V(2,'02',APP_EMAIL), V(3,'03',DES), V(4,'04',APP_EMAIL)], { sourceId: '3' }), { base: 3, newer: null, revised: false });
check('markup note unreadable: newest clean version before the last save',
  pick([V(1,'01',DES), V(2,'02',APP_EMAIL)], null), { base: 1, newer: null, revised: false });
check('old markup keywords are still read',
  w.eval("JSON.stringify(parseMarkupKeywords('austruss-ssc-markup ssc-source:1 ssc-skip:3'))"), '{"sourceId":"1","skipId":"3"}');
check('an ordinary PDF has no markup note', w.eval("parseMarkupKeywords('')"), null);

/* ------------------------------------------ versions: open and save wiring */
console.log('\nversions: open and save');
const calls = [];
function route(url, opts){
  url = String(url);
  calls.push({ url, method: (opts && opts.method) || 'GET' });
  const json = body => ({ ok: true, json: async () => body, text: async () => JSON.stringify(body) });
  if(url.includes('/api/users/me')) return json({ email: APP_EMAIL });
  if(url.includes('/versions')) return json({ data: [V(70,'01',DES), V(77,'02',APP_EMAIL)] });
  if(url.includes('/rows/') && url.includes('/attachments')) return json({ data: [
    { id: 77, name: 'CUT LENGTHS.pdf', attachmentType: 'FILE', createdAt: '2026-09-02T00:00:00Z' }] });
  if(url.includes('/download')) return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) };
  return json({});
}
w.fetch = async (url, opts) => route(url, opts);
// The newest app save says it was drawn from version 70.
w.pdfjsLib.getDocument = () => ({ promise: Promise.resolve(Object.assign(fakePdf(1), {
  getMetadata: async () => ({ info: { Keywords: 'austruss-ssc-markup ssc-source:70' } })
})) });
await w.eval("loadWorkingBytes({ id: 77, name: 'CUT LENGTHS.pdf', kind: 'cutlist' })");
const downloads = calls.filter(c => c.url.includes('/download')).map(c => new URL(c.url).searchParams.get('attachmentId'));
check('opening reads the markup, then downloads the clean version it names', downloads, ['77', '70']);
check('remembers which clean version the file is counted on',
  w.eval("JSON.stringify(AppState.fileSource['CUT LENGTHS.pdf'])"), '{"sourceId":70,"skipId":null}');

// Safety net: no version history (or no createdBy), and the latest version is
// one of our markups. Its note still leads back to the clean drawing.
calls.length = 0;
w.fetch = async (url, opts) => { if(String(url).includes('/versions')) throw new Error('offline'); return route(url, opts); };
w.eval("AppState.fileSource = {}");
await w.eval("loadWorkingBytes({ id: 77, name: 'CUT LENGTHS.pdf', kind: 'cutlist' })");
check('without version history, a markup still leads back to its clean source',
  calls.filter(c => c.url.includes('/download')).map(c => new URL(c.url).searchParams.get('attachmentId')), ['77', '70']);
w.fetch = async (url, opts) => route(url, opts);
w.eval("AppState.fileSource['CUT LENGTHS.pdf'] = { sourceId: 70, skipId: null }");

// Today the note lives in Supabase (ss_files), so no markup is downloaded.
calls.length = 0;
w.eval("AppState.fileSource = {}; AppState.serverFiles = { 'CUT LENGTHS.pdf': { source_id: '70', skip_id: null } }");
await w.eval("loadWorkingBytes({ id: 77, name: 'CUT LENGTHS.pdf', kind: 'cutlist' })");
check('the version note from Supabase is used; no markup is read',
  calls.filter(c => c.url.includes('/download')).map(c => new URL(c.url).searchParams.get('attachmentId')), ['70']);
w.eval("AppState.serverFiles = {}");

/* ---------------------------------------------------- counts in Supabase */
console.log('\ncounts in Supabase');
const sbPosts = [];
const sbRows = { ss_counts_latest: [], ss_files_latest: [] };
w.fetch = async (url, opts) => {
  url = String(url);
  const m = url.match(/\/rest\/v1\/([a-z_]+)/);
  if(m && opts && opts.method === 'POST'){
    sbPosts.push({ table: m[1], rows: JSON.parse(opts.body) });
    return { ok: true, text: async () => '' };
  }
  if(m && sbRows[m[1]]) return { ok: true, json: async () => sbRows[m[1]], text: async () => '' };
  return route(url, opts);
};
w.eval("localStorage.removeItem('ssc_outbox')");
const posted = table => sbPosts.filter(p => p.table === table).flatMap(p => p.rows);
w.eval("setCount('CUT LENGTHS.pdf', 'C1000', 3)");
await w.eval("flushOutbox()");
check('a tap on a cut list sends its absolute count, stage cut',
  posted('ss_counts').map(r => [r.file_name, r.stage, r.item_key, r.count, r.work_order_id]),
  [['CUT LENGTHS.pdf', 'cut', 'C1000', 3, 'W-14132']]);
sbPosts.length = 0;
w.eval("AppState.check = 'beams'; setCount('STRUCTURAL PRODUCTION.pdf', 'C1005', 1); AppState.check = 'plates'");
await w.eval("flushOutbox()");
check('a drawing tap is sent under its check',
  posted('ss_counts').map(r => [r.stage, r.item_key, r.count]), [['beams', 'C1005', 1]]);
check('outbox empty once sent', w.eval("Outbox.get().length"), 0);

// Offline: the tap waits in the outbox, then goes once the network is back.
sbPosts.length = 0;
const online = w.fetch;
w.fetch = async (url, opts) => { if(opts && opts.method === 'POST' && String(url).includes('/rest/v1/')) throw new TypeError('Failed to fetch'); return online(url, opts); };
w.eval("setCount('CUT LENGTHS.pdf', 'C1000', 4)");
await w.eval("flushOutbox()");
check('offline: the tap waits in the outbox', w.eval("Outbox.get().map(x => x.row.count)"), [4]);
check('the sync pill says so', d.getElementById('syncPillText').textContent, '1 to sync');
w.fetch = online;
await w.eval("flushOutbox()");
check('back online: it is sent and the outbox empties', [posted('ss_counts').map(r => r.count), w.eval("Outbox.get().length")], [[4], 0]);
check('the sync pill says Saved', d.getElementById('syncPillText').textContent, 'Saved');

// Loading a job: Supabase is the truth, pending taps go on top, and counts a
// tablet kept locally before the move are sent up once.
sbPosts.length = 0;
sbRows.ss_counts_latest = [
  { file_name: 'CUT LENGTHS.pdf', stage: 'cut', item_key: 'C1000', count: 5 },
  { file_name: 'STRUCTURAL PRODUCTION.pdf', stage: 'fab', item_key: 'C1006', count: 2 },
  { file_name: 'STRUCTURAL PRODUCTION.pdf', stage: 'plates', item_key: 'C1006', count: 0 }];
w.eval(`
  Store.setJobState(AppState.currentJob.rowId, { files: {
    'CUT LENGTHS.pdf': { kind: 'cutlist', counts: { C1000: 1 } },
    'OLD DRAWINGS.pdf': { kind: 'drawings', counts: { B7: 1 } } } });
  AppState.files.push({ id: 12, name: 'OLD DRAWINGS.pdf', kind: 'drawings' });
  Outbox.set([{ table: 'ss_counts', row: { work_order_id: 'W-14132', file_name: 'CUT LENGTHS.pdf', stage: 'cut', item_key: 'B1002', count: 1 } }]);
`);
w.fetch = async (url, opts) => { if(opts && opts.method === 'POST' && String(url).includes('/rest/v1/')) throw new TypeError('Failed to fetch'); return online(url, opts); };
await w.eval("loadJobCounts(AppState.currentJob)");
check('counts come from Supabase, with unsent taps on top',
  w.eval("JSON.stringify(AppState.counts['CUT LENGTHS.pdf'])"), '{"C1000":5,"B1002":1}');
check('drawing counts come back under their check; a zero is no count',
  w.eval("JSON.stringify(AppState.counts['STRUCTURAL PRODUCTION.pdf'])"), '{"fab:C1006":2}');
check('a file Supabase has nothing on keeps the tablet\'s old counts (as Fabricated)',
  w.eval("JSON.stringify(AppState.counts['OLD DRAWINGS.pdf'])"), '{"fab:B7":1}');
check('and they are queued to go up',
  w.eval("Outbox.get().filter(x => x.row.file_name === 'OLD DRAWINGS.pdf').map(x => [x.row.stage, x.row.item_key, x.row.count])"), [['fab', 'B7', 1]]);
check('a file Supabase has counts for is not overwritten by local ones',
  w.eval("Outbox.get().some(x => x.row.file_name === 'CUT LENGTHS.pdf' && x.row.item_key === 'C1000')"), false);
w.fetch = online;
await w.eval("flushOutbox()");
w.eval("AppState.files = AppState.files.filter(f => f.name !== 'OLD DRAWINGS.pdf')");

// A parsed file is recorded once for the board, and again only if it changes.
sbPosts.length = 0;
w.eval("AppState.serverFiles = {}; AppState.fileSource['STRUCTURAL PRODUCTION.pdf'] = { sourceId: 55, skipId: null }; recordFile('STRUCTURAL PRODUCTION.pdf'); recordFile('STRUCTURAL PRODUCTION.pdf')");
await w.eval("flushOutbox()");
const fileRows = posted('ss_files');
// What Supabase hands back has its keys in another order (jsonb): opening the
// file again must not record it again.
sbPosts.length = 0;
w.eval(`(function(){
  const r = AppState.serverFiles['STRUCTURAL PRODUCTION.pdf'];
  const shuffle = o => Object.keys(o).reverse().reduce((m, k) => (m[k] = o[k], m), {});
  AppState.serverFiles['STRUCTURAL PRODUCTION.pdf'] = Object.assign({}, r, { items: r.items.map(shuffle) });
  recordFile('STRUCTURAL PRODUCTION.pdf');
})()`);
await w.eval("flushOutbox()");
check('the same file with its keys reordered is not recorded again', posted('ss_files').length, 0);
check('a parsed file is recorded once, with its items and version',
  [fileRows.length, fileRows[0] && fileRows[0].kind, fileRows[0] && fileRows[0].source_id, fileRows[0] && fileRows[0].items.map(i => [i.key, i.qty])],
  [1, 'drawings', '55', [['C1006', 2], ['C1005', 2]]]);

/* ----------------------------------------------------------- end session */
console.log('\nend session');
calls.length = 0; sbPosts.length = 0;
check('End Session hidden with no session running', d.getElementById('btnEndSessionFiles').style.display, 'none');
click(d.getElementById('btnStartJob'));
check('End Session shown once a job is started', d.getElementById('btnEndSessionFiles').style.display, '');
w.eval("setCount('CUT LENGTHS.pdf', 'B1002', 1)");
await w.eval("endSession(document.getElementById('btnEndSessionFiles'))");
check('ending a session logs it once', posted('ss_session_log').length, 1);
check('nothing is uploaded to Smartsheet', calls.filter(c => c.url.includes('/upload')).length, 0);
check('the session is cleared', [w.eval("AppState.sessionStartTime"), d.getElementById('btnEndSessionFiles').style.display], [null, 'none']);
check('the outbox is flushed first', w.eval("Outbox.get().length"), 0);
w.fetch = async (url, opts) => route(url, opts);

console.log('\nsession log: before the drawing_checks column exists');
const posts = [];
w.fetch = async (url, opts) => {
  if(!String(url).includes('ss_session_log')) return route(url, opts);
  const body = JSON.parse(opts.body);
  posts.push(Object.keys(body).includes('drawing_checks'));
  return 'drawing_checks' in body
    ? { ok: false, status: 400, text: async () => '{"code":"PGRST204","message":"Could not find the \'drawing_checks\' column of \'ss_session_log\'"}' }
    : { ok: true, text: async () => '' };
};
let logErr = null;
try{ await w.eval("addSessionLogRow({ work_order_id: 'WO1', drawing_checks: 'fab' })"); }catch(e){ logErr = e.message; }
check('retries without the column instead of losing the session', [posts, logErr], [[true, false], null]);

console.log('\nruntime errors: ' + (runtimeErrors.length ? runtimeErrors.join('; ') : 'none'));
console.log(failures + ' failure(s).');
process.exit(failures || runtimeErrors.length ? 1 : 0);
