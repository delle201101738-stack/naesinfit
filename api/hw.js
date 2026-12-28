// 반 · 숙제 관리 (선생님 비밀번호 필요) — 시험 기록과 별개
import { sql, ensure, readBody, checkPin, pinError, tokenFor, bump, stampOf, syncAuto } from "./_db.js";

const S = (v, n) => String(v ?? "").trim().slice(0, n);
const DAY = v => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : null);
const STATUS = new Set(["done", "part", "none", "skip"]);

async function snapshot() {
  await syncAuto().catch(e => console.error("[hw auto]", e));
  await sql`create table if not exists hw_notes (class_id bigint not null, day text not null, student text not null, note text not null default '', updated_at timestamptz not null default now(), primary key (class_id, day, student))`;
  const [classes, members, items, checks, students, views, attend, hwnotes] = await Promise.all([
    sql`select id, name, created_at, exam_date, exam_name, units from hw_classes order by right(name, 1), name`,
    sql`select class_id, student, focus from hw_members order by student`,
    sql`select id, class_id, day, title, memo, created_at, link, missions from hw_items order by day desc, id desc limit 1500`,
    sql`select item_id, student, status, score, memo, checked_at, auto, ms from hw_checks`,
    sql`select student, count(*)::int as n, max(created_at) as last, max(class_name) as cls from attempts group by student order by student`,
    sql`select student, day, first_at, last_at, n from report_views where last_at > now() - interval '60 days'`,
    sql`select class_id, day, student, status, memo from hw_attend where day >= to_char(now() - interval '120 days', 'YYYY-MM-DD')`,
    sql`select class_id, day, student, note from hw_notes where day >= to_char(now() - interval '120 days', 'YYYY-MM-DD')`
  ]);
  const [tp] = await sql`select v from hw_meta where k = 'mission_tpl'`;
  let tpl = null; try { tpl = tp ? JSON.parse(tp.v) : null; } catch (e) { tpl = null; }
  return { ok: true, classes, members, items, checks, students: students.map(r => r.student), stu: students, views, attend, hwnotes, tpl };
}

const cleanLink = v => { if (!v || typeof v !== "object") return null;
  const id = x => String(x || "").replace(/[^A-Za-z0-9_]/g, "").slice(0, 30);
  const units = [...new Set((Array.isArray(v.units) ? v.units : []).map(id).filter(Boolean))].slice(0, 40), parts = [...new Set((Array.isArray(v.parts) ? v.parts : []).map(id).filter(Boolean))].slice(0, 12);
  if (!units.length || !parts.length) return null;
  const map = o => Object.fromEntries(Object.entries(o && typeof o === "object" ? o : {}).slice(0, 60).map(([k, x]) => [id(k), S(x, 30)]));
  return { units, parts, min: Math.max(1, Math.min(100, Math.round(Number(v.min) || 80))), from: DAY(v.from) || "", lab: map(v.lab), pl: map(v.pl) }; };
// 🧩 세부미션: 글자 목록(최대 8개, 60자) / 해낸 미션 번호 목록
const cleanMs = v => { const a = (Array.isArray(v) ? v : []).map(x => S(x, 150)).filter(Boolean).slice(0, 8); return a.length ? a : null; };
const cleanDone = v => Array.isArray(v) ? [...new Set(v.map(x => Math.round(Number(x))).filter(x => Number.isFinite(x) && x >= 0 && x < 8))].sort((a, b) => a - b) : null;
const cleanTpl = v => (Array.isArray(v) ? v : []).slice(0, 20).map(t => ({ name: S(t && t.name, 30), kw: (Array.isArray(t && t.kw) ? t.kw : []).map(x => S(x, 30)).filter(Boolean).slice(0, 20),
  ms: cleanMs(t && t.ms) || [], app: !!(t && t.app) })).filter(t => t.name && t.ms.length);
const paperId = s => { let h = 5381; for (const ch of String(s).replace(/\s+/g, "")) h = ((h * 33) ^ ch.codePointAt(0)) >>> 0; return h.toString(36); };

export default async function handler(req, res) {
  const gate = await checkPin(req).catch(() => ({ ok: false, why: "ERR" }));
  if (!gate.ok) return res.status(gate.why === "ERR" ? 500 : 401).json({ error: gate.why === "ERR" ? "잠시 후 다시 해 주세요" : pinError(gate) });
  try {
    await ensure();
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "GET" && new URL(req.url, "http://x").searchParams.get("stamp")) return res.status(200).json({ ok: true, stamp: await stampOf("hw") });
    if (req.method === "GET") { const [st, snap] = await Promise.all([stampOf("hw"), snapshot()]); return res.status(200).json({ ...snap, stamp: st }); }
    if (req.method !== "POST") return res.status(405).json({ error: "GET·POST만 받습니다" });

    const b = await readBody(req);
    const id = Number(b.id) || 0;
    let out = { ok: true };
    switch (b.action) {
      case "class.create": {
        const name = S(b.name, 40); if (!name) return res.status(400).json({ error: "반 이름이 없습니다" });
        const [r] = await sql`insert into hw_classes (name) values (${name}) returning id`;
        out = { ok: true, id: r.id }; break;
      }
      case "class.rename": {
        const name = S(b.name, 40); if (!id || !name) return res.status(400).json({ error: "반 이름이 없습니다" });
        await sql`update hw_classes set name = ${name} where id = ${id}`; break;
      }
      case "class.delete": {
        if (!id) return res.status(400).json({ error: "반이 없습니다" });
        await sql`delete from hw_checks where item_id in (select id from hw_items where class_id = ${id})`;
        await sql`delete from hw_items where class_id = ${id}`;
        await sql`delete from hw_members where class_id = ${id}`;
        await sql`delete from hw_classes where id = ${id}`; break;
      }
      case "members.set": {
        const cid = Number(b.class_id) || 0; if (!cid) return res.status(400).json({ error: "반이 없습니다" });
        const list = [...new Set((Array.isArray(b.students) ? b.students : []).map(x => S(x, 20)).filter(Boolean))].slice(0, 200);
        await sql`delete from hw_members where class_id = ${cid} and not (student = any(${list}))`;
        for (const st of list) await sql`insert into hw_members (class_id, student) values (${cid}, ${st}) on conflict do nothing`;
        break;
      }
      // 지필(종이) 테스트 점수 수기 입력 → attempts에 scope '지필'로 저장 (그날 데일리 리포트·누적·반평균에 그대로 반영)
      // 같은 학생·같은 날·같은 교재·같은 시험 이름이면 덮어씀, 맞힌 수를 비우면 지움
      case "paper.save": {
        const day = DAY(b.day), book = S(b.book, 120), name = S(b.name, 40), total = Math.round(Number(b.total) || 0);
        if (!day || !book || !name || total < 1 || total > 1000) return res.status(400).json({ error: "날짜·교재·시험 이름·만점을 확인해 주세요" });
        const uid = S(b.unit_id, 20), cname = S(b.class_name, 40);
        // 📝 데일리테스트(dt 단원) 영역 칸은 앱 시험과 같은 영역 id로 저장 → 총점·반 석차에 같이 들어감
        const dtp = /^dt/.test(uid) && ["wmean", "dtv", "dtr", "dtg"].includes(b.part) ? b.part : "";
        const isW = !dtp && /단어/.test(name), oldP = "p_" + paperId(name), part = dtp || ((isW ? "pw_" : "p_") + paperId(name)), pname = dtp ? name + " (지필)" : "지필 · " + name;
        const at = `${day}T12:00:00+09:00`;
        const rows = (Array.isArray(b.rows) ? b.rows : []).slice(0, 200);
        let saved = 0, removed = 0;
        for (const r of rows) {
          const st = S(r.student, 20); if (!st) continue;
          const del = await sql`delete from attempts where student = ${st} and scope = '지필' and (part = ${part} or part = ${oldP}) and book = ${book}
            and to_char(created_at at time zone 'Asia/Seoul', 'YYYY-MM-DD') = ${day} returning id`;
          const c = r.correct === null || r.correct === "" || r.correct === undefined ? null : Math.round(Number(r.correct));
          if (c === null || !Number.isFinite(c)) { removed += del.length; continue; }
          const cc = Math.max(0, Math.min(total, c));
          await sql`insert into attempts (student, book, unit_id, class_name, part, part_name, scope, total, correct, pct, secs, detail, created_at)
            values (${st}, ${book}, ${uid}, ${cname}, ${part}, ${pname}, '지필', ${total}, ${cc}, ${Math.round(cc / total * 100)}, 0, '[]'::jsonb, ${at}::timestamptz)`;
          saved++;
        }
        out = { ok: true, saved, removed }; break;
      }
      case "item.create": {
        const cid = Number(b.class_id) || 0, day = DAY(b.day), title = S(b.title, 120);
        if (!cid || !day || !title) return res.status(400).json({ error: "반·날짜·숙제 내용을 모두 넣어 주세요" });
        const lk = cleanLink(b.link);
        const ms = cleanMs(b.missions);
        const [r] = await sql`insert into hw_items (class_id, day, title, memo, link, missions) values (${cid}, ${day}, ${title}, ${S(b.memo, 600)}, ${lk ? JSON.stringify(lk) : null}::jsonb, ${ms ? JSON.stringify(ms) : null}::jsonb) returning id`;
        if (lk) await syncAuto().catch(e => console.error("[hw auto]", e));
        out = { ok: true, id: r.id }; break;
      }
      case "item.update": {
        const day = DAY(b.day), title = S(b.title, 120);
        if (!id || !day || !title) return res.status(400).json({ error: "날짜·숙제 내용을 넣어 주세요" });
        await sql`update hw_items set day = ${day}, title = ${title}, memo = ${S(b.memo, 600)} where id = ${id}`;
        if (b.missions !== undefined) { const ms = cleanMs(b.missions);   // 미션을 바꾸면 범위를 벗어난 체크 번호는 정리
          const rm = Number.isInteger(b.msRemove) ? b.msRemove : -1;   // 중간 미션을 빼면 뒤 번호를 한 칸씩 당김
          if (rm >= 0) await sql`update hw_checks set ms = (select coalesce(jsonb_agg(case when (x)::int > ${rm} then (x)::int - 1 else (x)::int end), '[]'::jsonb) from jsonb_array_elements(ms) x where (x)::int <> ${rm}) where item_id = ${id} and ms is not null`;
          await sql`update hw_items set missions = ${ms ? JSON.stringify(ms) : null}::jsonb where id = ${id}`;
          await sql`update hw_checks set ms = (select coalesce(jsonb_agg(x), '[]'::jsonb) from jsonb_array_elements(ms) x where (x)::int < ${ms ? ms.length : 0}) where item_id = ${id} and ms is not null`;
          if (ms) await sql`update hw_checks set status = case when jsonb_array_length(ms) >= ${ms.length} then 'done' when jsonb_array_length(ms) > 0 then 'part' else status end
                            where item_id = ${id} and ms is not null and status in ('done', 'part')`; }   // 미션 수가 바뀌면 완료/일부 다시 계산
        await syncAuto().catch(e => console.error("[hw auto]", e)); break;
      }
      case "item.delete": {
        if (!id) return res.status(400).json({ error: "숙제가 없습니다" });
        await sql`delete from hw_checks where item_id = ${id}`;
        await sql`delete from hw_items where id = ${id}`; break;
      }
      case "check.set": {
        const iid = Number(b.item_id) || 0, st = S(b.student, 20), status = S(b.status, 8);
        if (!iid || !st) return res.status(400).json({ error: "숙제·학생이 없습니다" });
        if (!STATUS.has(status)) { await sql`delete from hw_checks where item_id = ${iid} and student = ${st}`; break; }
        const sc = b.score === "" || b.score == null || !Number.isFinite(+b.score) ? null : Math.max(0, Math.min(100, Math.round(+b.score)));
        const dn = cleanDone(b.ms);
        if (dn) await sql`insert into hw_checks (item_id, student, status, score, memo, ms, checked_at)
                  values (${iid}, ${st}, ${status}, ${sc}, ${S(b.memo, 300)}, ${JSON.stringify(dn)}::jsonb, now())
                  on conflict (item_id, student) do update
                  set status = excluded.status, score = excluded.score, memo = excluded.memo, ms = excluded.ms, auto = false, checked_at = now()`;
        else await sql`insert into hw_checks (item_id, student, status, score, memo, checked_at)
                  values (${iid}, ${st}, ${status}, ${sc}, ${S(b.memo, 300)}, now())
                  on conflict (item_id, student) do update
                  set status = excluded.status, score = excluded.score, memo = excluded.memo, auto = false, checked_at = now()`;
        break;
      }
      case "attempt.fix": {   // 다시 채점: 시험 기록의 맞힌 수·문항 기록 고치기 (점수는 올리기만 — 내려가지 않음)
        const aid = Number(b.id) || 0, det = Array.isArray(b.detail) ? b.detail : null;
        if (!aid || !det) return res.status(400).json({ error: "기록·문항이 없습니다" });
        const [a] = await sql`select total, correct from attempts where id = ${aid}`;
        if (!a) return res.status(404).json({ error: "기록이 없습니다" });
        const nc = Math.max(0, Math.min(a.total, Math.round(Number(b.correct))));
        if (!Number.isFinite(nc) || nc < a.correct) return res.status(400).json({ error: "점수는 올리기만 할 수 있어요" });
        await sql`update attempts set correct = ${nc}, pct = ${a.total ? Math.round(nc / a.total * 100) : 0}, detail = ${JSON.stringify(det).slice(0, 200000)}::jsonb where id = ${aid}`;
        out = { ok: true, id: aid, correct: nc }; break;
      }
      case "attempt.orig": {  // 재시 버튼으로 처음 본 데일리테스트 영역 → 본 시험 기록으로 바꾸기 (그 영역에 본 시험 기록이 없을 때만)
        const aid = Number(b.id) || 0, pn = S(b.part_name, 60);
        if (!aid || !pn) return res.status(400).json({ error: "기록·이름이 없습니다" });
        const [a] = await sql`select student, unit_id, part, scope from attempts where id = ${aid}`;
        if (!a) return res.status(404).json({ error: "기록이 없습니다" });
        if (a.scope !== "재시험") return res.status(400).json({ error: "재시 기록이 아니에요" });
        const [o] = await sql`select id from attempts where student = ${a.student} and unit_id = ${a.unit_id} and part = ${a.part} and scope not in ('재시험', '지필') limit 1`;
        if (o) return res.status(400).json({ error: "이미 본 시험 기록이 있어요" });
        await sql`update attempts set scope = '전체 한 번에', part_name = ${pn} where id = ${aid}`;
        out = { ok: true, id: aid }; break;
      }
      case "tpl.save": {      // 🧩 세부미션 템플릿 (선생님이 고친 것) · reset이면 기본값으로
        if (b.reset) await sql`delete from hw_meta where k = 'mission_tpl'`;
        else { const t = cleanTpl(b.tpl); if (!t.length) return res.status(400).json({ error: "템플릿이 비었어요" });
          await sql`insert into hw_meta (k, v) values ('mission_tpl', ${JSON.stringify(t)}) on conflict (k) do update set v = excluded.v`; }
        break;
      }
      case "hwnote.set": {      // 📝 숙제 검사 총평 — 반·날짜·학생마다 하나 (비우면 지움) · 학부모 리포트에 나감
        const cid = Number(b.class_id) || 0, day = DAY(b.day), st = S(b.student, 20), note = String(b.note || "").trim().slice(0, 2000);
        if (!cid || !day || !st) return res.status(400).json({ error: "반·날짜·학생이 없습니다" });
        await sql`create table if not exists hw_notes (class_id bigint not null, day text not null, student text not null, note text not null default '', updated_at timestamptz not null default now(), primary key (class_id, day, student))`;
        if (!note) await sql`delete from hw_notes where class_id = ${cid} and day = ${day} and student = ${st}`;
        else await sql`insert into hw_notes (class_id, day, student, note, updated_at) values (${cid}, ${day}, ${st}, ${note}, now())
                       on conflict (class_id, day, student) do update set note = excluded.note, updated_at = now()`;
        break;
      }
      case "attend.set": {      // 출결 한 명 (status 비우면 지움)
        const cid = Number(b.class_id) || 0, day = DAY(b.day), st = S(b.student, 20), status = S(b.status, 8);
        if (!cid || !day || !st) return res.status(400).json({ error: "반·날짜·학생이 없습니다" });
        if (!["on", "late", "absent", "etc"].includes(status)) { await sql`delete from hw_attend where class_id = ${cid} and day = ${day} and student = ${st}`; break; }
        await sql`insert into hw_attend (class_id, day, student, status, memo, updated_at) values (${cid}, ${day}, ${st}, ${status}, ${S(b.memo, 100)}, now())
                  on conflict (class_id, day, student) do update set status = excluded.status, memo = excluded.memo, updated_at = now()`;
        break;
      }
      case "attend.rest": {     // 아직 안 체크한 학생 모두 정시
        const cid = Number(b.class_id) || 0, day = DAY(b.day);
        if (!cid || !day) return res.status(400).json({ error: "반·날짜가 없습니다" });
        await sql`insert into hw_attend (class_id, day, student, status)
                  select m.class_id, ${day}, m.student, 'on' from hw_members m where m.class_id = ${cid}
                  on conflict (class_id, day, student) do nothing`;
        break;
      }
      case "member.focus": {    // ★ 집중관리 학생 · 사유 (비우면 해제)
        const cid = Number(b.class_id) || 0, st = S(b.student, 20);
        if (!cid || !st) return res.status(400).json({ error: "반·학생이 없습니다" });
        await sql`update hw_members set focus = ${S(b.focus, 80)} where class_id = ${cid} and student = ${st}`; break;
      }
      case "class.exam": {   // 반 내신 시험 날짜 (리포트 D-day)
        if (!id) return res.status(400).json({ error: "반이 없습니다" });
        await sql`update hw_classes set exam_date = ${DAY(b.exam_date) || ""}, exam_name = ${S(b.exam_name, 40)} where id = ${id}`; break;
      }
      case "class.units": {  // 🏫 반(학교) 시험범위 단원 체크 → 학생 앱 교재 목록에 그 단원만 보임 (reset이면 기본값으로)
        if (!id) return res.status(400).json({ error: "반이 없습니다" });
        const list = [...new Set((Array.isArray(b.units) ? b.units : []).map(x => S(x, 40)).filter(x => /^[A-Za-z0-9_]+$/.test(x)))].slice(0, 60);
        await sql`update hw_classes set units = ${b.reset ? null : list.join(",")} where id = ${id}`; break;
      }
      case "tokens.get": {   // 학부모에게 보낼 비공개 링크 토큰
        const list = [...new Set((Array.isArray(b.students) ? b.students : []).map(x => S(x, 20)).filter(Boolean))].slice(0, 300);
        return res.status(200).json({ ok: true, tokens: await tokenFor(list) });
      }
      case "note.set": {     // 선생님 코멘트 · 한마디 저장 (학부모 링크에 그대로 나감)
        const st = S(b.student, 20), day = DAY(b.day), kind = ["day", "week", "month"].includes(b.kind) ? b.kind : "day";
        if (!st || !day) return res.status(400).json({ error: "학생·날짜가 없습니다" });
        await sql`insert into report_notes (student, day, kind, headline, note, updated_at)
                  values (${st}, ${day}, ${kind}, ${S(b.headline, 200)}, ${String(b.note || "").slice(0, 4000)}, now())
                  on conflict (student, day, kind) do update set headline = excluded.headline, note = excluded.note, updated_at = now()`;
        break;
      }
      case "student.merge": {   // 이름 정리: from 이름의 모든 기록을 to 이름으로 (동명이인은 선생님이 고를 때만)
        const from = S(b.from, 20), to = S(b.to, 20);
        if (!from || !to || from === to) return res.status(400).json({ error: "합칠 이름을 골라 주세요" });
        const a = await sql`update attempts set student = ${to} where student = ${from} returning id`;
        await sql`update dictation set student = ${to} where student = ${from}`;
        await sql`delete from hw_checks k where k.student = ${from} and exists (select 1 from hw_checks k2 where k2.item_id = k.item_id and k2.student = ${to})`;
        await sql`update hw_checks set student = ${to} where student = ${from}`;
        await sql`delete from report_notes n where n.student = ${from} and exists (select 1 from report_notes n2 where n2.student = ${to} and n2.day = n.day and n2.kind = n.kind)`;
        await sql`update report_notes set student = ${to} where student = ${from}`;
        await sql`delete from report_views v where v.student = ${from} and exists (select 1 from report_views v2 where v2.student = ${to} and v2.day = v.day)`;
        await sql`update report_views set student = ${to} where student = ${from}`;
        await sql`delete from report_tokens where student = ${from}`;
        await sql`delete from hw_members m where m.student = ${from} and exists (select 1 from hw_members m2 where m2.class_id = m.class_id and m2.student = ${to})`;
        await sql`update hw_members set student = ${to} where student = ${from}`;
        out = { ok: true, moved: a.length }; break;
      }
      case "export": {          // 엑셀 백업용 전체 자료
        const [cl, mem, it, ck, at, nt, vw, at2] = await Promise.all([
          sql`select id, name, exam_date, exam_name, created_at from hw_classes order by id`,
          sql`select c.name as class_name, m.student from hw_members m join hw_classes c on c.id = m.class_id order by c.name, m.student`,
          sql`select i.id, c.name as class_name, i.day, i.title, i.memo from hw_items i join hw_classes c on c.id = i.class_id order by i.day, i.id`,
          sql`select k.item_id, i.day, c.name as class_name, i.title, k.student, k.status, k.score, k.memo, k.checked_at
              from hw_checks k join hw_items i on i.id = k.item_id join hw_classes c on c.id = i.class_id order by i.day, c.name, k.student`,
          sql`select id, student, class_name, book, unit_id, part, part_name, scope, total, correct, pct, secs, created_at from attempts order by created_at limit 50000`,
          sql`select student, day, kind, headline, note, updated_at from report_notes order by day, student`,
          sql`select student, day, first_at, last_at, n from report_views order by day, student`,
          sql`select c.name as class_name, a.day, a.student, a.status, a.memo from hw_attend a join hw_classes c on c.id = a.class_id order by a.day, c.name, a.student`
        ]);
        return res.status(200).json({ ok: true, classes: cl, members: mem, items: it, checks: ck, attempts: at, notes: nt, views: vw, attend: at2 });
      }
      case "ai.streak": {   // 연속 부분재시·연속 통재시 → 학부모 코멘트 AI 초안 (저장은 note.set)
        const key = process.env.ANTHROPIC_API_KEY; if (!key) return res.status(400).json({ error: "AI 키(ANTHROPIC_API_KEY)가 설정되어 있지 않아요" });
        const st = S(b.student, 20), day = DAY(b.day);
        if (!st || !day) return res.status(400).json({ error: "학생·날짜가 없습니다" });
        const [prev] = await sql`select headline, note from report_notes where student = ${st} and day = ${day} and kind = 'day'`;
        const SYS = `너는 영어 학원 '헤이즐쌤'의 담당 선생님이다. 데일리테스트에서 2회 연속 부분재시 또는 통재시가 나온 학생의 학부모께 보낼 코멘트를 쓴다.
규칙:
- 주어진 기록(회차·영역·점수·판정·재시 상태·틀린 것)에 있는 사실만 쓴다. 없는 장면·태도·말·숫자를 지어내지 않는다.
- 결론부터 쓴다. 첫 문장은 반드시 '○○이는 [영역]이 2회 연속 통재시입니다.' 또는 '○○이는 [영역]이 2회 연속 부분재시입니다.' 꼴(영역이 여럿이면 '어휘와 어법이'). 바로 이어서 '[영역]은 집중 보완이 필요합니다.'
- 문체는 습니다체로 통일한다(~입니다, ~했습니다, ~하겠습니다, ~부탁드립니다). '~해요/~예요' 금지.
- 가독성: 문단 4개, 문단 사이에 빈 줄 하나. 한 문장은 짧게(40자 안팎), 한 문단은 1~2문장.
  1문단: 결론(위 두 문장).
  2문단: 근거 — 지난 회차 → 이번 회차 그 영역 점수, 틀린 것이 있으면 두세 개만 예로.
  3문단: 학원 보완 — 재시를 통과할 때까지 남아서 다시 보고, 틀린 부분을 다시 공부시키겠다는 내용(재시 상태가 있으면 한 줄로).
  4문단: 가정 부탁 한 가지 — 그 영역 복습을 챙겨 봐 주시기 부탁.
- 연속 통재시는 '꼭 확인 부탁드립니다'의 무게로, 연속 부분재시는 '조금만 더 채우면 됩니다'의 무게로 쓴다. 과장·낙인·AI 말투 금지. 통과한 다른 영역 칭찬은 2문단에 한 구절까지만.
- 별표·글머리표·마크다운 기호는 쓰지 않는다(리포트에 글자 그대로 나간다).
- 학생 이름은 성을 빼고 부른다(김지유 → 지유는, 박준석 → 준석이는).
- headline: 결론 한 줄, 습니다체, 25자 안팎. 예: '어휘가 2회 연속 통재시입니다' / '어법 2회 연속 부분재시 · 집중 보완이 필요합니다'.
- 출력 형식(다른 말 없이 이것만):
<headline>한 줄</headline>
<note>코멘트 본문</note>`;
        const msg = `학생: ${st} / 날짜: ${day}\n${String(b.info || "").slice(0, 2500)}`;
        const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST",
          headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
          body: JSON.stringify({ model: process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5", max_tokens: 4000, system: SYS, messages: [{ role: "user", content: msg }] }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) return res.status(502).json({ error: "AI 요청 실패: " + ((j.error && j.error.message) || r.status) });
        const txt = (j.content || []).map(c => c.text || "").join("");
        const tag = t => { const m = txt.match(new RegExp("<" + t + ">([\\s\\S]*?)</" + t + ">")); return m ? m[1].trim() : ""; };
        let o = { headline: tag("headline"), note: tag("note") };
        if (!o.note) { const m = txt.match(/\{[\s\S]*\}/); try { if (m) o = JSON.parse(m[0].replace(/\n/g, "\\n")); } catch (e) {} }
        if (!o.note) { console.error("[hw ai.streak] 읽기 실패", txt.slice(0, 300)); return res.status(502).json({ error: "AI 답을 읽지 못했어요 — 다시 눌러 주세요", why: { stop: j.stop_reason || "", model: j.model || "", types: (j.content || []).map(c => c.type).join(","), raw: txt.slice(0, 400) } }); }
        o.note = String(o.note).replace(/\*\*/g, ""); o.headline = String(o.headline || "").replace(/\*\*/g, "");
        return res.status(200).json({ ok: true, headline: S(o.headline, 200), note: String(o.note || "").trim().slice(0, 4000), prev: prev || null });
      }
      default: return res.status(400).json({ error: "알 수 없는 요청입니다" });
    }
    out.stamp = await bump("hw");
    return res.status(200).json(out);
  } catch (e) {
    console.error("[hw]", e);
    res.status(500).json({ error: "숙제 정보를 저장하지 못했습니다" });
  }
}
