// Test delle parti pure dell'app: estrae i blocchi marcati da index.html e li esegue in un contesto isolato.
// Uso: node tests/run.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const html = readFileSync(fileURLToPath(new URL('../index.html', import.meta.url)), 'utf8');
function block(name){
  const a = html.indexOf('/*' + name + '-START*/'), b = html.indexOf('/*' + name + '-END*/');
  if(a < 0 || b < a) throw new Error('Blocco ' + name + ' non trovato in index.html');
  return html.slice(a, b);
}
const exportsList = ['parseRower', 'demoPacket', 'fmtTime', 'median', 'hrFilter', 'zoneTimes', 'maxHrSustained', 'decoupling', 'thinRec', 'pruneHistory',
  'buildTcx', 'recKind', 'testWatts', 'isTestRec', 'sessionComment', 'bestAvg', 'estimateRef', 'estimateHrK', 'recommend', 'planForCycle', 'PLAN8_BASE',
  'planPhases', 'buildPlan', 'planTitle', 'hrAt', 'zoneIdx', 'ytEmbed', 'ytParse', 'ytFind', 'histGroups', 'KEEP_SAMPLES',
  'rowMix', 'makeWeek', 'matRow', 'matStr', 'strDose', 'strProgress', 'rowVerdict', 'applyRowResult', 'seedLevels', 'newAdapt', 'replanWeek', 'pickToday',
  'reviewWeek', 'rollWeek', 'adDefaults', 'adWeek0', 'lvTitle', 'weekLoad', 'stepsSec', 'hrMode', 'hrSettle', 'hrNeed', 'blockAdj', 'fitHrModel', 'hmW', 'hmRepW', 'hmTrend', 'GK', 'EXS'];
const ctx = vm.createContext({ console, URL, location: { origin: 'https://example.github.io', hash: '' } });
vm.runInContext('var cfg = { hrMax: 182, hrRest: 60, weight: 80 };\n' + block('PARSER') + block('ANALYSIS') + block('COACH') + block('ADAPT') + block('GUIDE') + block('YT') +
  '\nglobalThis.T = {' + exportsList.join(',') + '};', ctx);
const T = ctx.T;

let pass = 0, fail = 0;
function test(name, fn){ try{ fn(); pass++; console.log('  ok  ' + name); }catch(e){ fail++; console.log('  NO  ' + name + '\n      ' + (e && e.message)); } }
const DAY = 864e5, NOW = Date.UTC(2026, 10, 8, 18, 0, 0);
// Campioni sintetici: [t, W, spm, passo, metri, kcal, fc]
function samples(sec, fnP, fnHr, spm){ const out = []; let dist = 0; for(let t = 0; t <= sec; t++){ const p = fnP(t); dist += 500 / (500 * Math.cbrt(2.8 / Math.max(p, 1))); out.push([t, p, spm || 22, 120, Math.round(dist), t / 60, fnHr ? fnHr(t) : 0]); } return out; }

console.log('Parser FTMS');
test('pacchetto demo letto per intero', () => {
  const dv = T.demoPacket({ spm: 24, strokes: 100, dist: 1234, pace: 125, power: 180, kcal: 50, kcalH: 900, hr: 140, t: 300 });
  const o = T.parseRower(dv);
  assert.equal(o.spm, 24); assert.equal(o.strokes, 100); assert.equal(o.dist, 1234); assert.equal(o.pace, 125);
  assert.equal(o.power, 180); assert.equal(o.kcal, 50); assert.equal(o.hr, 140); assert.equal(o.elapsed, 300); assert.equal(o.truncated, false);
});
test('pacchetto troncato: campi presenti restituiti, segnalato', () => {
  const full = T.demoPacket({ spm: 20, strokes: 5, dist: 10, pace: 130, power: 150, kcal: 1, kcalH: 800, hr: 120, t: 10 });
  const cut = new DataView(full.buffer.slice(0, 10));
  const o = T.parseRower(cut);
  assert.equal(o.truncated, true); assert.equal(o.dist, 10); assert.equal(o.power, undefined);
});
test('resistenza a 1 byte riconosciuta dalla lunghezza', () => {
  const b = new DataView(new ArrayBuffer(6)); b.setUint16(0, 0x0080, true); b.setUint8(2, 40); b.setUint16(3, 7, true); b.setUint8(5, 9);
  const o = T.parseRower(b); assert.equal(o.resistance, 9); assert.equal(o.spm, 20);
});

console.log('Filtro della frequenza cardiaca');
test('un picco isolato viene scartato', () => {
  const st = {}; assert.equal(T.hrFilter(st, 140, 0), 140); assert.equal(T.hrFilter(st, 141, 1000), 141);
  assert.equal(T.hrFilter(st, 185, 2000), null); assert.equal(T.hrFilter(st, 142, 3000), 142); assert.equal(st.rej, 1);
});
test('un salto vero confermato da tre letture viene accettato', () => {
  const st = {}; T.hrFilter(st, 100, 0);
  assert.equal(T.hrFilter(st, 130, 500), null); assert.equal(T.hrFilter(st, 131, 1000), null); assert.equal(T.hrFilter(st, 132, 1500), 132);
});
test('valori impossibili scartati', () => { const st = {}; assert.equal(T.hrFilter(st, 0, 0), null); assert.equal(T.hrFilter(st, 260, 0), null); });
test('FC massima sostenuta ignora un picco singolo', () => {
  const sm = samples(120, () => 200, (t) => t === 60 ? 199 : 160);
  assert.equal(T.maxHrSustained(sm), 160);
});

console.log('Analisi della seduta');
test('zone: 10 minuti a 140 bpm sono in zona 2 con 182/60, 150 bpm in zona 3', () => {
  const zt = T.zoneTimes(samples(600, () => 150, () => 140), T.zoneIdx);
  assert.equal(T.zoneIdx(140), 2); assert.equal(T.zoneIdx(150), 3); assert.equal(zt[2], 600);
});
test('deriva cardiaca: FC che sale del 6% a potenza costante', () => {
  const sm = samples(1500, () => 150, (t) => 130 + 8 * (t / 1500));
  const d = T.decoupling(sm, 300, 1500);
  assert.ok(d.dec > 2 && d.dec < 6, 'deriva ' + d.dec); assert.equal(d.p, 150);
});
test('deriva non calcolata se la potenza è irregolare', () => {
  const sm = samples(1500, (t) => Math.floor(t / 120) % 2 ? 250 : 100, () => 140);
  assert.equal(T.decoupling(sm, 300, 1500), null);
});
test('deriva non calcolata sotto i 10 minuti', () => { assert.equal(T.decoupling(samples(500, () => 150, () => 130), 0, 500), null); });

console.log('Storico ed esportazione');
test('storico: campioni completi solo per i 60 più recenti, mini-grafico per gli altri', () => {
  const h = []; for(let i = 0; i < 80; i++) h.push({ id: NOW - i * DAY, dur: 600, samples: samples(600, () => 150) });
  T.pruneHistory(h);
  assert.equal(h.length, 80); assert.ok(h[59].samples); assert.equal(h[60].samples, undefined); assert.ok(h[60].spark.length <= 61);
});
test('TCX: un punto per secondo, niente orari duplicati, XML con le parti obbligatorie', () => {
  const sm = samples(30, () => 160, () => 130); sm.splice(10, 0, sm[10].slice());
  const x = T.buildTcx({ id: NOW, dur: 30, dist: 120, kcal: 3, avgHr: 130, avgSpm: 22, avgP: 160, samples: sm, coach: { name: 'Fondo' }, comment: ['Prova <ok> & fine'] });
  assert.equal((x.match(/<Trackpoint>/g) || []).length, 31);
  assert.ok(x.includes('<Id>2026-11-08T18:00:00Z</Id>')); assert.ok(x.includes('<ns3:Watts>160</ns3:Watts>'));
  assert.ok(x.includes('Prova &lt;ok&gt; &amp; fine')); assert.ok(x.trim().endsWith('</TrainingCenterDatabase>'));
});

console.log('Commento di fine seduta');
const fondoRec = (id, extra) => Object.assign({ id, dur: 1500, dist: 5600, avgP: 150, avgHr: 128, avgSpm: 22, coach: { id: 'fondo', name: 'Fondo', note: 'Fondo completato.', hard: false } }, extra);
test('fondo: esito, efficienza rispetto al precedente, deriva, prossimo passo', () => {
  const prev = [fondoRec(NOW - 3 * DAY, { ef: 1.10 })];
  const rec = fondoRec(NOW, { ef: 1.18, dec: 3.2, efP: 150, zt: [0, 60, 1200, 200, 0, 0] });
  const c = T.sessionComment(rec, prev, { hrMax: 182, next: 'Prossima volta: soglia.' });
  assert.equal(c[0], 'Fondo completato.');
  assert.ok(c.some(t => /W per battito/.test(t) && /\+7%/.test(t)), c.join(' | '));
  assert.ok(c.some(t => /Deriva cardiaca 3,2%: sotto il 5%/.test(t)));
  assert.ok(c.some(t => /Zona 2 per il 82%/.test(t)));
  assert.equal(c[c.length - 1], 'Prossima volta: soglia.');
});
test('fondo sentito duro e FC oltre la massima', () => {
  const c = T.sessionComment(fondoRec(NOW, { rpe: 8, maxHr: 190 }), [], { hrMax: 182 });
  assert.ok(c.some(t => /Fatica 8 su 10 per una seduta leggera/.test(t)));
  assert.ok(c.some(t => /Hai tenuto 190 bpm/.test(t)));
});
test('test: confronto con il test precedente e recupero a 1 minuto', () => {
  const t1 = { id: NOW - 40 * DAY, dur: 1100, coach: { id: 'piano', ptype: 'test', testAvg: 200, newRef: 180 }, hrr: { d: 20, hr0: 170, hr60: 150 } };
  const t2 = { id: NOW, dur: 1100, coach: { id: 'piano', ptype: 'test', testAvg: 212, newRef: 191, note: 'Test: 212 W medi.' }, hrr: { d: 25, hr0: 172, hr60: 147 } };
  const c = T.sessionComment(t2, [t1], { hrMax: 182 });
  assert.ok(c.some(t => /\+12 W \(\+6%\)/.test(t)), c.join(' | '));
  assert.ok(c.some(t => /Recupero della FC a 1 minuto: 25 battiti/.test(t) && /contro 20/.test(t)));
});
test('voga libera senza coach', () => {
  const c = T.sessionComment({ id: NOW, dur: 900, dist: 3200, avgP: 140, avgHr: 125 }, [], {});
  assert.match(c[0], /^Voga libera: 15:00, 3200 m a 140 W medi, FC media 125\.$/);
});

console.log('Coach');
test('soglia stimata da 20 minuti costanti a 200 W', () => {
  const r = T.estimateRef([{ id: NOW - DAY, samples: samples(1300, () => 200) }], NOW);
  assert.equal(r, 190);
});
test('senza soglia propone il test', () => { assert.equal(T.recommend([], 0, 0, NOW).id, 'test'); });
test('dopo una seduta intensa di ieri propone il fondo', () => {
  const h = [{ id: NOW - 20 * 36e5, dur: 1800, coach: { id: 'soglia', hard: true } }];
  assert.equal(T.recommend(h, 200, NOW - 5 * DAY, NOW).id, 'fondo');
});
test('carico settimanale molto sopra la media del mese: fondo di scarico', () => {
  const h = [];
  for(let i = 0; i < 6; i++) h.push({ id: NOW - (i + 0.5) * DAY, dur: 2400, rpe: 8, coach: { id: 'fondo', hard: false } });
  h.push({ id: NOW - 20 * DAY, dur: 600, rpe: 3, coach: { id: 'cadenza' } });
  const r = T.recommend(h, 200, NOW - 5 * DAY, NOW);
  assert.equal(r.id, 'fondo'); assert.match(r.why, /carico/);
});
test('senza tecnica da più di 14 giorni propone la scala di frequenza', () => {
  const h = [1, 3, 5, 8].map(d => ({ id: NOW - d * DAY, dur: 1500, coach: { id: 'fondo', hard: false } }));
  assert.equal(T.recommend(h, 200, NOW - 5 * DAY, NOW).id, 'cadenza');
});
test('piano: 24 sedute, la 5.3 ha 10 ripetute 30/30', () => {
  const p = T.planForCycle(T.PLAN8_BASE, 1);
  assert.equal(p.length, 24);
  const s = p.find(x => x.id === 'w5s3'); assert.equal(s.phases.filter(x => x.kind === 'work').length, 10);
});
test('ciclo 2: fondi lunghi +15%, il resto uguale', () => {
  const a = T.planForCycle(T.PLAN8_BASE, 1), b = T.planForCycle(T.PLAN8_BASE, 2);
  const fa = a.find(x => x.id === 'w3s1'), fb = b.find(x => x.id === 'w3s1');
  assert.equal(fb.steps[1].t, 1380); assert.equal(fa.steps[1].t, 1200); assert.equal(fb.cyc, 2);
  assert.equal(a.find(x => x.id === 'w5s1').sec, b.find(x => x.id === 'w5s1').sec);
  assert.equal(T.PLAN8_BASE.find(x => x.id === 'w3s1').steps[1].t, 1200, 'il piano base non va modificato');
});
test('zone Karvonen con 182/60', () => { assert.equal(T.hrAt(0.6), 133); assert.equal(T.hrAt(0.7), 145); });

console.log('Video');
test('link YouTube riconosciuti', () => {
  assert.match(T.ytEmbed('https://youtu.be/dQw4w9WgXcQ?t=42'), /embed\/dQw4w9WgXcQ\?.*start=42/);
  assert.match(T.ytEmbed('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), /embed\/dQw4w9WgXcQ/);
  assert.equal(T.ytEmbed('https://vimeo.com/123'), null);
});
test('tempo di partenza nei formati di YouTube', () => {
  assert.equal(T.ytParse('https://youtu.be/dQw4w9WgXcQ?t=1m30s').start, 90);
  assert.equal(T.ytParse('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1h2m3s').start, 3723);
  assert.equal(T.ytParse('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=95s').start, 95);
  assert.equal(T.ytParse('https://www.youtube.com/watch?v=dQw4w9WgXcQ').start, 0);
  assert.equal(T.ytParse('https://www.youtube.com/playlist?list=PL1234abcd').list, 'PL1234abcd');
  assert.doesNotMatch(T.ytEmbed('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=abc'), /start=/);
});
test('link di YouTube trovato dentro un testo qualsiasi', () => {
  assert.equal(T.ytFind('Guarda qui https://youtu.be/dQw4w9WgXcQ?si=Ab12 bello'), 'https://youtu.be/dQw4w9WgXcQ?si=Ab12');
  assert.equal(T.ytFind('youtube.com/watch?v=dQw4w9WgXcQ.'), 'https://youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(T.ytFind('m.youtube.com/shorts/dQw4w9WgXcQ'), 'https://m.youtube.com/shorts/dQw4w9WgXcQ');
  assert.equal(T.ytFind('https://vimeo.com/123 e niente altro'), null);
  assert.equal(T.ytFind(''), null); assert.equal(T.ytFind(null), null);
});

console.log('Storico compatto');
test('storico diviso per mese, più recente per primo, con i totali', () => {
  const h = [
    { id: Date.UTC(2026, 9, 30, 18), dur: 1200, dist: 4000 },
    { id: Date.UTC(2026, 10, 8, 18), dur: 1800, dist: 6000 },
    { id: Date.UTC(2026, 10, 2, 18), dur: 600 },
    { id: Date.UTC(2025, 10, 20, 18), dur: 900, dist: 3000 }];
  const g = T.histGroups(h);
  assert.equal(g.map(x => x.key).join(' '), '2026-11 2026-10 2025-11');
  assert.equal(g[0].label, 'Novembre 2026'); assert.equal(g[0].recs.length, 2);
  assert.equal(g[0].recs[0].id, Date.UTC(2026, 10, 8, 18), 'dentro il mese, la più recente per prima');
  assert.equal(g[0].dur, 2400); assert.equal(g[0].dist, 6000);
  assert.equal(h[0].id, Date.UTC(2026, 9, 30, 18), 'lo storico originale non va riordinato');
  assert.equal(T.histGroups([]).length, 0);
});


console.log('Piano adattivo');
const prof = (o) => Object.assign(T.adDefaults('vo2'), o || {});
const W0 = T.adWeek0(NOW);
const MON = W0 + 9 * 36e5; // lunedì: settimana intera
const mkAd = (p, lv) => { const ad = T.newAdapt(p || prof(), [], MON, true); if(lv) Object.assign(ad.lv, lv); return ad; };
test('piano creato di domenica: settimana di prova corta, il blocco parte lunedì', () => {
  const ad = T.newAdapt(prof({ str: 1 }), [], NOW, true);
  assert.equal(ad.week.partial, true); assert.equal(ad.week.slots.length, 1);
  T.rollWeek(ad, [], NOW + 2 * 36e5 + DAY, true); assert.equal(ad.week.wib, 1); assert.equal(ad.week.slots.length, 4);
  assert.match(ad.reviews[0].lines[0], /^Settimana di prova/);
});
test('VO2max a 3 sedute: lunghe e brevi ogni settimana, si scambiano di blocco in blocco', () => {
  assert.deepEqual(Array.from(T.rowMix(prof(), 1)), ['vo2l', 'fondo', 'vo2s']);
  assert.deepEqual(Array.from(T.rowMix(prof(), 2)), ['vo2s', 'fondo', 'vo2l']);
});
test('massa muscolare: forza distribuita tra le sedute del vogatore, varianti A B C', () => {
  const w = T.makeWeek(prof({ goal: 'muscle', row: 2, str: 3 }), 1, 1, W0, 0);
  assert.equal(w.slots.map(s => s.t === 'forza' ? 'F' + s.sv : s.t).join(' '), 'FA sprint FB fondo FC');
});
test('scarico: tolta l\u2019ultima intensa, un fondo diventa tecnica, test in fondo alla settimana', () => {
  const w = T.makeWeek(prof({ str: 1 }), 1, 4, W0, 0);
  assert.equal(w.deload, true);
  assert.equal(w.slots.map(s => s.t).join(' '), 'vo2l forza tecnica test');
});
test('senza soglia la prima settimana parte dal test', () => {
  const w = T.makeWeek(prof({ str: 0 }), 1, 1, W0, 0, { needTest: true });
  assert.equal(w.slots[0].t, 'test'); assert.equal(w.slots.filter(s => s.t === 'vo2l' || s.t === 'vo2s').length, 1);
});
test('ripetute lunghe al livello 3: 4 \u00d7 4\u2032; nello scarico due gradini sotto', () => {
  const ad = mkAd(prof({ min: 45 }), { vo2l: 3 }), slot = { k: 'x', t: 'vo2l' };
  const s = T.matRow(ad, slot, {});
  assert.equal(s.title, 'VO2max 4 \u00d7 4\u2032'); assert.equal(s.phases.filter(p => p.kind === 'work').length, 4); assert.equal(s.lv, 3);
  assert.equal(T.matRow(ad, slot, { deload: true }).title, 'VO2max 4 \u00d7 3\u2032');
  assert.equal(T.matRow(ad, slot, { lvOff: -1 }).lv, 2);
});
test('seduta ridotta finch\u00e9 sta nel tempo disponibile', () => {
  const ad = mkAd(prof({ min: 20 }), { vo2l: 6 }), s = T.matRow(ad, { k: 'x', t: 'vo2l' }, {});
  assert.ok(s.capped); assert.ok(s.sec <= 20 * 60 * 1.2, 'durata ' + s.sec); assert.ok(s.lv < 6);
});
test('fondo: 14 + 3 \u00d7 livello minuti, nel limite del tempo; lungo pi\u00f9 lungo', () => {
  const ad = mkAd(prof({ min: 45 }), { fondo: 3 });
  assert.equal(T.matRow(ad, { k: 'a', t: 'fondo' }, {}).title, 'Fondo 23\u2032');
  assert.equal(T.matRow(ad, { k: 'b', t: 'lungo' }, {}).title, 'Fondo lungo 31\u2032');
  const ad2 = mkAd(prof({ min: 30, long: false }), { fondo: 5 });
  assert.equal(T.matRow(ad2, { k: 'c', t: 'fondo' }, {}).title, 'Fondo 22\u2032');
});
test('30/15 al livello massimo: 3 serie da 13; sprint senza fascia di watt', () => {
  const ad = mkAd(prof({ min: 60 }), { vo2s: 6, sprint: 0 });
  const v = T.matRow(ad, { k: 'a', t: 'vo2s' }, {}); assert.equal(v.phases.filter(p => p.kind === 'work').length, 39); assert.match(v.title, /3 \u00d7 13 \u00d7 30\/15/);
  const sp = T.matRow(ad, { k: 'b', t: 'sprint' }, {}), w = sp.phases.filter(p => p.kind === 'work' && p.free);
  assert.equal(w.length, 6); assert.equal(w[0].f, null); assert.equal(w[0].label, 'Sprint 1 di 6'); assert.equal(sp.noRef, true);
});
test('esito: sale se completata e nella norma, resta o scende altrimenti', () => {
  assert.equal(T.rowVerdict('vo2l', true, 85, 8), 'up');
  assert.equal(T.rowVerdict('vo2l', true, 85, 10), 'down');
  assert.equal(T.rowVerdict('vo2l', true, 60, 7), 'hold');
  assert.equal(T.rowVerdict('vo2l', true, 40, 7), 'down');
  assert.equal(T.rowVerdict('vo2l', false, 90, 6), 'hold');
  assert.equal(T.rowVerdict('fondo', true, null, 5), 'hold');
  assert.equal(T.rowVerdict('fondo', true, null, 7), 'down');
  assert.equal(T.rowVerdict('test', true, null, 9), 'hold');
});
test('livelli: un gradino a settimana per tipo, corretti se la fatica arriva dopo', () => {
  const ad = mkAd(prof(), { vo2l: 2 }); ad.week.slots = [{ k: 'a', t: 'vo2l', st: null }, { k: 'b', t: 'vo2l', st: null }];
  const a = ad.week.slots[0], b = ad.week.slots[1];
  a.lv = 2; T.applyRowResult(ad, a, { done: true, comp: 90 }, NOW);
  assert.equal(ad.lv.vo2l, 3); assert.equal(a.st, 'done');
  b.lv = 3; T.applyRowResult(ad, b, { done: true, comp: 90, rpe: 8 }, NOW + 1000);
  assert.equal(ad.lv.vo2l, 3, 'secondo salto nella stessa settimana bloccato');
  T.applyRowResult(ad, b, { done: true, comp: 90, rpe: 10 }, NOW + 1000);
  assert.equal(ad.lv.vo2l, 2, 'fatica 10: scende');
});
test('nello scarico i livelli non cambiano', () => {
  const ad = mkAd(prof(), { soglia: 4 }); ad.week.deload = true; const s = { k: 'z', t: 'soglia', st: null, lv: 2 }; ad.week.slots = [s];
  T.applyRowResult(ad, s, { done: true, comp: 95, rpe: 6 }, NOW); assert.equal(ad.lv.soglia, 4);
});
test('forza: doppia progressione su ripetute e carico, varianti a corpo libero', () => {
  let r = T.strProgress('goblet', { load: 16, reps: 12 }, 'giusto', 'muscle'); assert.equal(r.st.load, 18); assert.equal(r.st.reps, 8);
  r = T.strProgress('goblet', { load: 16, reps: 9 }, 'facile', 'muscle'); assert.equal(r.st.reps, 11); assert.equal(r.st.load, 16);
  r = T.strProgress('pushup', { v: 1, reps: 15 }, 'facile', 'muscle'); assert.equal(r.st.v, 2); assert.equal(r.st.reps, 6);
  r = T.strProgress('goblet', { load: 16, reps: 10, duro: 1 }, 'duro', 'muscle'); assert.equal(r.st.load, 14); assert.equal(r.st.duro, 0);
  r = T.strProgress('plank', { v: 0, reps: 40 }, 'giusto', 'muscle'); assert.equal(r.st.reps, 45);
  r = T.strProgress('goblet', { load: 16, reps: 10 }, 'duro', 'fat'); assert.equal(r.st.load, 16); assert.equal(r.st.duro, 1);
});
test('forza: serie e riserva per obiettivo e settimana, giornata no pi\u00f9 leggera', () => {
  assert.deepEqual(Object.assign({}, T.strDose('muscle', 3, false, false)), { sets: 4, rir: 1 });
  assert.deepEqual(Object.assign({}, T.strDose('muscle', 3, false, true)), { sets: 3, rir: 2 });
  assert.deepEqual(Object.assign({}, T.strDose('vo2', 1, true, false)), { sets: 1, rir: 3 });
});
test('seduta di forza a corpo libero: esercizi disponibili, niente doppioni', () => {
  const ad = mkAd(prof({ goal: 'muscle', eq: 'corpo' }));
  const s = T.matStr(ad, { k: 'f', t: 'forza', sv: 'A' }, { wib: 1 });
  assert.equal(s.ex.length, 5); assert.equal(s.ex[0].name, 'Squat a corpo libero'); assert.ok(s.ex.every(x => x.bw));
  const s2 = T.matStr(mkAd(prof({ goal: 'fat', eq: 'manubri' })), { k: 'g', t: 'forza', sv: 'B' }, { wib: 2 });
  assert.equal(s2.ex.length, 4); assert.equal(s2.ex[0].k, 'rdl_db'); assert.deepEqual(Array.from(s2.ex[0].range), [10, 15]);
});
test('livelli di partenza dallo storico del piano 8 settimane, meno lo stop', () => {
  const h = [{ id: NOW - 10 * DAY, dur: 1800, coach: { id: 'piano', sid: 'w7s1', ptype: 'vo2', done: true } },
    { id: NOW - 12 * DAY, dur: 1800, coach: { id: 'piano', sid: 'w7s2', ptype: 'fondo', done: true } }];
  const lv = T.seedLevels(h, NOW); assert.equal(lv.vo2l, 2); assert.equal(lv.fondo, 2); assert.equal(lv.vo2s, 0);
  assert.equal(T.seedLevels(h, NOW + 12 * DAY).vo2l, 1, 'dopo 22 giorni fermo, un gradino in meno');
});
test('oggi: niente intensa a meno di 36 ore dall\u2019ultima, check-in che cambia la proposta', () => {
  const ad = mkAd(prof({ str: 0 }));
  let p = T.pickToday(ad, { lastHardH: 20, lastStrH: 99, now: NOW });
  assert.equal(p.slot.t, 'fondo'); assert.match(p.why, /intenso/);
  p = T.pickToday(ad, { lastHardH: 72, lastStrH: 99, now: NOW, check: { s: 1, g: 1, e: 0 } });
  assert.equal(p.mode, 'swap'); assert.equal(p.slot.t, 'vo2l'); assert.equal(p.alt.t, 'fondo');
  assert.equal(T.pickToday(ad, { lastHardH: 72, now: NOW, check: { s: 0, g: 1, e: 0 } }).mode, 'rest');
  assert.equal(T.pickToday(ad, { lastHardH: 72, now: NOW, check: { s: 2, g: 2, e: 2 } }).mode, 'ok');
});
test('bilancio: due segnali di fatica anticipano lo scarico', () => {
  const ad = mkAd(prof({ str: 0 }));
  ad.week.slots.forEach((s, i) => { s.st = 'done'; s.res = { done: true, rpe: ATY(s.t) + 3, v: 'down' }; });
  const rev = T.rollWeek(ad, [], NOW + 7 * DAY, true);
  assert.ok(rev.deloadNext, rev.lines.join(' | ')); assert.equal(ad.week.wib, 4); assert.equal(ad.week.deload, true); assert.equal(ad.week.early, true);
  assert.equal(ad.reviews.length, 1); assert.equal(ad.revNew, true);
});
function ATY(t){ return { fondo: 3, lungo: 4, vo2l: 8, vo2s: 8, soglia: 7, tempo: 5, sprint: 7, test: 9, tecnica: 3, forza: 7 }[t]; }
test('dopo lo scarico blocco nuovo: le ripetute cambiano volto', () => {
  const ad = mkAd(prof({ str: 0 })); ad.week = T.makeWeek(ad.prof, 1, 4, W0, 0); ad.week.lv0 = Object.assign({}, ad.lv);
  const h = [{ id: NOW + 3 * DAY, dur: 1800, rpe: 4 }];
  T.rollWeek(ad, h, NOW + 7 * DAY, true);
  assert.equal(ad.week.block, 2); assert.equal(ad.week.wib, 1); assert.equal(ad.week.slots[0].t, 'vo2s');
});
test('settimana normale: si passa alla successiva del blocco', () => {
  const ad = mkAd(prof({ str: 0 })), h = [{ id: NOW + 2 * DAY, dur: 1500, rpe: 4 }];
  T.rollWeek(ad, h, NOW + 7 * DAY, true); assert.equal(ad.week.wib, 2); assert.equal(ad.week.block, 1);
  assert.equal(T.rollWeek(ad, h, NOW + 7 * DAY + 3 * 36e5, true), null, 'stessa settimana: nessun cambio');
});
test('fermo pi\u00f9 di due settimane: un gradino sotto e blocco nuovo', () => {
  const ad = mkAd(prof({ str: 0 }), { vo2l: 3, fondo: 4 }); const h = [{ id: NOW - 20 * DAY, dur: 1500 }];
  const rev = T.rollWeek(ad, h, NOW + 7 * DAY, true);
  assert.equal(ad.lv.vo2l, 2); assert.equal(ad.lv.fondo, 3); assert.equal(ad.week.wib, 1); assert.match(rev.lines.join(' '), /Fermo da/);
});
test('cambio di profilo a settimana in corso: le sedute fatte restano', () => {
  const ad = mkAd(prof({ str: 0 })); ad.week.slots[0].st = 'done';
  ad.prof = Object.assign({}, ad.prof, { goal: 'endurance' }); T.replanWeek(ad, NOW, true);
  assert.equal(ad.week.slots[0].t, 'vo2l'); assert.equal(ad.week.slots[0].st, 'done');
  assert.deepEqual(Array.from(ad.week.slots.slice(1).map(s => s.t)), ['lungo', 'soglia', 'fondo']);
});
console.log('Il cuore comanda');
// Con FC massima 182 e a riposo 60: zona 4 158–170, zona 5 170–182.
const W = (hrz, dur, o) => Object.assign({ kind: 'work', hrz, dur, f: [0.6, 0.7] }, o || {});
test('chi comanda: fasi costanti il cuore, ripetute lunghe i richiami finali, brevi e sprint i watt', () => {
  assert.equal(T.hrMode(W(2, 1200)), 'steer'); assert.equal(T.hrMode(W(3, 480)), 'steer'); assert.equal(T.hrMode(W(4, 300)), 'steer'); assert.equal(T.hrMode(W(4, 1200)), 'steer');
  assert.equal(T.hrMode(W(4, 240)), 'cue'); assert.equal(T.hrMode(W(5, 240)), 'cue'); assert.equal(T.hrMode(W(5, 300)), 'cue');
  assert.equal(T.hrMode(W(5, 30)), null); assert.equal(T.hrMode(W(5, 120)), null); assert.equal(T.hrMode(W(3, 120)), null);
  assert.equal(T.hrMode(W(5, 240, { free: true })), null); assert.equal(T.hrMode(W(1, 600, { kind: 'warm' })), null); assert.equal(T.hrMode(null), null);
});
test('quando la FC è assestata: 2 minuti nel fondo, 2½ in soglia, ultimi 1½–2½ minuti nelle ripetute', () => {
  assert.equal(T.hrSettle(W(2, 1200)), 120); assert.equal(T.hrSettle(W(4, 600)), 150);
  assert.equal(T.hrSettle(W(5, 180)), 90); assert.equal(T.hrSettle(W(5, 240)), 120); assert.equal(T.hrSettle(W(5, 300)), 150);
});
test('correzione dei watt proporzionale alla distanza dalla zona, limitata', () => {
  assert.equal(T.hrNeed(164, 158, 170, 60, 0.08), 1);
  assert.equal(T.hrNeed(140, 158, 170, 60, 0.08), 1.08);
  assert.equal(T.hrNeed(190, 158, 170, 60, 0.08), 0.92);
  assert.ok(Math.abs(T.hrNeed(158, 158, 170, 60, 0.08) - 104 / 98) < 1e-9);
});
test('fine ripetuta: in zona 4 passo proporzionale, in zona 5 passi piccoli, tetto e pavimento', () => {
  assert.equal(T.blockAdj(1, 150, 158, 170, 60, 4, true), 1.08);
  assert.equal(T.blockAdj(1, 154, 158, 170, 60, 4, true), 1.06);
  assert.equal(T.blockAdj(1, 160, 170, 182, 60, 5, true), 1.04);
  assert.equal(T.blockAdj(1, 166, 170, 182, 60, 5, true), 1.02);
  assert.equal(T.blockAdj(1.19, 150, 170, 182, 60, 5, true), 1.2);
  assert.equal(T.blockAdj(1, 150, 158, 170, 60, 4, false), 1, 'watt chiesti non tenuti: non si alza');
  assert.equal(T.blockAdj(1, 175, 158, 170, 60, 4, true), 0.96);
  assert.equal(T.blockAdj(0.81, 175, 158, 170, 60, 4, true), 0.8);
  assert.equal(T.blockAdj(1, 180, 170, 179, 60, 5, true), 0.96, 'zona 5: oltre la massima − 3 si alleggerisce');
  assert.equal(T.blockAdj(1, 179, 170, 179, 60, 5, true), 1, 'zona 5: alla massima − 3 si resta');
  assert.equal(T.blockAdj(1.04, 165, 158, 170, 60, 4, true), 1.04, 'in zona: invariato');
  assert.equal(T.blockAdj(1, 0, 158, 170, 60, 4, true), 1, 'senza FC: invariato');
});
test('sedute del piano: soglia guidata dal cuore, 4 \u00d7 4\u2032 con richiami finali, 30/15 sui watt', () => {
  const modes = (t, lv) => { const ad = mkAd(prof({ min: 60 }), { [t]: lv }); return Array.from(new Set(T.matRow(ad, { k: 'x', t }, {}).phases.filter(p => p.kind === 'work' && p.hrz >= 4).map(p => T.hrMode(p)))); };
  assert.deepEqual(modes('soglia', 0), ['steer']);
  assert.deepEqual(modes('vo2l', 3), ['cue']);
  assert.deepEqual(modes('vo2s', 2), [null]);
});
console.log('Modello cuore-potenza');
// Sedute sintetiche: FC che insegue a + b·W (+ scarto del giorno) con costante tau, rumore di misura, al secondo.
function hmSess(id, a, b, tau, day, noise, seed){
  let x = seed, hr = 70; const rnd = () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; };
  const prof = [[300, 90], [480, 165], [180, 70], [480, 165], [180, 70], [600, 125], [240, 210], [180, 70]], sm = []; let t = 0;
  for(const [d, w] of prof) for(let i = 0; i < d; i++, t++){ const W = w * (1 + (rnd() - 0.5) * 0.08); hr += (a + b * W + day - hr) * (1 - Math.exp(-1 / tau)); sm.push([t, Math.round(W), 22, 120, 0, 0, Math.round(hr + (rnd() - 0.5) * 2 * noise * 1.7)]); }
  return { id, samples: sm };
}
test('modello: ritrova pendenza, costante di tempo e scarto da sedute con scarti del giorno diversi', () => {
  const h = [0, 1, 2, 3, 4].map(i => hmSess(NOW - (i * 3 + 1) * DAY, 55, 0.58, 60, [3, -4, 1, 5, -2][i], 1.5, 11 + i));
  const m = T.fitHrModel(h, NOW);
  assert.ok(!m.why, 'modello mancante: ' + m.why);
  assert.ok(Math.abs(m.b - 0.58) < 0.03, 'b ' + m.b); assert.ok(Math.abs(m.tau - 60) <= 10, 'tau ' + m.tau); assert.ok(Math.abs(m.a - 55.5) < 3, 'a ' + m.a);
  assert.equal(m.n, 5); assert.ok(m.sd < 2.5, 'sd ' + m.sd);
});
test('modello: si forma anche dai campioni sfoltiti come li salva l\u2019app (uno ogni 4 s, da t = 1)', () => {
  const thin = (r) => { r.samples = r.samples.map(x => [x[0] + 1].concat(x.slice(1))).filter((_, i) => i % 4 === 0); return r; };
  const m = T.fitHrModel([0, 1, 2].map(i => thin(hmSess(NOW - (i + 1) * DAY, 60, 0.55, 50, [2, -2, 0][i], 1.5, 21 + i))), NOW);
  assert.ok(!m.why, 'modello mancante: ' + m.why); assert.ok(Math.abs(m.b - 0.55) < 0.04, 'b ' + m.b); assert.equal(m.n, 3);
});
test('modello: una sola seduta non basta; cardio che non segue i watt scartato come rumore', () => {
  assert.equal(T.fitHrModel([hmSess(NOW - DAY, 55, 0.58, 60, 0, 1.5, 3)], NOW).why, 'pochi');
  const bad = [0, 1, 2].map(i => { const r = hmSess(NOW - (i + 1) * DAY, 55, 0.58, 60, 0, 1.5, 5 + i); r.samples.forEach((x, j) => { x[6] = 120 + ((j * 7919) % 40); }); return r; });
  assert.equal(T.fitHrModel(bad, NOW).why, 'rumore');
});
test('modello: watt di regime e watt costanti per arrivare alla FC giusta a fine ripetuta', () => {
  const m = { a: 55, b: 0.5, tau: 60 };
  assert.equal(T.hmW(m, 155, 0), 200); assert.equal(T.hmW(m, 155, 5), 190);
  assert.ok(Math.abs(T.hmRepW(m, 155, 100, 6000, 0) - 200) < 1e-6, 'ripetuta lunghissima = regime');
  const w = T.hmRepW(m, 155, 100, 120, 0), e = Math.exp(-2);
  assert.ok(Math.abs(55 + 0.5 * (w + (100 - w) * e) - 155) < 1e-9, 'a fine ripetuta la FC prevista è 155'); assert.ok(w > 200);
});
test('andamento a FC fissa: niente con soli scarti del giorno, +15 W se il cuore scende di 9 battiti in un mese', () => {
  const mk = (f) => ({ b: 0.6, pts: Array.from({ length: 8 }, (_, i) => ({ id: NOW - (32 - i * 4) * DAY, a: f(i * 4) })) });
  assert.equal(T.hmTrend(mk((d) => 60 + [4, -3, 5, -4, 2, -5, 3, 0][d / 4])), null);
  const tr = T.hmTrend(mk((d) => 69 - 0.32 * d + [0.5, -0.5, 0.3, -0.2, 0.4, -0.6, 0.2, 0][d / 4]));
  assert.ok(tr && tr.d >= 13 && tr.d <= 17, JSON.stringify(tr)); assert.equal(tr.days, 28);
});

console.log('Guida visiva');
const guides = []; for(const k of Object.keys(T.EXS)) if(T.EXS[k].eq === 'corpo') T.EXS[k].v.forEach((n, v) => guides.push({ n, k, v, g: T.GK.guideOf(k, v) }));
const hyp = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]), cycle = (g) => g.seq.reduce((a, s) => a + s[1], 0);
test('ogni variante a corpo libero ha figura, tre passi, muscoli e almeno un confronto; gli altri esercizi no', () => {
  assert.equal(guides.length, 25);
  for(const x of guides){
    assert.ok(x.g, x.n + ': manca la guida'); assert.equal(T.GK.GUIDE[x.k].length, T.EXS[x.k].v.length, x.k);
    assert.equal(x.g.steps.length, 3, x.n); assert.ok(x.g.marks ? x.g.marks.length === 3 : x.g.tags.length === 3, x.n);
    assert.ok(x.g.mus.every(m => T.GK.GMUS[m]), x.n); assert.ok(x.g.err.some(e => e.ok) && x.g.err.some(e => !e.ok), x.n);
    assert.ok(x.g.poses[x.g.key] && x.g.seq.every(s => x.g.poses[s[0]] && s[1] > 0 && s[2]), x.n);
  }
  assert.equal(T.GK.guideOf('goblet', 0), null); assert.equal(T.GK.guideOf('squat_cl', 9), null);
});
test('figure: arti di lunghezza costante, niente sotto il pavimento, piedi appoggiati fermi, ciclo che si chiude', () => {
  for(const { n, g } of guides){
    const tot = cycle(g); let prev = null, cnt = 0;
    for(let i = 0; i <= 120; i++){
      const f = T.GK.gFrame(g, tot * i / 120), parts = T.GK.gParts(g, f.pose, { marks: true });
      assert.ok(!parts.some(p => /NaN|undefined/.test(String(p[1]))), n + ': tracciato non valido');
      if(cnt) assert.equal(parts.length, cnt, n + ': numero di parti variabile'); cnt = parts.length;
      if(f.pose.flat) continue;
      const J = T.GK.gSolve(f.pose);
      for(const s of ['N', 'F']){
        assert.ok(Math.abs(hyp(J.hip, J['kn' + s]) - 24) < 0.05, n + ': coscia');
        assert.ok(Math.abs(hyp(J['kn' + s], J['an' + s]) - 24) < 1, n + ': gamba ' + hyp(J['kn' + s], J['an' + s]).toFixed(2) + ' al fotogramma ' + i);
        assert.ok(Math.abs(hyp(J['el' + s], J['ha' + s]) - 15) < 0.05, n + ': avambraccio');
        for(const q of ['kn', 'an', 'to', 'he', 'el', 'ha']) assert.ok(J[q + s][1] > 0.4, n + ': ' + q + s + ' sotto il pavimento (' + J[q + s][1].toFixed(1) + ')');
        // Mano appoggiata: la mano disegnata sta dove deve, il braccio non è più corto della distanza.
        if(Array.isArray(f.pose['h' + s])) assert.ok(hyp(J['ha' + s], f.pose['h' + s]) < 1, n + ': mano staccata di ' + hyp(J['ha' + s], f.pose['h' + s]).toFixed(1));
        // Punta a terra in due fotogrammi di fila: non scivola.
        if(prev && J['to' + s][1] <= 1.01 && prev['to' + s][1] <= 1.01) assert.ok(hyp(J['to' + s], prev['to' + s]) < 0.05 || i === 120, n + ': il piede scivola');
      }
      prev = J;
    }
    const a = T.GK.gFrame(g, 0).pose, b = T.GK.gFrame(g, tot - 1e-6).pose;
    if(!a.flat){ const A = T.GK.gSolve(a), B = T.GK.gSolve(b), c = (b.cam || 0) - (a.cam || 0); for(const q of ['hip', 'sh', 'knN', 'toF']) assert.ok(hyp([A[q][0] + c, A[q][1]], B[q]) < 0.1, n + ': salto a fine ciclo in ' + q); }
  }
});
test('figure: i tempi della variante sono quelli scritti nel nome', () => {
  const dur = (g, re) => { let m = 0; for(let t = 0; t < cycle(g); t += 0.05){ const f = T.GK.gFrame(g, t); if(re.test(f.label)) m = Math.max(m, f.dur); } return m; };
  for(const x of guides){
    if(/discesa in 3″/.test(x.n)) assert.ok(Math.abs(dur(x.g, /in 3″/) - 3) < 0.3, x.n);
    if(/2″/.test(x.n)) assert.ok(Math.abs(dur(x.g, /ermo 2″/) - 2) < 0.3, x.n);
  }
});
test('forza: indicazione propria per le varianti che cambiano movimento', () => {
  const ad = mkAd(prof({ goal: 'muscle', eq: 'corpo' })); ad.ex = { ponte: { v: 3, reps: 10 } };
  assert.match(T.matStr(ad, { k: 'f', t: 'forza', sv: 'A' }, { wib: 1 }).ex.find(x => x.k === 'ponte').cue, /bacino va indietro/);
});
console.log('\n' + pass + ' superati, ' + fail + ' falliti');
process.exit(fail ? 1 : 0);
