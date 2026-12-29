// 리포트 링크(/report?student=…)를 서버에서 미리 글로 채워 보냄
// → 클로드·카톡 미리보기처럼 자바스크립트를 실행하지 않는 곳에서도 내용이 바로 읽힘
import { sql, ensure, dtStand } from "./_db.js";
import { PNAME } from "./_pname.js";
import { isMonthly, monthlyData } from "./_monthly.js";
import { ensureMock, reportData, loadExam } from "./_mock.js";

const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
// 🧩 세부미션: 검사한 숙제만 '세부미션 2/3 (못 한 것: …)'
const jarr = v => { try { return Array.isArray(v) ? v : v ? JSON.parse(v) : []; } catch (e) { return []; } };
const hwCred = h => { if (!h || !h.status || h.status === "skip") return null; if (h.status === "done") return 1; if (h.status !== "part") return 0;   // 일부 = 미션 비율 → 앱 점수 % → 0.5
  const m = jarr(h.missions).length, d = jarr(h.ms).length; if (m && d) return Math.min(1, d / m);
  if (h.auto && h.score != null) return Math.max(0, Math.min(1, h.score / 100)); return 0.5; };
const msTxt = h => { const m = jarr(h.missions); if (!m.length || !h.status || h.status === "skip") return "";
  const d = new Set(jarr(h.ms).map(Number)), miss = m.filter((_, i) => !d.has(i));
  return ` · 세부미션 ${m.length - miss.length}/${m.length}${miss.length ? ` (못 한 것: ${esc(miss.join(", "))})` : ""}`; };
const kday = v => new Date(new Date(v).getTime() + 9 * 3600e3).toISOString().slice(0, 10);   // 한국 날짜
const bk = b => String(b || "").replace(/\s*올킬\s*$/, "").trim();
const isRe = x => x.scope === "재시험" || /^오답노트/.test(x.part_name || "");
const fmt = d => { const [y, m, dd] = d.split("-"); return `${y}.${m}.${dd} (${"일월화수목금토"[new Date(+y, +m - 1, +dd).getDay()]})`; };
const ST = { done: "✅ 완료", part: "🟡 일부", none: "❌ 안 함", skip: "➖ 면제" };
const pm = v => v == null ? "" : v > 0 ? `▲ ${v}%p` : v < 0 ? `▼ ${-v}%p` : "변화 없음";

function daySummary(rows, hw, d) {
  const best = {};
  rows.filter(x => kday(x.created_at) === d && !isRe(x)).forEach(x => {
    const k = bk(x.book) + "|" + x.part, r = x.total ? x.correct / x.total : 0;
    if (!best[k] || r > best[k].r) best[k] = { book: bk(x.book), part: x.part, name: x.part_name, t: x.total, c: x.correct, r };
  });
  const v = Object.values(best), t = v.reduce((a, x) => a + x.t, 0), c = v.reduce((a, x) => a + x.c, 0);
  const hs = hw.filter(h => h.day === d), hc = hs.filter(h => h.status && h.status !== "skip"), hd = Math.round(hc.reduce((a, h) => a + (hwCred(h) || 0), 0) * 10) / 10;
  return { d, tests: v, tp: t ? Math.round(c / t * 100) : null, t, c, hw: hs, hc: hc.length, hd, hp: hc.length ? Math.round(hd / hc.length * 100) : null };
}

const pname = (id, fb) => PNAME[id] || fb || id;
const pt2 = v => v == null ? "" : v > 0 ? `▲ ${v}점` : v < 0 ? `▼ ${-v}점` : "지난번과 같음";
const dPlus = (d, n) => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const dDiff = (a, b) => Math.round((new Date(a + "T00:00:00Z") - new Date(b + "T00:00:00Z")) / 864e5);

let RP_HOST = "";
async function build(student, dayQ, range) {
  await ensure();
  const rows = await sql`select id, book, part, part_name, scope, total, coalesce(score, correct) as correct, created_at
                         from attempts where student = ${student} order by created_at desc limit 1000`;
  const hw = await sql`
    select i.id, i.day, i.title, i.memo, i.missions, c.name as class_name, k.status, k.score, k.memo as cmemo, k.ms, k.auto,
           (select count(*)::int from hw_members m2 where m2.class_id = i.class_id) as n,
           (select count(*)::int from hw_checks k2 where k2.item_id = i.id and k2.status = 'done') as nd
    from hw_members m join hw_items i on i.class_id = m.class_id join hw_classes c on c.id = m.class_id
    left join hw_checks k on k.item_id = i.id and k.student = m.student
    where m.student = ${student} order by i.day desc, i.id asc limit 300`;
  const klass = await sql`select c.name, c.exam_date, c.exam_name from hw_members m join hw_classes c on c.id = m.class_id where m.student = ${student}`;
  const notes = await sql`select day, kind, headline, note from report_notes where student = ${student}`;
  const att = await sql`select day, status, memo from hw_attend where student = ${student} order by day desc limit 200`;
  const hwn = await sql`select day, note from hw_notes where student = ${student} order by day desc limit 120`.catch(() => []);   // 📝 숙제 검사 총평
  const ATT = { on: "✅ 정시 출석", late: "⏰ 지각", absent: "❌ 결석", etc: "📝 기타" };
  const attTxt = d => { const a = att.find(x => x.day === d); return a ? ATT[a.status] + (a.memo ? ` (${esc(a.memo)})` : "") : ""; };
  const today = kday(Date.now());
  const day = /^\d{4}-\d{2}-\d{2}$/.test(dayQ || "") ? dayQ : today;
  const cls = klass[0] ? klass[0].name : (hw[0] ? hw[0].class_name : "");
  const L = [];
  const noteOf = kind => notes.find(n => n.day === day && n.kind === kind);
  const [, mm, dd] = day.split("-");
  const exam = klass.find(k => k.exam_date && k.exam_date >= day);
  const dday = exam ? dDiff(exam.exam_date, day) : null;
  const todo = () => {   // 다음에 할 일: 다시 해 올 숙제 + 다음 숙제 + 시험 D-day
    const redo = hw.filter(h => h.day === day && (h.status === "part" || h.status === "none")).slice(0, 6);   // 그날 숙제만 (지난 숙제 미완은 안 넣음 · 12-03 선생님 요청)
    const nextDay = hw.filter(h => h.day > day).map(h => h.day).sort()[0];
    const next = nextDay ? hw.filter(h => h.day === nextDay) : [];
    const T = [];
    if (redo.length) T.push(`<li>📌 다시 해 올 숙제: ${redo.map(h => esc(h.title)).join(" / ")}</li>`);
    if (next.length) T.push(`<li>📚 다음 숙제 (${fmt(nextDay)} 검사): ${next.map(h => esc(h.title)).join(" / ")}</li>`);
    if (exam) T.push(`<li>🗓 ${esc(exam.exam_name || "내신 시험")}: ${fmt(exam.exam_date)} · D-${dday}</li>`);
    return T.length ? `<h2>다음에 할 일</h2><ul>${T.join("")}</ul>` : "";
  };

  if (range === "week" || range === "month") {
    const n = range === "week" ? 7 : 30, from = dPlus(day, -(n - 1));
    const ds = [...new Set(rows.map(r => kday(r.created_at)).concat(hw.map(h => h.day), att.map(a => a.day)))].filter(d => d >= from && d <= day).sort();
    const H = ds.map(d => daySummary(rows, hw, d));
    const hc = H.reduce((a, x) => a + x.hc, 0), hd = Math.round(H.reduce((a, x) => a + x.hd, 0) * 10) / 10, t = H.reduce((a, x) => a + x.t, 0), c = H.reduce((a, x) => a + x.c, 0);
    const re = rows.filter(r => isRe(r) && kday(r.created_at) >= from && kday(r.created_at) <= day).length;
    const nt = notes.find(x => x.day === day && x.kind === range);
    L.push(`<h1>${esc(student)} · ${range === "week" ? "주간" : "월간"} 학습리포트 (${fmt(from)} ~ ${fmt(day)})</h1>`);
    L.push(`<p>hazel_studylog · ${esc(cls)}</p>`);
    if (nt && nt.headline) L.push(`<p><b>선생님 한마디:</b> ${esc(nt.headline)}</p>`);
    L.push(`<h2>요약</h2><ul><li>학습한 날: ${ds.length}일</li><li>숙제 완료: ${hc ? `${hd}/${hc} (${Math.round(hd / hc * 100)}%)` : "검사한 숙제 없음"}</li>`
      + `<li>시험 평균 정답률: ${t ? `${Math.round(c / t * 100)}% (${c}/${t})` : "시험 없음"}</li><li>틀린 문제 다시 풀기: ${re}회</li>`
      + (() => { const A = att.filter(x => x.day >= from && x.day <= day); if (!A.length) return "";
          const k = s => A.filter(x => x.status === s).length; return `<li>출결: 정시 ${k("on")} · 지각 ${k("late")} · 결석 ${k("absent")}${k("etc") ? ` · 기타 ${k("etc")}` : ""}</li>`; })() + `</ul>`);
    L.push(`<h2>날짜별 기록</h2><table border="1" cellpadding="4"><tr><th>날짜</th><th>출결</th><th>숙제 완료</th><th>시험 정답률</th></tr>`
      + H.slice().reverse().map(x => `<tr><td>${fmt(x.d)}</td><td>${attTxt(x.d) || "—"}</td><td>${x.hc ? `${x.hd}/${x.hc}` : x.hw.length ? "검사 전" : "—"}</td><td>${x.tp !== null ? `${x.tp}% (${x.tests.length}개)` : "—"}</td></tr>`).join("") + `</table>`);
    if (nt && nt.note) L.push(`<h2>선생님 코멘트</h2><p>${esc(nt.note).replace(/\n/g, "<br>")}</p>`);
    L.push(todo());
    const title = `${student} · ${range === "week" ? "주간" : "월간"} 학습리포트 (~${mm}.${dd})`;
    return { html: L.join("\n"), title, desc: `${cls ? cls + " · " : ""}숙제 ${hc ? Math.round(hd / hc * 100) + "%" : "-"} · 시험 평균 ${t ? Math.round(c / t * 100) + "%" : "-"}` };
  }

  const S = daySummary(rows, hw, day);
  const days = [...new Set(rows.map(r => kday(r.created_at)).concat(hw.map(h => h.day), att.map(a => a.day)))].filter(d => d <= day).sort();
  const hist = days.map(d => daySummary(rows, hw, d));
  const before = hist.filter(x => x.d < day).reverse();
  const pt = before.find(x => x.tp !== null), ph = before.find(x => x.hp !== null);
  const retake = rows.filter(r => isRe(r) && kday(r.created_at) >= day);

  // 반평균: 같은 과·같은 시험·같은 날 본 학생들 (학생마다 최고 기록) — 3명 이상일 때만
  let avg = {};
  if (S.tests.length) {
    const books = [...new Set(rows.map(r => r.book))];
    const A = await sql`
      with x as (select student, book, part, total, coalesce(score, correct)::float as correct, to_char(created_at at time zone 'Asia/Seoul','YYYY-MM-DD') as day
                 from attempts where scope <> '재시험' and total > 0 and book = any(${books})),
           b as (select distinct on (student, book, part, day) student, book, part, day, total, correct
                 from x where day = ${day} order by student, book, part, day, (correct::float / total) desc)
      select book, part, count(*)::int as s, (case when bool_or(correct <> floor(correct)) then round(avg(correct * 100.0 / total)::numeric, 1) else round(avg(correct * 100.0 / total)) end)::float as p from b group by book, part`;
    A.forEach(a => { if (a.s >= 3) avg[bk(a.book) + "|" + a.part] = a; });
  }
  const nt = noteOf("day");
  L.push(`<h1>${esc(student)} · ${mm}.${dd}일자 학습리포트</h1>`);
  L.push(`<p>hazel_studylog · ${cls ? esc(cls) + " · " : ""}${fmt(day)} 기록만 담았습니다.</p>`);
  if (nt && nt.headline) L.push(`<p><b>선생님 한마디:</b> ${esc(nt.headline)}</p>`);
  { // 📝 예비고1 데일리테스트 총점 · 반 석차 · 누적
    const DT = await dtStand(student).catch(() => []), byU = {};
    DT.forEach(x => { if (!byU[x.unit] || x.cls === cls) byU[x.unit] = x; });
    const DL = Object.values(byU).sort((a, b) => a.unit.localeCompare(b.unit, "en", { numeric: true }));
    if (DL.length) { const c = DL.filter(x => x.day === day).pop() || DL[DL.length - 1];
      const PN = { wmean: "어휘", dtv: "구문 단어", dtr: "직독직해", dtg: "어법" }, r1 = v => Math.round(v * 10) / 10;
      const PV = Object.values(c.parts || {}), PT = PV.reduce((n, v) => n + v.t, 0), PC = PV.reduce((n, v) => n + v.c, 0);
      L.push(`<h2>데일리테스트 총점 · 반 석차</h2><p><b>${esc(c.no)} (${fmt(c.day)}) ${c.done ? `총점 ${c.p100}점 (100점 만점, ${PT !== c.max ? `종이 시험 ${PT}문항 중 ${r1(PT - PC)}개 틀림 · 앱 만점 기준 환산` : `전체 ${c.max}문항 중 ${r1(c.max - c.total)}개 틀림`})` : "일부 영역만 봐서 총점 없음"}</b>${c.done ? ` · <b>${esc(c.cls)} ${c.rank}등 / ${c.n}명</b> · 반 평균 ${c.avg100 ?? c.avg}점 (전 영역 본 ${c.n}명)` : " · 아직 모든 영역을 안 봐서 석차 없음"}</p>`);
      L.push(`<ul>${Object.keys(PN).filter(p => c.parts && c.parts[p]).map(p => { const v = c.parts[p]; return `<li>${PN[p]}: ${v.t ? Math.round(v.c / v.t * 100) : 0}점 · ${r1(v.t - v.c)}개 틀림 (${v.c}/${v.t})</li>`; }).join("")}</ul>`);
      { const i = DL.indexOf(c), p = DL[i - 1] || null, p2 = DL[i - 2] || null;   // 🏫 남아서 기준(2026-12-01): 어휘 통재시 · 단어 외 통재시 2영역↑/2연속 · 어휘 부분재시 3연속 / 부분재시는 집에서 인증
        if (c.day === day) { const MF = RP_HOST ? await fetch(`https://${RP_HOST}/content/index.json`, { cache: "no-store" }).then(r => r.json()).catch(() => null) : null;
          const uOf = id => { for (const b of (MF && MF.books) || []) for (const u of b.units || []) if (u.id === id) return u; return null; };
          const vk = (u, pp, v) => { const R = u && u.verdict && u.verdict[pp], q = v.t ? v.c / v.t * 100 : 0;
            if (R) { if (R.pf != null) return q >= R.pf ? "pass" : "full"; if (R.wrong) return (v.t - v.c) <= R.wrong[0] ? "pass" : (v.t - v.c) <= R.wrong[1] ? "part" : "full"; if (R.pct) return q >= R.pct[0] ? "pass" : q >= R.pct[1] ? "part" : "full"; }
            return q >= 90 ? "pass" : q >= 75 ? "part" : "full"; };
          const km = x => { const o = {}; if (!x) return o; const u = uOf(x.unit); Object.entries(x.parts || {}).forEach(([pp, v]) => { o[pp] = vk(u, pp, v); }); return o; };
          const B = km(c), A = km(p), A2 = km(p2), nf = o => Object.keys(o).filter(k => k !== "wmean" && o[k] === "full");
          const up3 = B.wmean === "part" && A.wmean === "part" && A2.wmean === "part", why = [];
          if (B.wmean === "full") why.push("단어 뜻 쓰기 통재시");
          if (up3) why.push(`단어 뜻 쓰기 부분재시 3회 연속(${esc(p2.no)}→${esc(p.no)}→${esc(c.no)}) → 통재시 처리`);
          if (nf(B).length >= 2) why.push(`단어 외 영역 통재시 ${nf(B).length}개`);
          const same = p ? nf(B).filter(k => nf(A).includes(k)) : [];   // 같은 영역 2회 연속 통재시만 (12-15)
          if (same.length) why.push(`${same.map(k => ({ dtv: "구문 단어", dtr: "직독직해", dtg: "어법" })[k] || k).join("·")} 2회 연속 통재시(${esc(p.no)}→${esc(c.no)})`);
          if (why.length) L.push(`<p style="font-size:18px;color:#dc2626"><b>🏫 남아서 재시를 끝내고 귀가해요 — ${why.join(" · ")}</b></p>`);
          if (B.wmean === "part" && !up3) L.push(`<p style="color:#b45309"><b>📲 단어 뜻 쓰기 부분재시 — 집에서 완료 후 선생님께 인증해 주세요. 부분재시가 3회 연속이면 통재시로 처리돼요.${A.wmean === "part" ? ` (${esc(p.no)}에 이어 2회 연속)` : ""}</b></p>`); } }
      if (DL.length > 1) L.push(`<table border="1" cellpadding="4"><tr><th>회차</th><th>날짜</th><th>총점(100점)</th><th>틀린 개수</th><th>반 석차</th><th>반 평균</th></tr>${DL.slice().reverse().map(x => `<tr><td>${esc(x.no)}</td><td>${fmt(x.day)}</td><td>${x.done ? x.p100 + "점" : "일부만 응시"}</td><td>${x.done ? r1(x.max - x.total) + "개" : "—"}</td><td>${x.done ? `${x.rank}등/${x.n}명` : "—"}</td><td>${x.avg100 != null ? x.avg100 + "점" : "—"}</td></tr>`).join("")}</table>`);
    } }
  if (!S.tests.length && !S.hw.length) {
    L.push(`<p><b>${fmt(day)}에는 시험·숙제 기록이 없습니다.</b>${attTxt(day) ? ` 출결: ${attTxt(day)}` : ""}</p>`);
  } else {
    L.push(`<h2>요약</h2><ul>`);
    if (attTxt(day)) L.push(`<li>출결: ${attTxt(day)}</li>`);
    const hwTot = S.hw.filter(h => h.status !== "skip").length, hwUn = S.hw.filter(h => !h.status).length;
    L.push(`<li>숙제: ${S.hw.length ? (S.hc ? `${S.hd}/${hwTot} 완료${hwUn ? ` (${hwUn}개는 아직 검사 전)` : ""}` : `${S.hw.length}개 · 아직 검사 전`) : "없음"}${ph && S.hp !== null ? ` (지난번 ${ph.hp}% → 이번 ${S.hp}%)` : ""}</li>`);
    L.push(`<li>시험: ${S.tests.length ? `${S.tests.length}개 · 정답률 ${S.tp}%` : "없음"}${pt && S.tp !== null ? ` · 지난 학습일(${fmt(pt.d)})보다 ${pt2(S.tp - pt.tp)}` : ""}</li>`);
    L.push(`<li>틀린 문제 다시 풀기: ${retake.length ? `${retake.length}회 (마지막 ${Math.round(retake[0].correct / Math.max(1, retake[0].total) * 100)}%)` : "아직 안 함"}</li></ul>`);
    if (S.hw.length) {
      L.push(`<h2>숙제</h2><ul>`);
      S.hw.forEach(h => L.push(`<li>${ST[h.status] || "⏺ 검사 전"} — ${esc(h.title)}${h.score != null ? ` · ${h.score}점` : ""}${msTxt(h)}${h.cmemo ? ` · 선생님 메모: ${esc(h.cmemo)}` : ""}</li>`));
      L.push(`</ul>`);
      const hn = hwn.find(x => x.day === day); if (hn) L.push(`<p><b>📝 숙제 총평</b> ${esc(hn.note).replace(/\n/g, "<br>")}</p>`);
    }
    if (S.tests.length) {
      L.push(`<h2>시험 결과</h2><table border="1" cellpadding="4"><tr><th>시험</th><th>맞힌 수</th><th>정답률</th><th>반평균</th></tr>`);
      S.tests.forEach(x => { const a = avg[x.book + "|" + x.part];
        L.push(`<tr><td>${esc(pname(x.part, x.name))} (${esc(x.book.split(" · ").pop())})</td><td>${x.c}/${x.t}</td><td>${Math.round(x.r * 100)}%</td><td>${a ? `${a.p}% (${a.s}명)` : "—"}</td></tr>`); });
      L.push(`</table>`);
    }
  }
  if (nt && nt.note) L.push(`<h2>선생님 코멘트</h2><p>${esc(nt.note).replace(/\n/g, "<br>")}</p>`);
  L.push(todo());
  const H8 = hist.slice(-8).reverse();
  if (H8.length > 1) {
    L.push(`<h2>최근 기록 (날짜별)</h2><table border="1" cellpadding="4"><tr><th>날짜</th><th>숙제 완료</th><th>시험 정답률</th></tr>`);
    H8.forEach(x => L.push(`<tr><td>${fmt(x.d)}</td><td>${x.hc ? `${x.hd}/${x.hc}` : x.hw.length ? "검사 전" : "—"}</td><td>${x.tp !== null ? `${x.tp}% (${x.tests.length}개)` : "—"}</td></tr>`));
    L.push(`</table>`);
  }
  const desc = [attTxt(day).replace(/ \(.*\)$/, "").replace("✅ ", ""), S.hw.length ? (S.hc ? `숙제 ${S.hd}/${S.hw.filter(h => h.status !== "skip").length} 완료` : `숙제 ${S.hw.length}개`) : "",
                S.tests.length ? `시험 정답률 ${S.tp}%` : "",
                (pt && S.tp !== null) ? `지난번보다 ${pt2(S.tp - pt.tp)}` : "",
                dday !== null ? `시험 D-${dday}` : ""].filter(Boolean).join(" · ") || "숙제·테스트 결과";
  return { html: L.join("\n"), title: `${student} · ${mm}.${dd}일자 학습리포트`, desc: `${cls ? cls + " · " : ""}${desc}` };
}

// 인터뷰 리포트 링크(/iv/토큰) — 카톡 미리보기 + 글로 읽히는 내용
async function ivPage(req, res, u) {
  const tok = (u.searchParams.get("t") || "").trim().slice(0, 40), d = u.searchParams.get("d") || "";
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  let page = "";
  try { page = await (await fetch(`https://${host}/interview`, { cache: "no-store" })).text(); } catch (e) {}
  if (!page) page = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>인터뷰 리포트</title></head><body><div id="gate"></div></body></html>`;
  let ssr = "<p>리포트 링크가 올바르지 않아요. 선생님께 새 링크를 받아 주세요.</p>", title = "", desc = "";
  try {
    await ensure();
    const [m] = await sql`select student from report_tokens where token = ${tok}`;
    if (m) {
      const L = await sql`select * from interview_reports where student = ${m.student} order by day desc, round desc limit 30`;
      const R = L.find(x => x.day === d) || L[0];
      if (!R) ssr = "<p>아직 인터뷰 리포트가 없어요.</p>";
      else {
        const D = R.data, A = ["독해", "어휘", "어법", "오답·교재"], g = D.cur.map((x, i) => `${A[i]} ${x || "—"}`).join(" · ");
        const [, mm, dd] = R.day.split("-");
        title = `헤이즐 쌤과 ${D.name}의 1:1 밀착인터뷰 결과(${+mm}.${+dd})`;
        desc = `${D.cls ? D.cls + " · " : ""}${+mm}월 ${+dd}일 · ${D.scope ? D.scope + " · " : ""}${g}`;
        const L2 = [`<h1>${esc(title)}</h1><p>헤이즐쌤의 꼼꼼한 인터뷰 · ${esc(D.cls)} · ${+mm}월 ${+dd}일 · 범위 ${esc(D.scope)} · 담당 ${esc(D.teacher || "헤이즐 쌤")}</p>`];
        if (R.c_title || R.c_body) L2.push(`<h2>헤이즐 쌤 코멘트</h2><p><b>${esc(R.c_title)}</b></p><p>${esc(String(R.c_body || "").replace(/\*\*/g, "")).replace(/\n/g, "<br>")}</p>`);
        L2.push(`<h2>이번 회차 결과</h2><p>${esc(g)}</p>`);
        if ((D.answers || []).length) L2.push(`<h2>학생이 실제로 한 답변</h2><ul>${D.answers.map(a => `<li>“${esc(a.q)}”${a.ctx ? ` — ${esc(a.ctx)}` : ""}</li>`).join("")}</ul>`);
        if ((D.missionsPrev || []).length) L2.push(`<h2>지난 미션 수행 확인</h2><ul>${D.missionsPrev.map(x => `<li>${/^O/.test(x.r) ? "✓" : /^X/.test(x.r) ? "✗" : "·"} ${esc(x.t)}</li>`).join("")}</ul>`);
        if ((D.fills || []).length) L2.push(`<h2>지금 채워야 할 것</h2><ul>${D.fills.map(f => `<li>${f.area ? `<b>${esc(f.area)}</b> — ` : ""}${esc(f.text)}</li>`).join("")}</ul>`);
        if ((D.missions || []).length) L2.push(`<h2>이번 미션</h2><ol>${D.missions.map(x => `<li>${esc(x)}</li>`).join("")}</ol>`);
        if (D.home) L2.push(`<h2>가정에서 한 가지만</h2><p>${esc(D.home)}</p>`);
        ssr = L2.join("\n");
      }
    }
  } catch (e) { console.error("[ivpage]", e); ssr = "<p>리포트를 불러오지 못했습니다.</p>"; }
  const og = `https://${host}/og-iv.jpg`;
  if (title) page = page.replace(/<title>[^<]*<\/title>/, () => `<title>${esc(title)}</title><meta name="description" content="${esc(desc)}">`
    + `<meta property="og:type" content="website"><meta property="og:site_name" content="헤이즐쌤의 1:1 밀착인터뷰">`
    + `<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">`
    + `<meta property="og:image" content="${og}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">`
    + `<meta name="twitter:card" content="summary_large_image">`);
  page = page.replace(/<div id="gate"/, () => `<article id="ssr" style="max-width:720px;margin:24px auto;padding:0 18px;font-size:14px;line-height:1.7">${ssr}</article><div id="gate"`);
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.status(200).send(page);
}


// 동형모고 성적표 링크(/mo/토큰?e=시험) — 카톡 미리보기 + 글로 읽히는 내용
async function moPage(req, res, u) {
  const tok = (u.searchParams.get("t") || "").trim().slice(0, 40), eid = Number(u.searchParams.get("e")) || 0;
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  let page = "";
  const grab = async p => { try { const r = await fetch(`https://${host}/${p}`, { cache: "no-store" }); return r.ok ? await r.text() : ""; } catch (e) { return ""; } };
  let ssr = "<p>성적표 링크가 올바르지 않아요. 선생님께 새 링크를 받아 주세요.</p>", title = "", desc = "";
  try {
    await ensure(); await ensureMock();
    const [m] = await sql`select student from report_tokens where token = ${tok}`;
    if (m) {
      const ex = eid ? [{ id: eid }] : await sql`select e.id from mock_exams e join mock_sheets s on s.exam_id = e.id where s.student = ${m.student} and s.confirmed order by e.day desc, e.id desc limit 1`;
      const e = ex[0] ? await loadExam(ex[0].id) : null;
      const sh = e ? await sql`select student, marks, subs, confirmed, comment from mock_sheets where exam_id = ${e.id}` : [];
      if (isMonthly(e)) page = await grab("monthly");
      const Mo = isMonthly(e) ? await monthlyData(e, sh, m.student) : null, R = e && !Mo ? await reportData(e, sh, m.student, e.cls) : null;
      if (Mo) {
        title = `${Mo.name} · 헤이즐쌤의 ${Mo.month.mon}월 월말 편지`; desc = `[필독] ${Mo.month.mon}월 월말평가 TEST 결과입니다. 반드시 확인해 주세요!`;
        ssr = `<h1>${esc(title)}</h1><p>${esc(desc)}</p><p>${esc(String((Mo.comment && Mo.comment.body) || Mo.template)).replace(/\n/g, "<br>")}</p><h2>월말평가</h2><ul>${Mo.parts.map(p => `<li>${esc(p.k)}: ${p.pct}점 (${Mo.pool ? "전체" : "반"} 평균 ${p.cls}점)</li>`).join("")}</ul><p>성취도 ${Mo.ach.idx}${Mo.sinc.idx != null ? ` · 성실도 ${Mo.sinc.idx}` : ""}</p>`;
      } else
      if (!R) ssr = "<p>아직 성적표가 없어요.</p>";
      else {
        const [, mm, dd] = R.exam.day.split("-");
        title = `헤이즐 쌤 ${R.exam.title} 성적표 · ${R.name} (${+mm}.${+dd})`;   // 시험지 이름 그대로 (동형모고 말고 다른 시험도)
        desc = `${R.exam.title} · ${R.score}/${R.total}점${R.grade ? " · " + R.grade.label : ""} · ${R.allN}명 중 ${R.allRank}위(상위 ${R.topPct}%) · 반 평균 ${R.avg}점`;
        const L2 = [`<h1>${esc(title)}</h1><p>${esc(R.exam.title)} · ${esc(R.exam.cls)} · ${+mm}월 ${+dd}일</p>`,
          `<h2>결과</h2><p>${esc(desc)}</p>`];
        L2.push(`<h2>담당 선생님 총평</h2><p>${esc(String((R.comment && R.comment.body) || R.template).replace(/\*\*/g, "")).replace(/\n/g, "<br>")}</p>`);
        L2.push(`<h2>영역별 성취도</h2><ul>${R.areas.map(k => `<li>${esc(k.a)}: ${k.ok}/${k.n} (${k.pct}%${k.cls != null ? `, 반 평균 ${k.cls}%` : ""})</li>`).join("")}</ul>`);
        const W = R.items.filter(i => !i.ok);
        if (W.length) L2.push(`<h2>틀린 문항</h2><ul>${W.map(i => `<li>${esc(i.n)}번 ${esc(i.k)} — ${i.t === "s" ? `${i.got}/${i.p}점` : `내 답 ${esc(i.mark || "빈칸")} → 정답 ${esc(i.a)}`}${i.e ? ` · ${esc(i.e)}` : ""}</li>`).join("")}</ul>`);
        ssr = L2.join("\n");
      }
    }
  } catch (e) { console.error("[mopage]", e); ssr = "<p>성적표를 불러오지 못했습니다.</p>"; }
  if (!page) page = await grab("mockr");
  if (!page) page = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>헤이즐 쌤 성적표</title></head><body><div id="gate"></div></body></html>`;
  const og = `https://${host}/${/월말 편지$/.test(title) ? (/의 12월 월말/.test(title) ? "og-letter-12" : "og-letter") : "og-mo"}.jpg?v=2`;
  if (title) page = page.replace(/<title>[^<]*<\/title>/, () => `<title>${esc(title)}</title><meta name="description" content="${esc(desc)}">`
    + `<meta property="og:type" content="website"><meta property="og:site_name" content="헤이즐쌤 성적표">`
    + `<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">`
    + `<meta property="og:image" content="${og}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">`
    + `<meta name="twitter:card" content="summary_large_image">`);
  page = page.replace(/<article id="ssr"><\/article>/, () => `<article id="ssr" style="max-width:720px;margin:24px auto;padding:0 18px;font-size:14px;line-height:1.7">${ssr}</article>`);
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.status(200).send(page);
}

export default async function handler(req, res) {
  const u = new URL(req.url, "http://x");
  if (u.searchParams.get("iv")) return ivPage(req, res, u);
  if (u.searchParams.get("mo")) return moPage(req, res, u);
  const tok = (u.searchParams.get("t") || "").trim().slice(0, 40);
  const host = req.headers["x-forwarded-host"] || req.headers.host; RP_HOST = host;
  let page = "";
  try { page = await (await fetch(`https://${host}/report`, { cache: "no-store" })).text(); } catch (e) {}
  let ssr = "", title = "", desc = "";
  // 학부모 링크는 비공개 토큰(/r/토큰)으로만 열림 — 이름만으로는 남의 리포트를 볼 수 없음
  if (tok) {
    try {
      await ensure();
      const [m] = await sql`select student from report_tokens where token = ${tok}`;
      if (!m) ssr = `<p>리포트 링크가 올바르지 않아요. 선생님께 새 링크를 받아 주세요.</p>`;
      else { const r = await build(m.student, u.searchParams.get("day"), u.searchParams.get("range")); ssr = r.html; title = r.title; desc = r.desc; }
    } catch (e) { console.error("[rpage]", e); ssr = `<p>리포트를 불러오지 못했습니다.</p>`; }
  } else if (u.searchParams.get("student")) {
    ssr = `<p>이 링크는 더 이상 쓰지 않아요. 선생님께 새 리포트 링크를 받아 주세요.</p>`;
  }
  if (!page) page = `<!doctype html><html lang="ko"><head><meta charset="utf-8"></head><body><div id="gate"></div></body></html>`;
  // 카톡 미리보기: 제목 · 설명 · 썸네일(헤이즐쌤 사진, /og.jpg 1200x630)
  const og = `https://${host}/og.jpg`, url = `https://${host}/r/${encodeURIComponent(tok)}${u.searchParams.get("day") ? "?day=" + u.searchParams.get("day") : ""}`;
  if (title) page = page.replace(/<title>[^<]*<\/title>/, () => `<title>${esc(title)}</title><meta name="description" content="${esc(desc)}">`
    + `<meta property="og:type" content="website"><meta property="og:site_name" content="헤이즐쌤 학습리포트">`
    + `<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">`
    + `<meta property="og:image" content="${og}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">`
    + `<meta property="og:url" content="${esc(url)}"><meta name="twitter:card" content="summary_large_image">`);
  page = page.replace(/<div id="gate"/, () => `<article id="ssr" style="max-width:720px;margin:24px auto;padding:0 18px;font-size:14px;line-height:1.7">${ssr}</article><div id="gate"`);
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.status(200).send(page);
}
