import { redirect } from "next/navigation";
import { getMyAccount } from "@/lib/portal";
import { createAdminClient } from "@/lib/supabaseAdmin";
import {
  roastDateKey,
  roastDateLabel,
  todayKstKey,
  nextRoastDayKey,
} from "@/lib/roasting";
import RoastingRow from "./RoastingRow";
import TodayRoast from "./TodayRoast";
import DoneHistory from "./DoneHistory";
import AutoRefresh from "@/components/AutoRefresh";

export const dynamic = "force-dynamic";

type OrderRow = {
  id: string;
  account_id: string;
  status: string;
  created_at: string;
  unit: string | null;
  shipped: Record<string, number> | null;
};
type ItemRow = {
  order_id: string;
  product_name: string;
  qty: number;
};

const STATUS_PRIORITY = ["requested", "confirmed", "shipped", "done"];

export default async function RoastingPage() {
  const me = await getMyAccount();
  if (!me) redirect("/portal/login");
  if (me.role !== "admin") redirect("/portal/order");

  const admin = createAdminClient();

  // 월합산용 기준: 최근 약 4개월 주문(취소만 제외, 완료 포함)
  const monthAggFromIso = new Date(
    Date.now() - 130 * 24 * 60 * 60 * 1000
  ).toISOString();

  // orders(배치용, 취소·완료 제외) + accounts + products + 수기 + 월합산주문 동시 실행
  const [
    { data: orderData },
    { data: acctData },
    { data: prodData },
    { data: manualData },
    { data: priceData },
    { data: allProdData },
    { data: monthOrderData },
    { data: doneData },
  ] = await Promise.all([
    admin
      .from("b2b_orders")
      .select("id, account_id, status, created_at, unit, shipped")
      .not("status", "in", "(canceled,done)")
      .order("created_at", { ascending: false })
      .limit(300),
    admin.from("b2b_accounts").select("id, company_name"),
    admin
      .from("products")
      .select("name")
      .eq("active", true)
      .is("owner_account_id", null)
      .order("sort_order"),
    admin.from("roast_manual").select("*"),
    admin.from("account_prices").select("account_id, product_id, unit_price"),
    admin
      .from("products")
      .select("id, name, base_price")
      .eq("active", true),
    admin
      .from("b2b_orders")
      .select("id, created_at")
      .neq("status", "canceled")
      .gte("created_at", monthAggFromIso)
      .limit(1000),
    admin
      .from("b2b_orders")
      .select("id, account_id, created_at, unit, total_amount")
      .eq("status", "done")
      .order("created_at", { ascending: false })
      .limit(80),
  ]);
  const orders = (orderData ?? []) as OrderRow[];

  // 수기(서버 저장) → TodayRoast Entry 형태로 변환
  const manualEntries = (manualData ?? [])
    .filter((m) => ((m.brand as string) ?? "희연재") !== "푸르파파")
    .map((m) => ({
      id: m.id as string,
      account: (m.account as string) ?? "",
      qtys: (m.qtys as Record<string, number>) ?? {},
      roastDate: (m.roast_date as string) ?? "",
      done: m.done === true,
      ts: (m.created_at as string) ?? "",
      amount: (m.amount as number) ?? 0,
      accountId: (m.account_id as string) ?? "",
      cash: m.cash === true,
    }));

  const nameMap = new Map(
    (acctData ?? []).map((a) => [a.id as string, a.company_name as string])
  );
  // 품목id → 품목명 (전용품목 포함)
  const prodNameById = new Map(
    (allProdData ?? []).map((p) => [p.id as string, p.name as string])
  );
  // 거래처별 { 품목명: 단가 } — 수기 금액 자동계산용
  const priceByAccount: Record<string, Record<string, number>> = {};
  for (const r of priceData ?? []) {
    const name = prodNameById.get(r.product_id as string);
    if (!name) continue;
    (priceByAccount[r.account_id as string] ??= {})[name] = r.unit_price as number;
  }
  // 거래처 단가가 없을 때 쓸 기본가 (0이면 미설정)
  const basePriceByName: Record<string, number> = {};
  for (const p of allProdData ?? []) {
    const bp = (p.base_price as number) ?? 0;
    if (bp > 0) basePriceByName[p.name as string] = bp;
  }

  // 수기 입력창에서 고를 기존 거래처 목록 (가나다순)
  const accounts = (acctData ?? [])
    .map((a) => ({
      id: a.id as string,
      name: a.company_name as string,
      prices: { ...basePriceByName, ...(priceByAccount[a.id as string] ?? {}) },
    }))
    .filter((a) => a.name)
    .sort((x, y) => x.name.localeCompare(y.name, "ko"));
  const columns: string[] = (prodData ?? []).map((p) => p.name as string);

  const ids = orders.map((o) => o.id);
  let items: ItemRow[] = [];
  if (ids.length > 0) {
    const { data: itemData } = await admin
      .from("b2b_order_items")
      .select("order_id, product_name, qty")
      .in("order_id", ids);
    items = (itemData ?? []) as ItemRow[];
  }
  const itemsByOrder = new Map<string, ItemRow[]>();
  for (const it of items) {
    const arr = itemsByOrder.get(it.order_id) ?? [];
    arr.push(it);
    itemsByOrder.set(it.order_id, arr);
    if (!columns.includes(it.product_name)) columns.push(it.product_name); // 비활성 상품 보강
  }

  // 월합산: 로스팅 월별·품목별 주문 합계 (완료 포함)
  const monthOrderDate = new Map(
    (monthOrderData ?? []).map((o) => [o.id as string, o.created_at as string])
  );
  const monthOrderIds = [...monthOrderDate.keys()];
  const orderMonthTotals: Record<string, Record<string, number>> = {};
  if (monthOrderIds.length > 0) {
    const { data: mItems } = await admin
      .from("b2b_order_items")
      .select("order_id, product_name, qty")
      .in("order_id", monthOrderIds);
    for (const it of mItems ?? []) {
      const created = monthOrderDate.get(it.order_id as string);
      if (!created) continue;
      const mon = roastDateKey(created).slice(0, 7); // 로스팅일의 'YYYY-MM'
      const mm = (orderMonthTotals[mon] ??= {});
      const pn = it.product_name as string;
      mm[pn] = (mm[pn] ?? 0) + ((it.qty as number) ?? 0);
    }
  }

  // 로스팅 날짜 → 거래처 → {품목별 수량, 주문ids, 상태}
  type AcctAgg = {
    name: string;
    orderIds: string[];
    createdAts: string[]; // 고객이 주문한 시각들
    qty: Map<string, number>; // 주문 수량
    shipped: Map<string, number>; // 보낸 수량
    status: string; // 가장 진행 안 된 상태
  };
  type Batch = { key: string; accounts: Map<string, AcctAgg>; order: string[] };
  const batchMap = new Map<string, Batch>();

  for (const o of orders) {
    const key = roastDateKey(o.created_at);
    let b = batchMap.get(key);
    if (!b) {
      b = { key, accounts: new Map(), order: [] };
      batchMap.set(key, b);
    }
    // 층/부서가 있으면 거래처+층으로 분리 (신한자산운용 23층 등)
    const gid = o.unit ? `${o.account_id}${o.unit}` : o.account_id;
    let a = b.accounts.get(gid);
    if (!a) {
      const base = nameMap.get(o.account_id) ?? "—";
      a = {
        name: o.unit ? `${base} ${o.unit}` : base,
        orderIds: [],
        createdAts: [],
        qty: new Map(),
        shipped: new Map(),
        status: "done",
      };
      b.accounts.set(gid, a);
      b.order.push(gid);
    }
    a.orderIds.push(o.id);
    a.createdAts.push(o.created_at);
    // 가장 진행 안 된 상태로 유지
    if (
      STATUS_PRIORITY.indexOf(o.status) < STATUS_PRIORITY.indexOf(a.status)
    ) {
      a.status = o.status;
    }
    for (const it of itemsByOrder.get(o.id) ?? []) {
      a.qty.set(it.product_name, (a.qty.get(it.product_name) ?? 0) + (it.qty ?? 0));
    }
    // 보낸 수량 누적
    for (const [pn, sq] of Object.entries(o.shipped ?? {})) {
      a.shipped.set(pn, (a.shipped.get(pn) ?? 0) + (Number(sq) || 0));
    }
  }

  // 날짜 정렬: 오늘 이후(가까운 순) → 지난(최근 순)
  const keys = [...batchMap.keys()].sort();
  const today = todayKstKey(new Date().toISOString());
  // 수기·현재 배치 기준일: 가장 가까운 화/목 로스팅일 (오늘이 화·목이면 오늘)
  const roastAnchor = nextRoastDayKey(new Date().toISOString());
  const ordered = [
    ...keys.filter((k) => k >= today),
    ...keys.filter((k) => k < today).reverse(),
  ];

  // 현재 로스팅 배치(다음 화/목) → 클라이언트 표(수기 추가 포함)로 렌더
  const todayBatch = batchMap.get(roastAnchor);
  const todayOrderRows = (todayBatch
    ? todayBatch.order.map((aid) => {
        const a = todayBatch.accounts.get(aid)!;
        const orderedQ: Record<string, number> = {};
        const shippedQ: Record<string, number> = {};
        const qtys: Record<string, number> = {}; // 남은 수량(주문−보냄)
        for (const c of columns) {
          const ord = a.qty.get(c) ?? 0;
          const shp = Math.min(ord, a.shipped.get(c) ?? 0);
          orderedQ[c] = ord;
          shippedQ[c] = shp;
          qtys[c] = Math.max(0, ord - shp);
        }
        return {
          accountId: aid,
          name: a.name,
          qtys,
          orderedQ,
          shippedQ,
          orderIds: a.orderIds,
          orderedAt: a.createdAts,
          status: a.status,
        };
      })
    : []
  ).filter((r) => columns.some((c) => r.qtys[c] > 0)); // 다 보낸 거래처는 숨김
  const otherKeys = ordered.filter((k) => k !== roastAnchor);

  // 완료된 주문 이력 (실수로 완료 눌렀을 때 확인·되돌리기)
  const doneOrders = (doneData ?? []) as (Omit<OrderRow, "status" | "shipped"> & { total_amount: number | null })[];
  const doneItemsByOrder = new Map<string, Record<string, number>>();
  if (doneOrders.length > 0) {
    const { data: dItems } = await admin
      .from("b2b_order_items")
      .select("order_id, product_name, qty")
      .in(
        "order_id",
        doneOrders.map((o) => o.id)
      );
    for (const it of dItems ?? []) {
      const m = doneItemsByOrder.get(it.order_id as string) ?? {};
      const pn = it.product_name as string;
      m[pn] = (m[pn] ?? 0) + ((it.qty as number) ?? 0);
      doneItemsByOrder.set(it.order_id as string, m);
    }
  }
  const doneHistory = doneOrders.map((o) => {
    const base = nameMap.get(o.account_id) ?? "—";
    return {
      id: o.id,
      name: o.unit ? `${base} ${o.unit}` : base,
      createdAt: o.created_at,
      roastDate: roastDateKey(o.created_at),
      items: doneItemsByOrder.get(o.id) ?? {},
      amount: o.total_amount ?? 0,
    };
  });

  return (
    <div>
      <div className="flex items-center justify-between mb-1 gap-2">
        <h1 className="text-lg font-bold text-stone-800">로스팅 목록</h1>
        <AutoRefresh seconds={30} />
      </div>
      <p className="text-xs text-stone-400 mb-4">
        월·수 주문 마감 → 화·목 로스팅. 화요일 = 목~월 주문 / 목요일 = 화·수 주문.
        완료 누르면 목록에서 사라져요.
      </p>

      <TodayRoast
        columns={columns}
        dateLabel={roastDateLabel(roastAnchor)}
        batchKey={roastAnchor}
        monthKey={today.slice(0, 7)}
        isToday={roastAnchor === today}
        rows={todayOrderRows}
        manualEntries={manualEntries}
        orderMonthTotals={orderMonthTotals}
        accounts={accounts}
      />

      {otherKeys.length > 0 && (
        <div className="space-y-4">
          {otherKeys.map((key) => {
            const b = batchMap.get(key)!;
            const isToday = key === today;
            const isUpcoming = key >= today;
            // 거래처별 남은 수량(주문−보냄) 계산, 다 보낸 거래처는 숨김
            const rowsB = b.order
              .map((aid) => {
                const a = b.accounts.get(aid)!;
                const orderedQ = columns.map((c) => a.qty.get(c) ?? 0);
                const shippedQ = columns.map((c, i) =>
                  Math.min(orderedQ[i], a.shipped.get(c) ?? 0)
                );
                const remaining = orderedQ.map((o, i) =>
                  Math.max(0, o - shippedQ[i])
                );
                return {
                  aid,
                  name: a.name,
                  orderIds: a.orderIds,
                  orderedAt: a.createdAts,
                  status: a.status,
                  orderedQ,
                  shippedQ,
                  remaining,
                };
              })
              .filter((r) => r.remaining.some((v) => v > 0));
            const totals = columns.map((_, i) =>
              rowsB.reduce((s, r) => s + r.remaining[i], 0)
            );
            const totalKg = totals.reduce((s, v) => s + v, 0);
            if (rowsB.length === 0) return null; // 다 보낸 배치는 표시 안 함
            return (
              <div
                key={key}
                className={`rounded-xl border overflow-hidden ${
                  isToday
                    ? "border-amber-300 ring-1 ring-amber-200"
                    : "border-stone-200"
                }`}
              >
                <div
                  className={`flex items-baseline justify-between px-4 py-3 ${
                    isToday
                      ? "bg-amber-50"
                      : isUpcoming
                      ? "bg-white"
                      : "bg-stone-50"
                  }`}
                >
                  <div className="flex items-baseline gap-2">
                    <h2 className="font-bold text-stone-800">
                      {roastDateLabel(key)} 로스팅
                    </h2>
                    {isToday && (
                      <span className="text-xs font-bold text-amber-700 bg-amber-200 rounded-full px-2 py-0.5">
                        오늘
                      </span>
                    )}
                  </div>
                  <span className="text-sm font-bold text-stone-700">
                    총 {totalKg}kg
                  </span>
                </div>

                <div className="overflow-x-auto bg-white">
                  <table className="w-full border-collapse">
                    <thead>
                      <tr className="border-t border-b border-stone-200 bg-stone-50/70">
                        <th className="px-3 py-2 text-left text-xs font-semibold text-stone-500 whitespace-nowrap">
                          거래처
                        </th>
                        {columns.map((c) => (
                          <th
                            key={c}
                            className="px-2 py-2 text-center text-xs font-semibold text-stone-500 whitespace-nowrap"
                          >
                            {c}
                          </th>
                        ))}
                        <th className="px-2 py-2 text-right text-xs font-semibold text-stone-500 whitespace-nowrap">
                          상태
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {rowsB.map((r) => (
                        <RoastingRow
                          key={r.aid}
                          name={r.name}
                          orderIds={r.orderIds}
                          orderedAt={r.orderedAt}
                          columns={columns}
                          ordered={r.orderedQ}
                          shipped={r.shippedQ}
                          status={r.status}
                        />
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="border-t-2 border-stone-200 bg-stone-50">
                        <td className="px-3 py-2 text-sm font-bold text-stone-700 whitespace-nowrap">
                          합계
                        </td>
                        {totals.map((t, i) => (
                          <td
                            key={i}
                            className="px-2 py-2 text-center text-sm font-bold text-stone-800 tabular-nums whitespace-nowrap"
                          >
                            {t > 0 ? `${t}kg` : "·"}
                          </td>
                        ))}
                        <td />
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <DoneHistory rows={doneHistory} />
    </div>
  );
}
