"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { setUnitBiz } from "../../actions";
import type { UnitBiz } from "@/lib/acctMeta";

const FIELDS: { key: keyof UnitBiz; label: string; ph: string }[] = [
  { key: "name", label: "상호", ph: "비우면 거래처명 + 지점명" },
  { key: "bizNo", label: "사업자번호", ph: "000-00-00000" },
  { key: "ceo", label: "대표자명", ph: "홍길동" },
  { key: "email", label: "세금계산서 이메일", ph: "tax@example.com" },
  { key: "bizType", label: "업태", ph: "예: 도소매" },
  { key: "bizItem", label: "종목", ph: "예: 커피" },
  { key: "address", label: "주소", ph: "사업장 주소" },
];

function UnitRow({
  accountId,
  unit,
  initial,
}: {
  accountId: string;
  unit: string;
  initial: UnitBiz;
}) {
  const router = useRouter();
  const [, start] = useTransition();
  const [v, setV] = useState<UnitBiz>(initial);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  function save() {
    setSaved(false);
    setErr(null);
    start(async () => {
      const r = await setUnitBiz(accountId, unit, v);
      if (r.ok) {
        setSaved(true);
        router.refresh();
        setTimeout(() => setSaved(false), 2000);
      } else setErr(r.error ?? "저장 실패");
    });
  }

  const ready = !!(v.bizNo?.trim() && v.ceo?.trim() && v.email?.trim());

  return (
    <div className="border border-stone-200 rounded-lg p-3 mb-2.5">
      <div className="flex items-center gap-2 mb-2">
        <span className="font-semibold text-stone-800">{unit}</span>
        <span
          className={`text-[11px] font-semibold rounded-full px-2 py-0.5 border ${
            ready
              ? "bg-emerald-50 text-emerald-700 border-emerald-200"
              : "bg-amber-50 text-amber-700 border-amber-200"
          }`}
        >
          {ready ? "발행 준비 완료" : "사업자번호·대표자·이메일 필요"}
        </span>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {FIELDS.map((f) => (
          <div key={f.key}>
            <label className="block text-xs font-medium text-stone-500 mb-1">
              {f.label}
            </label>
            <input
              value={v[f.key] ?? ""}
              onChange={(e) => setV((p) => ({ ...p, [f.key]: e.target.value }))}
              placeholder={f.ph}
              className="w-full h-9 rounded-lg border border-stone-300 px-2.5 text-sm text-stone-800 outline-none focus:border-amber-600"
            />
          </div>
        ))}
      </div>
      <div className="flex items-center gap-2 mt-2.5">
        <button
          onClick={save}
          className="rounded-lg bg-amber-700 text-white text-sm font-semibold px-4 h-9 hover:bg-amber-800"
        >
          저장
        </button>
        {saved && <span className="text-sm text-green-600 font-medium">저장됨 ✅</span>}
        {err && <span className="text-sm text-red-600">{err}</span>}
      </div>
    </div>
  );
}

export default function UnitBizForm({
  accountId,
  units,
  unitBiz,
}: {
  accountId: string;
  units: string[];
  unitBiz: Record<string, UnitBiz>;
}) {
  return (
    <div className="bg-white rounded-xl border border-stone-200 p-4 mb-4">
      <div className="font-semibold text-stone-800 mb-1">🧾 지점별 사업자 (명세서 분리)</div>
      <p className="text-xs text-stone-500 mb-3">
        지점마다 <b>사업자가 다를 때</b> 입력하세요. 거래내역서에 지점 탭이 생기고,
        지점별로 <b>따로 명세서·세금계산서</b>가 만들어져요. 주문은 지금처럼 한 아이디로 받아요.
      </p>
      {units.map((u) => (
        <UnitRow key={u} accountId={accountId} unit={u} initial={unitBiz[u] ?? {}} />
      ))}
    </div>
  );
}
