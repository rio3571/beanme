import Link from "next/link";
import { redirect } from "next/navigation";
import { getMyAccount } from "@/lib/portal";
import { parseMeta } from "@/lib/acctMeta";
import { loadStatement } from "@/lib/statement";
import { ymLabel } from "@/lib/format";
import StatementView from "@/components/StatementView";

export const dynamic = "force-dynamic";

export default async function StatementPage({
  searchParams,
}: {
  searchParams: Promise<{ ym?: string; unit?: string }>;
}) {
  const account = await getMyAccount();
  if (!account) redirect("/portal/login");
  if (account.role === "admin") redirect("/portal/admin");

  const sp = await searchParams;
  const meta = parseMeta(account.memo);
  // 지점별 사업자가 설정된 지점만 탭으로 노출 (그 외 층/부서는 '전체'에 포함)
  const units = (meta.units ?? []).filter((u) => meta.unitBiz?.[u]);
  const unit = sp.unit && units.includes(sp.unit) ? sp.unit : undefined;
  const uq = unit ? `&unit=${encodeURIComponent(unit)}` : "";
  const { buyer, months, selectedYm, rows, total, vatMode, periodLabel } =
    await loadStatement(account.id, sp.ym, undefined, unit);

  return (
    <div>
      <Link href="/portal/orders" className="text-sm text-stone-400">
        ‹ 주문내역
      </Link>
      <h1 className="text-lg font-bold text-stone-800 mt-1 mb-3">거래내역서</h1>

      {units.length > 0 && (
        <div className="flex gap-2 overflow-x-auto pb-2 mb-2">
          {[undefined, ...units].map((u) => (
            <Link
              key={u ?? "all"}
              href={`/portal/statement?ym=${selectedYm}${
                u ? `&unit=${encodeURIComponent(u)}` : ""
              }`}
              className={`whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-semibold border ${
                u === unit
                  ? "bg-stone-800 text-white border-stone-800"
                  : "bg-white text-stone-600 border-stone-300"
              }`}
            >
              {u ?? "전체"}
            </Link>
          ))}
        </div>
      )}

      {months.length > 1 && (
        <div className="flex gap-2 overflow-x-auto pb-2 mb-3">
          {months.map((m) => (
            <Link
              key={m}
              href={`/portal/statement?ym=${m}${uq}`}
              className={`whitespace-nowrap rounded-full px-3 py-1.5 text-sm font-medium border ${
                m === selectedYm
                  ? "bg-amber-700 text-white border-amber-700"
                  : "bg-white text-stone-600 border-stone-300"
              }`}
            >
              {ymLabel(m)}
            </Link>
          ))}
        </div>
      )}

      <StatementView
        buyer={buyer}
        monthYm={selectedYm}
        rows={rows}
        total={total}
        vatMode={vatMode}
        periodLabel={periodLabel}
      />
    </div>
  );
}
