/**
 * test/board.mjs — boots operations-board.html in jsdom with Smartsheet (via
 * the Worker) and Supabase stubbed, and checks the totals, filters and the
 * per-job detail.
 *
 *   node test/board.mjs
 */
import { JSDOM } from 'jsdom';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(ROOT, 'operations-board.html'), 'utf8');
// The board runs the app's own parser, fetched from the same site.
const appHtml = fs.readFileSync(path.join(ROOT, 'structural-checklist.html'), 'utf8');

let failures = 0;
function check(label, actual, expected){
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if(!ok) failures++;
  console.log((ok ? '  ok   ' : '  FAIL ') + label +
    (ok ? '  (' + JSON.stringify(actual) + ')'
        : '\n         expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual)));
}

const REPORT = {
  columns: [{ title: 'Primary', virtualId: 1 }, { title: 'Project & Zone Number', virtualId: 2 },
            { title: 'Complete', virtualId: 3 }, { title: 'Target Delivery Date', virtualId: 4 }],
  rows: [
    { id: 101, sheetId: 9, cells: [{ virtualColumnId: 1, value: 'W-1' }, { virtualColumnId: 2, value: '25363 - Calderwood - A1' }, { virtualColumnId: 4, value: '2099-01-10' }] },
    { id: 102, sheetId: 9, cells: [{ virtualColumnId: 1, value: 'W-2' }, { virtualColumnId: 2, value: '26040 - Wagga - UNIT 9' }] },
    { id: 103, sheetId: 9, cells: [{ virtualColumnId: 1, value: 'W-3' }, { virtualColumnId: 2, value: 'Done job' }, { virtualColumnId: 3, value: 'Complete' }] }
  ]
};
const FILES = [
  { work_order_id: 'W-1', file_name: 'CUT LENGTHS.pdf', kind: 'cutlist', items: [{ key: 'C1', mark: 'C1', qty: 4 }, { key: 'B2', mark: 'B2', qty: 1 }] },
  { work_order_id: 'W-1', file_name: 'DRAWINGS.pdf', kind: 'drawings', items: [{ key: 'C1', mark: 'C1', qty: 2, page: 1 }, { key: 'B2', mark: 'B2', qty: 1, page: 2 }] }
];
const COUNTS = [
  { work_order_id: 'W-1', file_name: 'CUT LENGTHS.pdf', stage: 'cut', item_key: 'C1', count: 4, created_at: '2026-12-15T01:00:00Z' },
  { work_order_id: 'W-1', file_name: 'CUT LENGTHS.pdf', stage: 'cut', item_key: 'B2', count: 1, created_at: '2026-12-15T01:00:00Z' },
  { work_order_id: 'W-1', file_name: 'DRAWINGS.pdf', stage: 'plates', item_key: 'C1', count: 2, created_at: '2026-12-15T02:00:00Z' },
  { work_order_id: 'W-1', file_name: 'DRAWINGS.pdf', stage: 'fab', item_key: 'C1', count: 9, created_at: '2026-12-15T03:00:00Z' }
];
const ISSUES = [{ work_order_id: 'W-1', file_name: 'DRAWINGS.pdf', mark: 'B2' }];
const ATTACH = { data: [
  { id: 1, name: 'CUT LENGTHS.pdf', attachmentType: 'FILE' }, { id: 2, name: 'DRAWINGS.pdf', attachmentType: 'FILE' },
  { id: 3, name: 'GIRDERS.pdf', attachmentType: 'FILE' }, { id: 4, name: 'Cover Page_W-1.pdf', attachmentType: 'FILE' }] };

const calls = [];
const dom = new JSDOM(html, {
  runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://local.test/operations-board.html',
  beforeParse(w){
    w.localStorage.setItem('ssc_worker_url', 'https://w.test');
    w.localStorage.setItem('ssc_app_key', 'k');
    w.CSS = { escape: s => String(s).replace(/"/g, '\\"') };
    // pdf.js: every file reads as two pages with no text layer, so each
    // drawing file indexes as "Page 1", "Page 2" (qty 1) and a cut list as
    // no rows.
    w.pdfjsLib = { GlobalWorkerOptions: {}, getDocument: () => ({ promise: Promise.resolve({
      numPages: 2,
      getMetadata: async () => ({ info: {} }),
      getPage: async () => ({ rotate: 0,
        getViewport: () => ({ width: 800, height: 600, convertToViewportPoint: (x, y) => [x, y] }),
        getTextContent: async () => ({ items: [] }) })
    }) }) };
    w.fetch = async (url, opts) => {
      url = decodeURIComponent(String(url));
      calls.push({ url, method: (opts && opts.method) || 'GET', body: opts && opts.body });
      const json = b => ({ ok: true, json: async () => b, text: async () => JSON.stringify(b) });
      if(url.endsWith('structural-checklist.html')) return { ok: true, text: async () => appHtml };
      if(url.includes('/api/reports/')) return json(REPORT);
      if(url.includes('/api/users/me')) return json({ email: 'app@austruss.com.au' });
      if(url.includes('/versions')) return json({ data: [{ id: 31, createdAt: '2026-12-01T00:00:00Z', createdBy: { email: 'designer@austruss.com.au' } }] });
      if(url.includes('/download')) return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) };
      if(url.includes('/attachments')) return json(ATTACH);
      if(opts && opts.method === 'POST') return { ok: true, text: async () => '' };
      if(url.includes('ss_files_latest')) return json(FILES.filter(f => url.includes('"' + f.work_order_id + '"')));
      if(url.includes('ss_counts_latest')) return json(COUNTS.filter(f => url.includes('"' + f.work_order_id + '"')));
      if(url.includes('ss_issues')) return json(ISSUES);
      return json([]);
    };
  }
});
const w = dom.window, d = w.document;
const errors = [];
w.addEventListener('error', e => errors.push(e.message));
// Long enough for the first load and the scan of unread files.
await new Promise(r => setTimeout(r, 400));
const click = el => el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));

console.log('\nboard: scanning files nobody has opened');
const posts = calls.filter(c => c.method === 'POST').map(c => ({ url: c.url, rows: JSON.parse(c.body) }));
check('only ss_files is ever written', posts.every(p => p.url.includes('/rest/v1/ss_files')), true);
const scanned = posts.flatMap(p => p.rows).map(r => [r.work_order_id, r.file_name, r.kind, r.items.length, r.source_id, r.device]);
check('each unread file recorded once, from its clean version, as the board',
  scanned, [
    ['W-1', 'GIRDERS.pdf', 'drawings', 2, '31', 'board'],
    ['W-2', 'CUT LENGTHS.pdf', 'cutlist', 0, '31', 'board'],
    ['W-2', 'DRAWINGS.pdf', 'drawings', 2, '31', 'board'],
    ['W-2', 'GIRDERS.pdf', 'drawings', 2, '31', 'board']]);
check('files already read by a tablet are left alone',
  scanned.some(r => r[0] === 'W-1' && r[1] !== 'GIRDERS.pdf'), false);
check('generated files (Cover Page) are never read', scanned.some(r => /Cover Page/.test(r[1])), false);

console.log('\nboard: jobs and totals');
check('completed jobs are left off', [...d.querySelectorAll('.job')].map(j => j.dataset.wo), ['W-1', 'W-2']);
const bars = wo => [...d.querySelectorAll('.job[data-wo="' + wo + '"] .bar .txt')].map(t => t.textContent);
check('each stage totals pieces, a count capped at its qty, scanned files included',
  bars('W-1'), ['5 / 5 pcs · 100%', '2 / 5 pcs · 40%', '0 / 5 pcs · 0%', '2 / 5 pcs · 40%']);
check('a job nobody has opened still shows its totals', bars('W-2'), ['—', '0 / 4 pcs · 0%', '0 / 4 pcs · 0%', '0 / 4 pcs · 0%']);
check('issues are flagged on the job', d.querySelector('.job[data-wo="W-1"] .flag').textContent.trim(), '⚑ 1 issue');
check('chips count jobs by status', [...d.querySelectorAll('#chips button')].map(b => b.textContent),
  ['All2', 'Not started1', 'In progress1', 'Fabricated0']);

console.log('\nboard: filters');
click(d.querySelector('#chips button[data-f="notstarted"]'));
check('Not started shows only W-2', [...d.querySelectorAll('.job')].map(j => j.dataset.wo), ['W-2']);
click(d.querySelector('#chips button[data-f="all"]'));
const search = d.getElementById('search');
search.value = 'wagga'; search.dispatchEvent(new w.Event('input'));
check('search narrows the list', [...d.querySelectorAll('.job')].map(j => j.dataset.wo), ['W-2']);
search.value = ''; search.dispatchEvent(new w.Event('input'));

console.log('\nboard: job detail');
click(d.querySelector('.job[data-wo="W-1"] .job-row'));
await new Promise(r => setTimeout(r, 50));
const rows = [...d.querySelectorAll('.job[data-wo="W-1"] .detail table')].map(t =>
  [...t.querySelectorAll('tbody tr')].map(r => [...r.querySelectorAll('td.c')].map(c => c.textContent)));
check('cut list and drawing tables, a cell per stage', rows,
  [[['4 / 4'], ['1 / 1']], [['2 / 2', '0 / 2', '2 / 2'], ['0 / 1', '0 / 1', '0 / 1']], [['0 / 1', '0 / 1', '0 / 1'], ['0 / 1', '0 / 1', '0 / 1']]]);
check('once scanned, nothing is listed as unread',
  [...d.querySelectorAll('.job[data-wo="W-1"] .unopened li')].length, 0);
d.getElementById('onlyOpen').checked = true;
d.getElementById('onlyOpen').dispatchEvent(new w.Event('change'));
await new Promise(r => setTimeout(r, 50));
check('Only outstanding hides finished items',
  [...d.querySelectorAll('.job[data-wo="W-1"] .detail table tbody tr td b')].map(b => b.textContent), ['C1', 'B2', 'Page 1', 'Page 2']);

console.log('\nboard: a second load reads nothing again');
FILES.push(...posts.flatMap(p => p.rows));
const before = calls.filter(c => c.method === 'POST').length;
click(d.getElementById('btnRefresh'));
await new Promise(r => setTimeout(r, 300));
check('no file is read twice', calls.filter(c => c.method === 'POST').length - before, 0);

console.log('\nboard: relTime');
const now = new w.Date('2026-12-15T05:00:00Z');
check('minutes ago', w.relTime('2026-12-15T04:55:00Z', now), '5 min ago');

console.log('\nruntime errors: ' + (errors.length ? errors.join('; ') : 'none'));
console.log(failures + ' failure(s).');
process.exit(failures || errors.length ? 1 : 0);
