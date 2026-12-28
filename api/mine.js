// 학생 본인 기록 조회 — 이름으로만 조회합니다(비밀번호 없음).
import { sql, ensure, dtStand } from "./_db.js";
import { ensureMock, itemScore, baseName } from "./_mock.js";

export default async function handler(req, res) {
  try {
    const u = new URL(req.url, "http://x");
    const student = (u.searchParams.get("student") || "").trim().slice(0, 20);
    const id = u.searchParams.get("id");
    if (!student) return res.status(400).json({ error: "이름이 없습니다" });
    await ensure();
    res.setHeader("Cache-Control", "no-store");

    // 📝 데일리테스트 총점·반 석차 (학생 본인 것만)
    if (u.searchParams.get("dtrank")) {
      const unit = (u.searchParams.get("unit") || "").trim().slice(0, 20);
      return res.status(200).json({ ok: true, dt: await dtStand(student, unit || null) });
    }
    // 📕 월말평가 솔루션: 본인이 틀린 문항 번호만 (선생님이 확정한 OMR만). 아직이면 wrong = null
    const mon = u.searchParams.get("monthly") || "";
    if (/^\d{4}-\d{2}$/.test(mon)) {
      await ensureMock();
      const cls = (u.searchParams.get("cls") || "").trim().slice(0, 40);
      const R = await sql`select s.student, s.marks, s.subs, e.cfg, c.name as cls from mock_sheets s join mock_exams e on e.id = s.exam_id left join hw_classes c on c.id = e.class_id
                          where s.confirmed and e.cfg->>'kind' = 'monthly' and e.cfg->>'month' = ${mon} order by e.day desc, e.id desc`;
      let L = R.filter(r => r.student === student);
      if (!L.length) { L = R.filter(r => r.cls === cls && baseName(r.student) === student); if (new Set(L.map(r => r.student)).size > 1) L = []; }   // 동명이인이면 추측하지 않음
      const r = L.find(x => x.cls === cls) || L[0];
      if (!r) return res.status(200).json({ ok: true, wrong: null });
      return res.status(200).json({ ok: true, wrong: (r.cfg.items || []).filter(it => !itemScore(it, r).ok).map(it => String(it.n)) });
    }
    if (id) {
      const [row] = await sql`
        select id, book, unit_id, part, part_name, scope, total, coalesce(score, correct) as correct, pct, secs, detail, created_at
        from attempts where id = ${Number(id)} and student = ${student} limit 1`;
      return res.status(200).json({ ok: true, row: row || null });
    }
    const rows = await sql`
      select id, book, unit_id, part, part_name, scope, total, coalesce(score, correct) as correct, pct, secs, created_at
      from attempts where student = ${student}
      order by created_at desc limit 300`;
    res.status(200).json({ ok: true, rows });
  } catch (e) {
    console.error("[mine]", e);
    res.status(500).json({ error: "기록을 불러오지 못했습니다" });
  }
}
