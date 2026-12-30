// 🗓 월말평가 리포트 데이터 — 월말평가(cfg.kind = "monthly") 한 번 + 그 달의 데일리테스트·숙제·출결·다시 도전 기록
// 성취도·성실도 계산식은 리포트에 그대로 적어 보여 줌. 기록이 없는 항목은 0점으로 치지 않고 계산에서 뺌.
import { sql, dtStand } from "./_db.js";
import { scoreExam, rxOf, baseName } from "./_mock.js";

export const isMonthly = e => !!(e && (e.cfg || {}).kind === "monthly");
const r1 = v => Math.round(v * 10) / 10, pc = (a, b) => (b ? r1(a / b * 100) : null), avg = L => (L.length ? r1(L.reduce((s, v) => s + v, 0) / L.length) : null);
const kd = v => new Date(new Date(v).getTime() + 9 * 3600e3).toISOString().slice(0, 10);
export const PARTS = ["듣기·독해", "어휘", "어법"];
/* 부르는 이름: 김서윤→서윤이, 박지호→지호, 남궁민→민이 */
const TWO = ["남궁", "선우", "황보", "제갈", "사공", "독고", "서문"];
export function callName(full) { const b = baseName(full), s = b.length >= 3 && TWO.includes(b.slice(0, 2)) ? b.slice(2) : b.length >= 3 ? b.slice(1) : b.length === 2 ? b.slice(1) : b; return s || b; }
const bat = s => { const c = String(s || "").charCodeAt(String(s || "").length - 1); return c >= 0xAC00 && c <= 0xD7A3 && (c - 0xAC00) % 28 > 0; };
export const kid = full => { const n = callName(full); return bat(n) ? n + "이" : n; };          // 서윤이 / 지호
const D9 = s => /\d$/.test(s), eun = s => D9(s) ? s + " 단어는" : s + (bat(s) ? "은" : "는"), iga = s => D9(s) ? s + " 단어가" : s + (bat(s) ? "이" : "가"), eul = s => s + (bat(s) ? "을" : "를");

/* 반 전체의 한 달 기록을 한 번에 읽음 */
export async function loadMonth(exam) {
  const cfg = exam.cfg || {}, m = /^\d{4}-\d{2}$/.test(cfg.month || "") ? cfg.month : String(exam.day).slice(0, 7), a = m + "-01", z = m + "-31", cid = Number(exam.class_id);
  const from = a + "T00:00:00+09:00", nx = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5), 1)).toISOString().slice(0, 10) + "T00:00:00+09:00";
  const mem = (await sql`select student from hw_members where class_id = ${cid}`).map(x => x.student);
  const [att, hw, tries] = await Promise.all([
    sql`select student, day, status, memo from hw_attend where class_id = ${cid} and day between ${a} and ${z} order by day`,
    sql`select i.id, i.day, i.title, k.student, k.status, k.score from hw_items i join hw_checks k on k.item_id = i.id where i.class_id = ${cid} and i.day between ${a} and ${z} order by i.day, i.id`,
    sql`select student, unit_id, part, part_name, scope, total, coalesce(score, correct)::float as c, secs, created_at from attempts
        where student = any(${mem}) and scope <> '동형' and total > 0 and created_at >= ${from}::timestamptz and created_at < ${nx}::timestamptz`]);
  return { m, cid, cls: exam.cls || "", mem, att, hw, tries };
}
const HV = h => (h.status === "done" ? 1 : h.status === "none" ? 0 : h.status === "part" ? (h.score != null ? Math.max(0, Math.min(100, Number(h.score))) / 100 : 0.5) : null);   // skip = 면제 → 뺌
const AV = { on: 1, late: 0.5, absent: 0 };
function sincerity(M, st) {
  const hw = M.hw.filter(h => h.student === st).map(h => ({ ...h, v: HV(h) })).filter(h => h.v != null), at = M.att.filter(x => x.student === st), av = at.filter(x => AV[x.status] != null);
  const hp = hw.length ? r1(hw.reduce((s, h) => s + h.v, 0) / hw.length * 100) : null, ap = av.length ? r1(av.reduce((s, x) => s + AV[x.status], 0) / av.length * 100) : null;
  const idx = hp != null && ap != null ? r1(hp * 0.6 + ap * 0.4) : hp != null ? hp : ap;
  const n = k => at.filter(x => x.status === k).length;
  return { idx, hwPct: hp, hwN: hw.length, hwDone: hw.filter(h => h.v >= 1).length, attPct: ap, on: n("on"), late: n("late"), absent: n("absent"), etc: n("etc"), hw, at };
}

/* 석차·평균을 낼 묶음. cfg.pool이 켜져 있으면 같은 달에 같은 문항·정답으로 본 다른 반의 확정 답안과 한 달 기록까지 합침 */
const sig = e => JSON.stringify(((e.cfg || {}).items || []).map(i => [String(i.n), String(i.a || ""), Number(i.p) || 0, i.g || "", i.fx || "", i.fo || ""]).sort((a, b) => (a[0] < b[0] ? -1 : 1)));
// cfg.late = 편지를 보낸 뒤 늦게 등록한 학생. 그 학생 편지에만 그 답안을 넣고, 다른 학생들의 석차·평균은 처음 보낸 그대로 둠
const lateOf = e => (Array.isArray((e.cfg || {}).late) ? e.cfg.late : []);
export async function prepMonth(exam, sheets) {
  const own = lateOf(exam), X = await prepBase(exam, sheets.filter(s => !own.includes(s.student)));
  if (own.length) { X.late = {}; for (const st of own) if (sheets.some(s => s.confirmed && s.student === st)) X.late[st] = await prepBase(exam, sheets.filter(s => s.student === st || !own.includes(s.student))); }
  return X;
}
async function prepBase(exam, sheets) {
  const M = await loadMonth(exam); if (!(exam.cfg || {}).pool) return { S: scoreExam(exam, sheets), M, pool: null };
  const cand = await sql`select e.*, c.name as cls from mock_exams e left join hw_classes c on c.id = e.class_id where e.cfg->>'kind' = 'monthly' and e.id <> ${exam.id} and e.class_id <> ${exam.class_id} order by e.day, e.id`;
  const mine = sig(exam), own = sheets.filter(s => s.confirmed), seen = new Set(own.map(s => s.student)), all = [...own], by = [{ cls: exam.cls || "", n: own.length, day: exam.day }], skip = [];
  for (const e of cand.filter(e => ((e.cfg || {}).month || String(e.day).slice(0, 7)) === M.m)) {
    if (sig(e) !== mine) { if (e.title === exam.title) skip.push(e.cls || ""); continue; }   // 문항·정답·배점이 하나라도 다르면 합치지 않음
    const sh = (await sql`select student, marks, subs, confirmed from mock_sheets where exam_id = ${e.id} and confirmed`).filter(s => !seen.has(s.student) && !lateOf(e).includes(s.student)); if (!sh.length) continue;
    sh.forEach(s => { seen.add(s.student); all.push(s); }); by.push({ cls: e.cls || "", n: sh.length, day: e.day });
    const O = await loadMonth(e), had = new Set(M.mem);
    M.tries = M.tries.concat(O.tries.filter(t => !had.has(t.student))); M.att = M.att.concat(O.att); M.hw = M.hw.concat(O.hw); M.mem = [...new Set(M.mem.concat(O.mem))];
  }
  if (by.length > 1) { M.group = M.mem; by.sort((a, b) => String(a.day).localeCompare(String(b.day))); }
  return { S: scoreExam(exam, all), M, pool: by.length > 1 ? { n: all.length, by: by.map(({ cls, n }) => ({ cls, n })) } : null, skip };
}
/* 두 반을 합쳤으면 '반 평균'을 '전체 평균'으로 */
const poolWord = s => String(s).replace(/반 친구/g, "예비고1 친구").replace(/반에서 /g, "전체에서 ").replace(/(^|[^가-힣])반(?= )/g, "$1전체");
const deepWord = v => (typeof v === "string" ? poolWord(v) : Array.isArray(v) ? v.map(deepWord) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deepWord(x)])) : v);

/* 학생 한 명. X = prepMonth 결과(여러 명을 한 번에 만들 때) */
export async function monthlyData(exam, sheets, student, X) {
  X = X || await prepMonth(exam, sheets); X = (X.late && X.late[student]) || X; const { S, M, pool } = X;
  if (!sheets.some(s => s.confirmed && s.student === student)) return null;
  const me = S.per.find(p => p.student === student); if (!me) return null;
  const nm = kid(student), mon = +M.m.slice(5), num = v => Number(v) || 0;
  const P = r => (PARTS.includes(r.it.g) ? r.it.g : "듣기·독해");
  const sumOf = (rows, f, c) => {   // c = 맞힌 개수 기준(유형별), 아니면 배점 기준(영역 점수)
    const L = rows.filter(f); return { n: L.length, ok: L.filter(r => r.ok).length, pct: c ? pc(L.filter(r => r.ok).length, L.length) : pc(L.reduce((s, r) => s + r.got, 0), L.reduce((s, r) => s + r.max, 0)) }; };
  const rk = (v, L) => (v == null || !L.length ? null : 1 + L.filter(x => x > v + 1e-9).length), tie = (v, L) => L.filter(x => Math.abs(x - v) < 1e-9).length > 1;
  const stat = (f, ct) => { const o = sumOf(me.rows, f, ct), L = S.per.map(p => sumOf(p.rows, f, ct).pct).filter(v => v != null), c = avg(L); return { ...o, cls: c, gap: o.pct == null || c == null ? null : r1(o.pct - c), rank: rk(o.pct, L), tie: tie(o.pct, L), of: L.length, top: L.length ? Math.max(...L) : null, dist: L.slice().sort((a, b) => a - b) }; };
  const lean = ({ dist, ...o }) => o;
  const cls = f => avg(S.per.map(p => sumOf(p.rows, f).pct).filter(v => v != null));
  const one = r => ({ n: r.it.n, ok: r.ok, mark: r.mark || "", a: String(r.it.a || ""), rate: S.itemRate[r.it.n], k: r.it.k || "", q: P(r) === "어휘" ? String(r.it.q || "") : "", e: String(r.it.e || ""), o: r.it.o || "" });
  const grp = (key, order, base) => { const K = order || [...new Set(S.per[0].rows.filter(base).map(key))]; return K.map(k => { const f = r => base(r) && key(r) === k, o = lean(stat(f, 1)); return o.n ? { k, ...o, items: me.rows.filter(f).map(one) } : null; }).filter(Boolean); };

  // ── 월말평가 ──
  const parts = PARTS.map(k => ({ k, ...stat(r => P(r) === k) })).filter(p => p.n);
  const mean = p => avg(PARTS.map(k => sumOf(p.rows, r => P(r) === k)).filter(o => o.n).map(o => o.pct)), means = S.per.map(mean), myMean = mean(me);
  const read = grp(r => r.it.d || "대의파악", ["듣기", "대의파악", "세부정보", "어법·어휘", "빈칸추론", "간접쓰기", "장문독해"], r => P(r) === "듣기·독해");
  const vocab = grp(r => r.it.u || "", null, r => P(r) === "어휘").sort((a, b) => a.k.localeCompare(b.k));
  const units = [...new Set(me.rows.filter(r => P(r) === "어법").map(r => r.it.u || ""))].sort().map(u => { const L = me.rows.filter(r => P(r) === "어법" && r.it.u === u), ok = L.filter(r => r.ok).length;
    return { u, pages: ((exam.cfg.units || {})[u] || ""), ok, n: L.length, lv: ok === L.length ? 2 : ok >= L.length * 0.6 ? 1 : 0, items: L.map(one), ...(({ pct, cls, gap, rank, tie, of }) => ({ pct, cls, gap, rank, tie, of }))(stat(r => P(r) === "어법" && r.it.u === u)) }; });
  const kinds = grp(r => (r.it.d || "") + "|" + (r.it.k || ""), null, r => P(r) === "듣기·독해").map(({ items, k, ...o }) => ({ ...o, d: k.split("|")[0], k: k.split("|")[1] }));
  const og = o => { const f = r => P(r) === "어법" && r.it.o === o, x = sumOf(me.rows, f); return x.n ? { ...x, cls: cls(f) } : null; };
  const same = og("same"), vari = og("var");
  const rate = r => S.itemRate[r.it.n], few = S.n >= 5;
  const tag = r => ({ n: r.it.n, part: P(r), k: r.it.k || "", u: r.it.u || "", p: num(r.it.p), rate: rate(r), okN: S.per.filter(p => p.rows.find(x => x.it.n === r.it.n).ok).length, w: P(r) === "어휘" ? String(r.it.q || "") : "" });
  const shine = few ? me.rows.filter(r => r.ok && r.it.fx !== "all" && rate(r) != null && rate(r) <= 45).sort((a, b) => rate(a) - rate(b)).slice(0, 4).map(tag) : [];
  const first = few ? me.rows.filter(r => !r.ok && rate(r) >= 70).sort((a, b) => rate(b) - rate(a)).slice(0, 6).map(tag) : [];
  const blank = me.rows.filter(r => !r.mark).length;

  // ── 한 달 기록 ──
  const inM = d => String(d).slice(0, 7) === M.m;
  const dts = (await dtStand(student, null, M.group).catch(() => [])).filter(d => (M.group || !M.cls || d.cls === M.cls) && inM(d.day) && d.done).map(d => ({ no: d.no, day: d.day, p: d.p100, avg: d.avg100, rank: d.rank, n: d.n })).sort((a, b) => a.day.localeCompare(b.day) || a.no.localeCompare(b.no));
  const dtAvg = avg(dts.map(d => d.p)), dtCls = avg(dts.map(d => d.avg).filter(v => v != null));
  let grow = null; if (dts.length >= 4) { const h = Math.floor(dts.length / 2), g = L => avg(L.map(d => d.p - (d.avg ?? 0))); grow = { raw: r1(avg(dts.slice(-h).map(d => d.p)) - avg(dts.slice(0, h).map(d => d.p))), rel: r1(g(dts.slice(-h)) - g(dts.slice(0, h))) }; }
  const sin = sincerity(M, student), clsSin = avg(M.mem.map(s => sincerity(M, s).idx).filter(v => v != null));
  const ach = { idx: dtAvg != null ? r1((dtAvg + myMean) / 2) : myMean, dtAvg, dtCls, exam: myMean, examCls: avg(means), dtN: dts.length };
  ach.cls = dtCls != null ? r1((dtCls + ach.examCls) / 2) : ach.examCls;
  const DT = dtMonth(M), my = DT[student] || {}, all = Object.values(DT);
  const dtRank = my.avg != null ? { rank: rk(my.avg, all.map(x => x.avg)), of: all.length } : null;
  const dtParts = DTP.map(([k, n]) => { const v = (my.p || {})[k], L = all.map(x => x.p[k]).filter(x => x != null), c = avg(L); return v == null ? null : { k: n, pct: v, cls: c, gap: r1(v - c), rank: rk(v, L), of: L.length }; }).filter(Boolean);
  const achOf = (st, m0) => { const a = DT[st] && DT[st].avg; return a != null ? (a + m0) / 2 : m0; }, achL = S.per.map(p => r1(achOf(p.student, mean(p))));
  ach.rank = rk(r1(achOf(student, myMean)), achL); ach.of = achL.length;
  const sinL = M.mem.map(s => sincerity(M, s).idx).filter(v => v != null);
  const T = M.tries.filter(t => t.student === student), again = T.filter(t => t.scope === "재시험" || /^오답노트/.test(t.part_name || ""));
  const sum = (L, f) => Math.round(L.reduce((s, x) => s + num(f(x)), 0));
  const days = {};
  const D = d => (days[d] ||= {});
  sin.at.forEach(x => { D(x.day).a = x.status; }); T.forEach(t => { D(kd(t.created_at)).s = 1; }); dts.forEach(d => { D(d.day).t = d.p; });
  sin.hw.forEach(h => { const o = D(h.day); (o.h ||= []).push(h.v); });
  Object.values(days).forEach(o => { if (o.h) o.h = r1(o.h.reduce((s, v) => s + v, 0) / o.h.length * 100); });
  const month = { m: M.m, mon, dts, dtRank, dtParts, grow, days, solved: sum(T, t => t.total), right: sum(T, t => t.c), secs: sum(T, t => t.secs), again: again.length, studyDays: Object.values(days).filter(o => o.s).length, came: sin.on + sin.late };
  const { hw: _h, at: _a, ...sinc } = sin; sinc.cls = clsSin; sinc.rank = rk(sin.idx, sinL); sinc.tie = sin.idx != null && tie(sin.idx, sinL); sinc.of = sinL.length; sinc.list = _h.map(h => ({ day: h.day, t: h.title, v: Math.round(h.v * 100) }));

  const d = { monthly: true, name: baseName(student), kid: nm, student,
    exam: { id: +exam.id, title: exam.title, day: exam.day, cls: exam.cls || "", academy: (exam.cfg || {}).academy || "헤이즐 영어", nQ: S.items.length, src: (exam.cfg || {}).src || "", readNote: (exam.cfg || {}).readNote || "" },
    n: S.n, parts, mean: myMean, clsMean: avg(means), top: means.length ? Math.max(...means) : null, dist: means.slice().sort((a, b) => a - b), kinds, rank: 1 + means.filter(v => v > myMean).length, showRank: (exam.cfg || {}).showRank !== false,
    read, vocab, units, same, vari, shine, first, blank, ach, sinc, month, comment: me.sh.comment || {} };
  d.pool = pool; d.poolSkip = X.skip || [];
  d.origin = originNote(d); d.title = monthTitle(d); d.plan = planOf(d); d.talk = talkOf(d); d.notes = Object.fromEntries(d.parts.map(p => [p.k, areaNote(d, p)])); d.template = letter(d);
  if (pool) for (const k of ["origin", "title", "plan", "talk", "notes", "template"]) d[k] = deepWord(d[k]);
  return d;
}

/* 데일리테스트: 처음 본 날 기록만(재시험·오답노트 제외), 회차×영역 */
const DTP = [["wmean", "어휘 뜻 쓰기"], ["dtv", "단어 고르기"], ["dtr", "직독직해"], ["dtg", "어법 O/X"]];
function dtMonth(M) {
  if (M._dt) return M._dt; const mx = {}, X = {};
  const L = M.tries.filter(t => /^dt/.test(t.unit_id) && DTP.some(p => p[0] === t.part) && t.scope !== "재시험" && !/^오답노트/.test(t.part_name || ""));
  L.forEach(t => { const k = t.unit_id + t.part; if (t.scope !== "지필") mx[k] = Math.max(mx[k] || 0, t.total); });
  L.forEach(t => { const k = t.unit_id + t.part; if (t.scope !== "지필" && t.total !== mx[k]) return; const d = kd(t.created_at), u = ((X[t.student] ||= {})[t.unit_id] ||= {}), o = u[t.part], v = { d, p: t.c / t.total * 100, w: mx[k] || t.total };
    if (!o || d < o.d || (d === o.d && v.p > o.p)) u[t.part] = v; });
  const out = {};
  for (const [s, U] of Object.entries(X)) { const tot = Object.values(U).map(u => { const a = Object.values(u), w = a.reduce((x, y) => x + y.w, 0); return a.reduce((x, y) => x + y.p * y.w, 0) / w; });
    out[s] = { avg: avg(tot), p: Object.fromEntries(DTP.map(([k]) => [k, avg(Object.values(U).filter(u => u[k]).map(u => u[k].p))])) }; }
  return (M._dt = out);
}
/* 영역 한 줄 풀이: 반 평균 대비 가장 앞선 곳과 가장 아쉬운 곳 */
function areaNote(d, p) {
  const L = (p.k === "어법" ? d.units.map(u => ({ ...u, k: u.u.replace(/^UNIT 0?\d+\s*/, "") })) : p.k === "어휘" ? d.vocab : d.read).filter(x => x.gap != null); if (!L.length) return "";
  const s = [...L].sort((a, b) => b.gap - a.gap), hi = s[0], lo = s[s.length - 1], A = [];
  if (hi.gap >= 3) A.push(`${eun(hi.k)} 반 평균보다 ${hi.gap}%p 앞섰습니다.`); else if (hi.gap > -3) A.push(`${eun(hi.k)} 반 평균과 비슷했습니다.`);
  if (lo !== hi && lo.gap <= -3) A.push(`${iga(lo.k)} 반 평균보다 ${Math.abs(lo.gap)}%p 낮아 가장 먼저 채울 곳입니다.`);
  else if (lo.gap >= 0) A.push("반 평균보다 낮은 부분이 하나도 없습니다.");
  return A.join(" ");
}
/* 교재 그대로 vs 처음 보는 문장 — 반 평균 차이까지 같이 봄 */
function originNote(d) {
  const a = d.same, b = d.vari; if (!a || !b) return null;
  const gap = r1(a.pct - b.pct), cg = r1((a.cls ?? 0) - (b.cls ?? 0));
  if (a.pct >= 66 && b.pct >= 66) return { k: "both", t: "배운 문제도, 처음 보는 문장도 풀어냈습니다", s: "답을 외운 것이 아니라 규칙을 알고 풀었다는 뜻입니다." };
  if (gap >= 20 && gap - cg >= 10) return { k: "memo", t: "배운 문제는 풀지만, 새 문장에서 흔들립니다", s: "규칙은 만나 봤고, 이제 낯선 문장에 스스로 적용하는 연습이 필요합니다." };
  if (gap <= -10) return { k: "apply", t: "처음 보는 문장을 더 잘 풀었습니다", s: "규칙을 적용하는 힘이 있습니다. 교재 복습만 채우면 점수가 안정됩니다." };
  if (a.pct < 50 && b.pct < 50) return { k: "base", t: "규칙을 처음부터 다시 다질 때입니다", s: "문제를 더 풀기 전에 단원별 규칙 한 줄부터 다시 잡겠습니다." };
  return { k: "mid", t: "규칙은 알고, 적용은 자라는 중입니다", s: "맞힌 문항과 틀린 문항이 섞여 있어, 틀린 이유를 말로 설명하는 연습을 하겠습니다." };
}
/* 이 달의 이름 — 기록에 근거가 있을 때만 붙이고, 근거를 함께 적음 */
function monthTitle(d) {
  const s = d.sinc, m = d.month, c = [];
  if (d.mean >= 90) c.push(["실력으로 증명한 달", `월말평가 세 영역 평균 ${d.mean}점`]);
  if (m.grow && m.grow.raw >= 6 && m.grow.rel >= 4) c.push(["눈에 띄게 자란 달", `데일리테스트가 월초보다 평균 ${m.grow.raw}점 올랐습니다`]);
  if (s.hwPct != null && s.hwPct >= 95 && s.hwN >= 4 && !s.late && !s.absent) c.push(["하루도 거르지 않은 달", `숙제 ${s.hwN}개를 ${s.hwPct}% 해냈고, 지각도 결석도 없었습니다`]);
  if (d.shine.length >= 3) c.push(["어려운 문제를 피하지 않은 달", `반 친구 절반 이상이 틀린 문항을 ${d.shine.length}개 넘게 맞혔습니다`.replace("개 넘게", d.shine.length >= 4 ? "개 이상" : "개")]);
  if (s.hwPct != null && s.hwPct >= 85 && s.hwN >= 4) c.push(["약속을 지켜 낸 달", `숙제 ${s.hwN}개 완료율 ${s.hwPct}%`]);
  if (m.again >= 5) c.push(["틀려도 다시 일어선 달", `재시험과 오답노트에 ${m.again}번 다시 도전했습니다`]);
  if (d.shine.length) c.push(["숨은 실력이 보인 달", `반 정답률 ${d.shine[0].rate}%였던 ${d.shine[0].n}번을 맞혔습니다`]);
  if (s.attPct === 100 && s.on >= 4) c.push(["늘 제시간에 자리를 지킨 달", `수업 ${s.on}번 모두 제시간에 왔습니다`]);
  if (m.solved) c.push(["다음 걸음을 준비한 달", `한 달 동안 ${m.solved.toLocaleString("ko-KR")}문제를 풀었습니다`]);
  const t = c[0] || ["다음 걸음을 준비한 달", `월말평가 ${d.exam.nQ}문항을 끝까지 치렀습니다`];
  return { t: t[0], s: t[1] };
}
function planOf(d) {
  const L = [], bad = d.units.filter(u => u.lv === 0).sort((a, b) => a.ok - b.ok), mid = d.units.filter(u => u.lv === 1);
  const U = u => u.u.replace(/^UNIT 0?(\d+)\s*/, "");
  if (bad.length) L.push({ c: "어법", t: `${bad.slice(0, 2).map(U).join(", ")}부터 다시`, s: `『어법을 봄』 ${bad.slice(0, 2).map(u => u.pages).filter(Boolean).join(", ")}를 다시 배우고, 새 문장으로 확인 시험을 봅니다.` });
  else if (mid.length) L.push({ c: "어법", t: `${mid.slice(0, 2).map(U).join(", ")} 마무리`, s: "하나씩 놓친 문항의 규칙을 말로 설명할 수 있을 때까지 확인합니다." });
  else L.push({ c: "어법", t: "다음 단원으로", s: "여섯 단원을 모두 완성했습니다. 준동사 단원으로 넘어갑니다." });
  const v = [...d.vocab].filter(x => x.pct < 80).sort((a, b) => a.pct - b.pct).slice(0, 2);
  L.push(v.length ? { c: "어휘", t: `${v.map(x => x.k).join(", ")} 다시 외우기`, s: "틀린 단어는 헷갈린 단어와 짝지어 외우고, 다음 데일리테스트에 다시 냅니다." } : { c: "어휘", t: "새 범위로 넓히기", s: "이번 범위는 충분히 외웠습니다. 같은 방법으로 다음 DAY를 이어 갑니다." });
  const w = [...d.read].filter(x => x.pct < 85).sort((a, b) => (a.pct - (a.cls ?? 0)) - (b.pct - (b.cls ?? 0)))[0];
  if (w) L.push({ c: "듣기·독해", t: `${w.k} 연습`, s: rxOf(w.k)[1][0] + "." });
  return L.slice(0, 3);
}
/* 오늘 저녁 건네 보실 말 */
function talkOf(d) {
  const s = d.sinc, x = d.shine[0];
  if (x) return { q: `“${x.n}번은 반에서 ${d.n}명 중 ${x.okN}명만 맞혔다던데, 어떻게 풀었어?”`, w: `${d.kid}가 자랑해도 되는 문항입니다. 푼 과정을 말로 설명해 보는 것이 가장 좋은 복습이 됩니다.`.replace(`${d.kid}가`, iga(d.kid)) };
  if (s.hwPct != null && s.hwPct >= 85) return { q: `“숙제를 이렇게 꾸준히 했구나. 뭐가 제일 힘들었어?”`, w: "점수보다 한 달을 지킨 습관을 먼저 알아봐 주시면 다음 달을 버티는 힘이 됩니다." };
  if (d.month.again >= 3) return { q: `“틀린 걸 ${d.month.again}번이나 다시 봤다며?”`, w: "다시 도전한 횟수를 알아봐 주시는 한마디가 큰 힘이 됩니다." };
  const b = [...d.read, ...d.vocab].sort((p, q) => q.pct - p.pct)[0];
  return { q: b && b.pct >= 50 ? `“${b.k}은 어떻게 공부했어?”`.replace(`${b.k}은`, /^DAY/.test(b.k) ? b.k + " 단어는" : eun(b.k)) : "“이번 시험에서 제일 아까웠던 문제가 뭐야?”", w: "잘된 것부터 이야기하면 부족한 부분도 스스로 꺼내기 쉬워집니다." };
}
/* 편지 초안 — 기록에 있는 사실만. 선생님이 고치거나 AI로 다듬을 수 있음 */
function letter(d) {
  const k = d.kid, s = d.sinc, m = d.month, A = [], B = [], C = [];
  const did = []; if (m.came) did.push(`수업에 ${m.came}번 나와`); if (m.solved) did.push(`${m.solved.toLocaleString("ko-KR")}문제를 풀고`); if (s.hwN) did.push(s.hwDone === s.hwN ? `숙제 ${s.hwN}개를 모두 끝까지 해 왔습니다` : `숙제 ${s.hwN}개 가운데 ${s.hwDone}개를 끝까지 해 왔습니다`);
  A.push(did.length > 1 || s.hwN ? `${m.mon}월 한 달 동안 ${eun(k)} ${did.join(" ")}${s.hwN ? "." : " 한 달을 채웠습니다."}` : `${eun(k)} ${m.mon}월 월말평가 ${d.exam.nQ}문항을 끝까지 치렀습니다.`);
  if (m.again >= 3) A.push(`틀린 문제로 돌아가 다시 도전한 것도 ${m.again}번입니다.`);
  const best = [...d.parts].filter(p => p.cls != null).sort((a, b) => (b.pct - b.cls) - (a.pct - a.cls))[0];
  if (best && best.pct >= best.cls) B.push(`이번 월말평가에서는 ${best.k}가 ${best.pct}점으로 반 평균(${best.cls}점)보다 높았습니다.`.replace(`${best.k}가`, iga(best.k)));
  else if (best) B.push(`이번 월말평가는 세 영역 평균 ${d.mean}점입니다. 그중 ${iga(best.k)} 반 평균에 가장 가까웠습니다.`);
  if (d.shine.length) B.push(`${d.n}명 중 ${d.shine[0].okN}명만 맞힌 ${d.shine[0].n}번을 풀어낸 점을 특히 칭찬해 주고 싶습니다.`);
  if (m.grow && m.grow.raw >= 4) B.push(`데일리테스트도 월초보다 평균 ${m.grow.raw}점 올랐습니다.`);
  const bad = d.units.filter(u => u.lv === 0).map(u => u.u.replace(/^UNIT 0?\d+\s*/, ""));
  if (bad.length) C.push(`어법에서는 ${bad.slice(0, 3).join(", ")} 단원을 아직 제 것으로 만들지 못했습니다.`); else C.push("어법 여섯 단원은 크게 비어 있는 곳이 없습니다.");
  if (s.hwPct != null && s.hwPct < 70) C.push(`숙제 완료율이 ${s.hwPct}%라 배운 것을 굳힐 시간이 부족했습니다. 다음 달에는 수업 전날 숙제를 확인하겠습니다.`);
  if (d.plan[0]) C.push(`다음 달에는 ${/부터 다시|마무리/.test(d.plan[0].t) ? eul(d.plan[0].t.replace(/부터 다시$/, "").replace(/ 마무리$/, "")) + " 먼저 다지고" : "다음 단원으로 넘어가면서"}, 새 문장으로 다시 확인하겠습니다.`);
  return [A.join(" "), B.join(" "), C.join(" ")].filter(Boolean).join("\n\n");
}
