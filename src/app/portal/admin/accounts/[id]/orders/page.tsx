import Link from "next/link";
import { redirect } from "next/navigation";
import { getMyAccount } from "@/lib/portal";
import { createAdminClient } from "@/lib/supabaseAdmin";
import { parseMeta } from "@/lib/acctMeta";
import { periodKey, periodRange } from "@/lib/statement";
import { won, kst, ymLabel, STATUS_LABEL } from "@/lib/format";

export const dynamic = "force-dynamic";

type OrderRow = {
  id: string;
  created_at: string;
  order_no: string | null;
  status: string;
  total_amount: number;
  note: string | null;
  unit: string | null;
};
type ItemRow = {
  order_id: string;
  product_name: string;
  unit: string | null;
  qty: number;
  line_amount: number;
};

const STATUS_STYLE: Record<string, string> = {
  requested: "bg-amber-50 text-amber-700 border-amber-200",
  confirmed: "bg-sky-50 text-sky-700 border-sky-200",
  shipped: "bg-indigo-50 text-indigo-700 border-indigo-200",
  done: "bg-emerald-50 text-emerald-700 border-emerald-200",
  canceled: "bg-stone-100 text-stone-400 border-stone-200",
};

export default async function AccountOrdersPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ym?: string; unit?: string }>;
}) {
  const me = await getMyAccount();
  if (!me) redirect("/portal/login");
  if (me.role !== "admin") redirect("/portal/order");

  const { id } = await params;
  const sp = await searchParams;
  const admin = createAdminClient();

  const { data: acct } = await admin
    .from("b2b_accounts")
    .select("company_name, memo")
    .eq("id", id)
    .maybeSingle();
  if (!acct) redirect("/portal/admin/accounts");
  const meta = parseMeta(acct.memo as string | null);
  const billDay = meta.billDay ?? 1;
  const units = meta.units ?? [];
  const unit = sp.unit && units.includes(sp.unit) ? sp.unit : undefined;

  const { data: orderData } = await admin
    .from("b2b_orders")
    .select("id, created_at, order_no, status, total_amount, note, unit")
    .eq("account_id", id)
    .order("created_at", { ascending: false });
  const all = ((orderData ?? []) as OrderRow[]).filter(
    (o) => !unit || (o.unit ?? "") === unit
  );

  // 월별 = 정산주기 기준 (거래내역서와 같은 기준)
  const months = Array.from(new Set(all.map((o) => periodKey(o.created_at, billDay))))
    .sort()
    .reverse();
  const selected =
    sp.ym && months.includes(sp.ym)
      ? sp.ym
      : months[0] ?? periodKey(new Date().toISOString(), billDay);
  const [pFrom, pTo] = periodRange(selected, billDay);
  const list = all.filter((o) => periodKey(o.created_at, billDay) === selected);

  const itemsByOrder = new Map<string, ItemRow[]>();
  if (list.length > 0) {
    const { data: itemData } = await admin
      .from("b2b_order_items")
      .select("order_id, product_name, unit, qty, line_amount")
      .in(
        "order_id",
        list.map((o) => o.id)
      );
    for (const it of (itemData ?? []) as ItemRow[]) {
      const arr = itemsByOrder.get(it.order_id) ?? [];
      arr.push(it);
      itemsByOrder.set(it.order_id, arr);
    }
  }

  const live = list.filter((o) => o.status !== "canceled");
  const monthTotal = live.reduce((s, o) => s + (o.total_amount ?? 0), 0);
  const monthKg = live.reduce(
    (s, o) => s + (itemsByOrder.get(o.id) ?? []).reduce((a, i) => a + (i.qty ?? 0), 0),
    0
  );

  // 월 탭 요약: 월별 건수·금액 (취소 제외)
  const monthSummary = new Map<string, { n: number; amt: number }>();
  for (const o of all) {
    if (o.status === "canceled") continue;
    const k = periodKey(o.created_at, billDay);
    const cur = monthSummary.get(k) ?? { n: 0, amt: 0 };
    cur.n += 1;
    cur.amt += o.total_amount ?? 0;
    monthSummary.set(k, cur);
  }

  const q = (m: string, u?: string) =>
    `/portal/admin/accounts/${id}/orders?ym=${m}${u ? `&unit=${encodeURIComponent(u)}` : ""}`;

  return (
    <div>
      <Link href={`/portal/admin/accounts/${id}`} className="text-sm text-stone-400">
        ‹ {acct.company_name}
      </Link>
      <h1 className="text-lg font-bold text-stone-800 mt-1 mb-1">월별 주문 이력</h1>
      <p className="text-sm text-stone-500 mb-3">
        기간{" "}
        <b className="text-stone-700">
          {pFrom} ~ {pTo}
        </b>
        {billDay >= 2 && (
          <span className="ml-1 text-xs text-stone-400">
            (매월 {billDay}일 시작 정산주기)
          </span>
        )}
      </p>

      {units.length > 0 && (
        <div className="flex gap-2 overflow-x-auto pb-2 mb-2">
          {[undefined, ...units].map((u) => (
            <Link
              key={u ?? "all"}
              href={q(selected, u)}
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

      {months.length > 0 && (
        <div className="flex gap-2 overflow-x-auto pb-2 mb-3">
          {months.map((m) => {
            const s = monthSummary.get(m);
            return (
              <Link
                key={m}
                href={q(m, unit)}
                className={`whitespace-nowrap rounded-xl px-3 py-1.5 text-sm border text-center ${
                  m === selected
                    ? "bg-amber-700 text-white border-amber-700"
                    : "bg-white text-stone-600 border-stone-300"
                }`}
              >
                <div className="font-medium">{ymLabel(m)}</div>
                <div className="text-[11px] opacity-80">
                  {s ? `${s.n}건 · ${won(s.amt)}` : "—"}
                </div>
              </Link>
            );
          })}
        </div>
      )}

      <div className="bg-white rounded-xl border border-stone-200 px-4 py-3 mb-3 flex flex-wrap gap-x-6 gap-y-1 text-sm">
        <span className="text-stone-500">
          주문 <b className="text-stone-800">{live.length}건</b>
        </span>
        <span className="text-stone-500">
          수량 <b className="text-stone-800">{monthKg}kg</b>
        </span>
        <span className="text-stone-500">
          합계(공급가) <b className="text-stone-800">{won(monthTotal)}</b>
        </span>
        {list.length !== live.length && (
          <span className="text-stone-400">취소 {list.length - live.length}건 제외</span>
        )}
      </div>

      {list.length === 0 ? (
        <p className="text-center text-stone-400 text-sm py-10">이 기간 주문이 없어요.</p>
      ) : (
        <div className="grid gap-2">
          {list.map((o) => (
            <div
              key={o.id}
              className={`bg-white rounded-xl border border-stone-200 p-3 ${
                o.status === "canceled" ? "opacity-60" : ""
              }`}
            >
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-semibold text-stone-800">
                  {kst(o.created_at)}
                </span>
                {o.unit && (
                  <span className="text-[11px] font-semibold rounded bg-stone-100 text-stone-600 px-1.5 py-0.5">
                    {o.unit}
                  </span>
                )}
                <span
                  className={`text-[11px] font-semibold rounded-full border px-2 py-0.5 ${
                    STATUS_STYLE[o.status] ?? STATUS_STYLE.requested
                  }`}
                >
                  {STATUS_LABEL[o.status] ?? o.status}
                </span>
                <span className="ml-auto text-sm font-bold text-stone-800">
                  {won(o.total_amount)}
                </span>
              </div>
              <div className="text-sm text-stone-600 mt-1.5">
                {(itemsByOrder.get(o.id) ?? [])
                  .map((i) => `${i.product_name} ${i.qty}${i.unit ?? ""}`)
                  .join(" · ") || "품목 없음"}
              </div>
              {o.note && <div className="text-xs text-stone-400 mt-1">요청: {o.note}</div>}
              {o.order_no && <div className="text-[11px] text-stone-300 mt-1">{o.order_no}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
