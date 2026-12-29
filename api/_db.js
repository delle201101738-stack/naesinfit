import { neon } from "@neondatabase/serverless";
import { TEACHER_PIN } from "./_config.js";
import { ROSTER, ROSTER_VERSION } from "./_roster.js";

const URL_ =
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL ||
  process.env.POSTGRES_PRISMA_URL ||
  process.env.DATABASE_URL_UNPOOLED ||
  process.env.POSTGRES_URL_NON_POOLING;

if (!URL_) console.warn("[naesinfit] 데이터베이스 주소(DATABASE_URL)가 설정되지 않았습니다.");

export const sql = URL_ ? neon(URL_) : null;

let ready = false;
export async function ensure() {
  if (!sql) throw new Error("NO_DB");
  if (ready) return;
  await sql`
    create table if not exists attempts (
      id          bigserial primary key,
      student     text        not null,
      book        text        not null default '영어II 천재(강상구) 1과',
      part        text        not null,
      part_name   text        not null,
      scope       text        not null,
      total       int         not null,
      correct     int         not null,
      pct         int         not null,
      secs        int         not null default 0,
      detail      jsonb       not null default '[]'::jsonb,
      created_at  timestamptz not null default now()
    )`;
  await sql`create index if not exists attempts_created_idx on attempts (created_at desc)`;
  await sql`create index if not exists attempts_student_idx on attempts (student)`;
  // 단원 id (예: ce2ne03) — 리포트가 교재 이름 대신 정확한 단원으로 묶도록
  await sql`alter table attempts add column if not exists unit_id text not null default ''`;
  await sql`alter table attempts add column if not exists class_name text not null default ''`;
  // 동형모고 점수(소수점) — correct는 정수라 86.8점이 87로 보이던 것 방지. 있으면 이 값을 맞힌 수 대신 씀
  await sql`alter table attempts add column if not exists score real`;
  await sql`alter table attempts add column if not exists away jsonb`;   // 📵 시험 중 화면 이탈 {n, ev:[[시각, 초]]}
  // 🎧 듣기 딕테이션 점수 — 시험(attempts)과 따로 둬서 평균·재시 판정·반 석차에 안 섞임
  await sql`create table if not exists dictation (
      id bigserial primary key, uid text not null unique, student text not null, class_name text not null default '', unit_id text not null,
      q text not null, mode text not null, total int not null, correct int not null, hints int not null default 0,
      miss jsonb not null default '[]'::jsonb, created_at timestamptz not null default now())`;
  await sql`create index if not exists dictation_student_idx on dictation (student)`;
  // 반 · 숙제 검사 (시험과 별개)
  await sql`create table if not exists hw_classes (
      id bigserial primary key, name text not null, created_at timestamptz not null default now())`;
  await sql`create table if not exists hw_members (
      class_id bigint not null, student text not null, primary key (class_id, student))`;
  await sql`create table if not exists hw_items (
      id bigserial primary key, class_id bigint not null, day text not null,
      title text not null, memo text not null default '', created_at timestamptz not null default now())`;
  await sql`create table if not exists hw_checks (
      item_id bigint not null, student text not null, status text not null,
      score int, memo text not null default '', checked_at timestamptz not null default now(),
      primary key (item_id, student))`;
  // 학부모용: 선생님 코멘트 저장 · 학생별 비공개 링크 · 반 시험(D-day)
  await sql`create table if not exists report_notes (
      student text not null, day text not null, kind text not null default 'day',
      headline text not null default '', note text not null default '', updated_at timestamptz not null default now(),
      primary key (student, day, kind))`;
  await sql`create table if not exists report_tokens (
      token text primary key, student text not null unique, created_at timestamptz not null default now())`;
  await sql`alter table hw_members add column if not exists focus text not null default ''`;   // ★ 집중관리 사유
  await sql`alter table hw_classes add column if not exists exam_date text not null default ''`;
  await sql`alter table hw_classes add column if not exists exam_name text not null default ''`;
  // 🏫 학교(반)별 시험범위 단원 id 목록 (쉼표 구분). null = 아직 안 정함 → content/index.json ranges 기본값
  await sql`alter table hw_classes add column if not exists units text`;
  // 🔗 앱 테스트 연결 숙제: link = {units:[단원], parts:[파트], min:기준%, from:'YYYY-MM-DD', lab:{단원:이름}, pl:{파트:이름}} · auto = 자동 검사 칸
  await sql`alter table hw_items add column if not exists link jsonb`;
  await sql`alter table hw_checks add column if not exists auto boolean not null default false`;
  // 🧩 숙제 세부미션: hw_items.missions = ["단어 암기", …] · hw_checks.ms = 학생이 해낸 미션 번호 [0, 2]
  await sql`alter table hw_items add column if not exists missions jsonb`;
  await sql`alter table hw_checks add column if not exists ms jsonb`;
  // 📖 학생 앱 단어 공부칸: 외운 단어 수
  await sql`create table if not exists vstudy (
      student text not null, unit_id text not null, known int not null default 0, total int not null default 0,
      updated_at timestamptz not null default now(), primary key (student, unit_id))`;
  // 출결: 정시(on) · 지각(late) · 결석(absent) · 기타(etc)
  await sql`create table if not exists hw_attend (
      class_id bigint not null, day text not null, student text not null, status text not null,
      memo text not null default '', updated_at timestamptz not null default now(), primary key (class_id, day, student))`;
  // 꼼꼼한 인터뷰 리포트 (조교 입력시트에서 동기화)
  await sql`create table if not exists interview_reports (
      id bigserial primary key, sheet_id text not null, sheet_name text not null default '', row_no int not null default 0,
      day text not null, round int not null default 1, sheet_student text not null, student text not null, cls text not null default '',
      data jsonb not null default '{}'::jsonb, memo_hash text not null default '',
      c_title text not null default '', c_body text not null default '', c_src text not null default 'memo',
      memo_changed boolean not null default false, synced_at timestamptz not null default now(),
      unique (sheet_id, sheet_student, day, round))`;
  // 인터뷰 누적 시작값 (예전 구글 시트에 쌓인 회차별 등급·마지막 미션)
  await sql`create table if not exists iv_seed (student text primary key, data jsonb not null default '{}'::jsonb, updated_at timestamptz not null default now())`;
  await sql`alter table interview_reports add column if not exists x_special text not null default ''`;   // 선생님이 화면에서 적은 특이사항
  await sql`alter table interview_reports add column if not exists c_areas jsonb not null default '[]'::jsonb`;   // 영역별 한 줄 평 (등급 칩 아래 · 피드백에 맞게)
  // 학부모 링크 열람 기록 · 비밀번호 틀림 잠금
  await sql`create table if not exists report_views (
      student text not null, day text not null, first_at timestamptz not null default now(),
      last_at timestamptz not null default now(), n int not null default 1, primary key (student, day))`;
  await sql`create table if not exists pin_fails (
      ip text primary key, n int not null default 0, until timestamptz, updated_at timestamptz not null default now())`;
  // 학원 명단(학교+학년 = 반) 한 번만 넣기 — 버전이 바뀌면 다시 맞춤 (있는 학생·반은 그대로 둠)
  await sql`create table if not exists hw_meta (k text primary key, v text not null)`;
  await sql`create table if not exists iv_input (cid bigint not null, day text not null, student text not null, input jsonb not null default '{}'::jsonb, updated_at timestamptz not null default now(), primary key (cid, day, student))`;
  const [mv] = await sql`select v from hw_meta where k = 'roster'`;
  if (!mv || mv.v !== ROSTER_VERSION) {
    for (const [cname, names] of Object.entries(ROSTER)) {
      let [c] = await sql`select id from hw_classes where name = ${cname} order by id limit 1`;
      if (!c) [c] = await sql`insert into hw_classes (name) values (${cname}) returning id`;
      for (const n of names) await sql`insert into hw_members (class_id, student) values (${c.id}, ${n}) on conflict do nothing`;
    }
    await sql`insert into hw_meta (k, v) values ('roster', ${ROSTER_VERSION}) on conflict (k) do update set v = excluded.v`;
  }
  // 예전에 구분자 없이 쓴 이름(김강민)의 시험 기록 → 명단 이름(김강민j)으로 한 번 옮김 (명단 전체에서 그 이름이 하나뿐일 때만)
  const [am] = await sql`select v from hw_meta where k = 'alias'`;
  if (!am || am.v !== ROSTER_VERSION) {
    await sql`with m as (select distinct student, regexp_replace(student, '[A-Za-z0-9]+$', '') as b from hw_members),
                   u as (select b, min(student) as s from m group by b having count(*) = 1)
              update attempts a set student = u.s from u where a.student = u.b and u.b <> u.s and u.b <> ''`;
    await sql`insert into hw_meta (k, v) values ('alias', ${ROSTER_VERSION}) on conflict (k) do update set v = excluded.v`;
  }
  ready = true;
}

// 학부모 링크용 비공개 토큰 (추측 불가 10자)
// 여러 조교 동시 입력: 무언가 바뀌면 도장(시각)을 찍고, 화면은 도장만 가볍게 확인해서 바뀐 것만 다시 불러옴
export async function bump(k) {   // 숫자 도장 +1 (한 번에 하나씩 올라감)
  const [r] = await sql`insert into hw_meta (k, v) values (${"stamp:" + k}, '1')
    on conflict (k) do update set v = (coalesce(nullif(regexp_replace(hw_meta.v, '[^0-9]', '', 'g'), ''), '0')::bigint + 1)::text returning v`;
  return Number(r.v);
}
/* 🔗 앱 테스트 연결 숙제 자동 검사 — 숙제 낸 날(from)부터 검사일(day) 밤까지 본 기록 중 단원·파트별 최고점
   모두 기준 이상 = 완료, 응시·공부칸 기록이 있으면 일부, 검사일이 지났는데 아무것도 없으면 안 함.
   선생님·조교가 직접 고친 칸(auto=false)은 건드리지 않음. 바뀐 칸이 있으면 hw 도장 +1 */
export async function syncAuto() {
  const kd = v => new Date(new Date(v).getTime() + 9 * 3600e3).toISOString().slice(0, 10);
  const items = await sql`select id, class_id, day, link, created_at from hw_items where link is not null and day >= to_char(now() - interval '60 days', 'YYYY-MM-DD')`;
  const L0 = items.map(i => ({ ...i, L: typeof i.link === "string" ? JSON.parse(i.link) : i.link })).filter(i => i.L && Array.isArray(i.L.units) && i.L.units.length && Array.isArray(i.L.parts) && i.L.parts.length);
  if (!L0.length) return 0;
  const fromOf = i => (/^\d{4}-\d{2}-\d{2}$/.test(i.L.from || "") ? i.L.from : kd(i.created_at));
  const units = [...new Set(L0.flatMap(i => i.L.units))], ids = L0.map(i => +i.id), cids = [...new Set(L0.map(i => +i.class_id))];
  const first = L0.map(fromOf).sort()[0];
  const [att, mem, study, ex] = await Promise.all([
    sql`select student, unit_id, part, pct, secs, created_at from attempts where unit_id = any(${units}) and created_at >= ${first + "T00:00:00+09:00"}::timestamptz`,
    sql`select class_id, student from hw_members where class_id = any(${cids})`,
    sql`select student, unit_id, known, total from vstudy where unit_id = any(${units})`,
    sql`select item_id, student, status, score, memo, auto from hw_checks where item_id = any(${ids})`]);
  const today = kd(Date.now()); let n = 0;
  const mmss = s => (s >= 60 ? Math.floor(s / 60) + "분 " : "") + (s % 60) + "초";
  for (const it of L0) {
    const L = it.L, min = Number(L.min) || 80, t0 = Date.parse(fromOf(it) + "T00:00:00+09:00"), t1 = Date.parse(it.day + "T23:59:59.999+09:00");
    const req = []; L.units.forEach(u => L.parts.forEach(p => req.push(u + "|" + p)));
    for (const m of mem.filter(x => +x.class_id === +it.class_id)) {
      const st = m.student, cur = ex.find(k => +k.item_id === +it.id && k.student === st);
      if (cur && !cur.auto) continue;
      const my = att.filter(a => a.student === st && L.units.includes(a.unit_id) && L.parts.includes(a.part) && (t => t >= t0 && t <= t1)(new Date(a.created_at).getTime()));
      const best = {}; my.forEach(a => { const k = a.unit_id + "|" + a.part; if (!best[k] || a.pct > best[k].pct) best[k] = a; });
      const sv = study.filter(v => v.student === st && L.units.includes(v.unit_id)), sk = sv.reduce((s, v) => s + v.known, 0), stt = sv.reduce((s, v) => s + v.total, 0);
      const pass = req.filter(k => best[k] && best[k].pct >= min).length;
      const status = pass === req.length ? "done" : (my.length || sk) ? "part" : (today >= it.day ? "none" : "");
      const lab = u => (L.lab && L.lab[u]) || u, pl = p => (L.pl && L.pl[p]) || p;
      const parts = req.length <= 4 ? req.map(k => { const [u, p] = k.split("|"); return `${L.units.length > 1 ? lab(u) + " " : ""}${pl(p)} ${best[k] ? best[k].pct + "점" : "미응시"}`; }).join(" · ")
                                    : `${pass}/${req.length}개 통과`;
      const secs = Object.values(best).reduce((s, a) => s + (Number(a.secs) || 0), 0);
      const memo = status === "none" ? "앱 테스트 미응시" + (stt ? ` · 공부칸 ${sk}/${stt}` : "")
        : [parts, my.length ? `${my.length}회` : "", secs ? mmss(secs) : "", stt ? `공부칸 ${sk}/${stt}` : ""].filter(Boolean).join(" · ");
      const score = Math.round(req.reduce((s, k) => s + (best[k] ? best[k].pct : 0), 0) / req.length);
      if (!status) { if (cur) { await sql`delete from hw_checks where item_id = ${it.id} and student = ${st} and auto`; n++; } continue; }
      if (cur && cur.status === status && cur.score === score && cur.memo === memo) continue;
      await sql`insert into hw_checks (item_id, student, status, score, memo, auto, checked_at) values (${it.id}, ${st}, ${status}, ${score}, ${memo.slice(0, 300)}, true, now())
                on conflict (item_id, student) do update set status = excluded.status, score = excluded.score, memo = excluded.memo, auto = true, checked_at = now()
                where hw_checks.auto`;
      n++;
    }
  }
  if (n) await bump("hw");
  return n;
}
export async function stampOf(k) {
  const [r] = await sql`select v from hw_meta where k = ${"stamp:" + k}`;
  return r ? Number(String(r.v).replace(/[^0-9]/g, "")) || 0 : 0;
}
export async function tokenFor(students) {
  const out = {};
  const have = await sql`select token, student from report_tokens where student = any(${students})`;
  have.forEach(r => { out[r.student] = r.token; });
  const A = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  for (const s of students) {
    if (out[s]) continue;
    const { randomBytes } = await import("node:crypto");
    const t = [...randomBytes(10)].map(b => A[b % A.length]).join("");
    await sql`insert into report_tokens (token, student) values (${t}, ${s}) on conflict (student) do nothing`;
    const [r] = await sql`select token from report_tokens where student = ${s}`;
    out[s] = r.token;
  }
  return out;
}

// 이름 칸에 학교·학년을 같이 쓴 경우(김지연_경인1, 경인고 1_ 김지연, 이서준(경인1)) → 명단 이름 찾기
// 명단 이름(구분 글자 뺀 한글)이 앞뒤에 다른 한글 없이 들어 있을 때만, 딱 한 명일 때만 인정 (이준 ⊄ 이준희)
export function nameFromText(text, members, hintClass) {
  const str = String(text || "").replace(/학년/g, " ");
  const H = /[가-힣]/;
  const base = s => s.replace(/[A-Za-z0-9]+$/, "");
  const has = b => { let i = str.indexOf(b); while (i >= 0) { if (!H.test(str[i - 1] || "") && !H.test(str[i + b.length] || "")) return true; i = str.indexOf(b, i + 1); } return false; };
  let cand = members.filter(m => { const b = base(m.student || m); return b.length >= 2 && has(b); });
  const uniq = [...new Set(cand.map(m => m.student || m))];
  if (uniq.length <= 1) return uniq[0] || null;
  if (hintClass) { const h = [...new Set(cand.filter(m => m.class_name === hintClass).map(m => m.student))]; if (h.length === 1) return h[0]; }
  const hinted = [...new Set(cand.filter(m => m.class_name && str.includes(m.class_name.replace(/[0-9]/g, "").replace(/고$/, ""))).map(m => m.student))];
  return hinted.length === 1 ? hinted[0] : null;
}

export function readBody(req) {
  if (req.body && typeof req.body === "object") return Promise.resolve(req.body);
  return new Promise((resolve, reject) => {
    let s = "";
    req.on("data", (c) => { s += c; if (s.length > 4e6) reject(new Error("TOO_BIG")); });
    req.on("end", () => { try { resolve(JSON.parse(s || "{}")); } catch (e) { reject(e); } });
    req.on("error", reject);
  });
}

// 선생님 비밀번호 확인 — 같은 곳에서 8번 틀리면 15분 잠금
const ipOf = req => String(req.headers["x-forwarded-for"] || req.headers["x-real-ip"] || "?").split(",")[0].trim().slice(0, 60);
export async function checkPin(req) {
  // Vercel 환경변수 TEACHER_PIN 이 있으면 그것을, 없으면 api/_config.js 의 값을 씁니다.
  const pin = process.env.TEACHER_PIN || TEACHER_PIN;
  if (!pin) return { ok: false, why: "NO_PIN" };
  const got = String(req.headers["x-pin"] || new URL(req.url, "http://x").searchParams.get("pin") || "");
  if (!got) return { ok: false, why: "BAD_PIN" };
  await ensure();
  const ip = ipOf(req);
  const [f] = await sql`select n, until from pin_fails where ip = ${ip}`;
  if (f && f.until && new Date(f.until) > new Date()) {
    const min = Math.ceil((new Date(f.until) - new Date()) / 60000);
    return { ok: false, why: "LOCKED", min };
  }
  if (got === pin) { if (f) await sql`delete from pin_fails where ip = ${ip}`; return { ok: true }; }
  const n = f && (!f.until || new Date(f.until) <= new Date()) && f.n < 8 ? f.n + 1 : 1;
  const until = n >= 8 ? new Date(Date.now() + 15 * 60000).toISOString() : null;
  await sql`insert into pin_fails (ip, n, until, updated_at) values (${ip}, ${n}, ${until}, now())
            on conflict (ip) do update set n = excluded.n, until = excluded.until, updated_at = now()`;
  return { ok: false, why: until ? "LOCKED" : "BAD_PIN", min: until ? 15 : 0, left: 8 - n };
}
export function pinError(g) {
  if (g.why === "NO_PIN") return "선생님 비밀번호가 아직 설정되지 않았습니다";
  if (g.why === "LOCKED") return `비밀번호를 여러 번 틀려서 잠겼어요. ${g.min || 15}분 뒤에 다시 해 주세요`;
  return g.left != null && g.left <= 3 ? `비밀번호가 맞지 않습니다 (${g.left}번 더 틀리면 15분 잠겨요)` : "비밀번호가 맞지 않습니다";
}

/* 📝 예비고1 데일리테스트 총점·반 석차 (누적)
   회차(unit_id가 dt로 시작)마다 학생별 '처음 본 날'의 영역 최고 점수를 더함('맞게 썼어요' 정정 포함, 다른 날 재응시는 제외) — 재시험·오답노트는 빼고, 그 영역 전체 길이(가장 긴 total)로 본 기록만.
   반(hw_members)마다 모든 영역을 본 학생끼리 석차(동점은 같은 등수). unitId를 주면 그 회차만. */
export async function dtStand(student, unitId, group) {   // group = 여러 반을 합칠 때 학생 이름 모음 → 그 학생들끼리 석차·평균
  const cls = group ? [{ id: 0, name: "전체" }] : await sql`select c.id, c.name from hw_members m join hw_classes c on c.id = m.class_id where m.student = ${student}`;
  if (!cls.length) return [];
  const ids = cls.map(c => Number(c.id));
  const mem = group ? group.map(s => ({ class_id: 0, student: s })) : await sql`select class_id, student from hw_members where class_id = any(${ids})`;
  const names = [...new Set(mem.map(m => m.student).concat([student]))];
  const rows = await sql`
    with x as (
      select student, unit_id, part, total, scope, coalesce(score, correct)::float as c, created_at,
             to_char(created_at at time zone 'Asia/Seoul', 'YYYY-MM-DD') as day,
             coalesce(max(total) filter (where scope <> '지필') over (partition by unit_id, part),
                      max(total) over (partition by unit_id, part)) as mt   -- 영역 전체 길이 = 앱 응시 기준(지필 만점이 달라도 앱 기록이 빠지지 않게)
      from attempts
      where unit_id like 'dt%' and part in ('wmean', 'dtv', 'dtr', 'dtg') and scope <> '재시험' and part_name not like '오답노트%' and total > 0
    ), f as (
      select *, min(day) over (partition by student, unit_id, part) as fd from x where total = mt or scope = '지필'
    )
    select distinct on (student, unit_id, part) student, unit_id, part, mt as total,
           case when total = mt then c else c * mt / total end as c, c as oc, total as ot, created_at   -- 지필 만점이 다르면 앱 만점으로 환산(총점·석차용), 영역 칸은 원래 점수(oc/ot)
    from f where day = fd and student = any(${names})
    order by student, unit_id, part, c desc, created_at asc`;
  const R = rows.filter(r => !unitId || r.unit_id === unitId);
  const parts = {}, me = {};
  R.forEach(r => { (parts[r.unit_id] ||= {})[r.part] = r.total; });
  const per = {};   // unit → student → {c, parts, at}
  R.forEach(r => { const u = (per[r.unit_id] ||= {}), s = (u[r.student] ||= { c: 0, t: 0, n: 0, at: r.created_at, ps: {} });
    s.c += r.c; s.t += r.total; s.n++; s.ps[r.part] = { c: Math.round(r.oc * 10) / 10, t: r.ot }; if (new Date(r.created_at) < new Date(s.at)) s.at = r.created_at; });
  const out = [], r1 = v => Math.round(v * 10) / 10;
  for (const u of Object.keys(per).sort()) {
    const P = parts[u], np = Object.keys(P).length, max = Object.values(P).reduce((a, b) => a + b, 0), mine = per[u][student];
    if (!mine) continue;
    const done = mine.n === np;
    for (const c of cls) {
      const inC = new Set(mem.filter(m => +m.class_id === +c.id).map(m => m.student));
      const L = Object.entries(per[u]).filter(([s, v]) => inC.has(s) && v.n === np).map(([s, v]) => v.c).sort((a, b) => b - a);
      const rank = done ? L.filter(v => v > mine.c + 1e-9).length + 1 : null;
      out.push({ unit: u, no: u.replace(/^dt/, "") + "회차", cls: c.name, total: r1(mine.c), max, p100: max ? Math.round(mine.c / max * 100) : 0,
        done, rank, n: L.length, avg: L.length ? r1(L.reduce((a, b) => a + b, 0) / L.length) : null,
        avg100: L.length && max ? Math.round(L.reduce((a, b) => a + b, 0) / L.length / max * 100) : null,
        day: new Date(new Date(mine.at).getTime() + 9 * 3600e3).toISOString().slice(0, 10), parts: mine.ps });
    }
  }
  return out;
}
