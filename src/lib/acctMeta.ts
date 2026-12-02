// b2b_accounts.memo 한 칸에 입금계좌 + 로그인비번 + 부가세모드를 JSON으로 저장.
// 별도 컬럼 추가(SQL) 없이 기존 memo 컬럼 재사용.
import { isVatMode, type VatMode, type VatLogEntry } from "@/lib/vat";
import { isCarryList, type CarryItem } from "@/lib/carry";

export type TaxInfo = {
  ceo?: string; // 대표자명
  bizType?: string; // 업태
  bizItem?: string; // 종목
  email?: string; // 세금계산서 수신 이메일 (로그인 아이디와 별개)
};

/** 지점(층/부서)별 별도 사업자 정보 — 거래명세서·세금계산서를 지점 단위로 나눌 때 사용 */
export type UnitBiz = {
  name?: string; // 상호 (비우면 "거래처명 지점명")
  bizNo?: string;
  ceo?: string;
  address?: string;
  bizType?: string;
  bizItem?: string;
  email?: string;
};

export type AcctMeta = {
  bank?: string;
  pw?: string;
  vat?: VatMode;
  carry?: CarryItem[];
  tax?: TaxInfo;
  units?: string[]; // 층/부서 (공용 아이디에서 주문 시 선택). 예: ["23층","24층"]
  billDay?: number; // 정산 시작일(1~28). 예: 26 → 전월26~당월25 주기. 미설정/1=달력월
  hidden?: string[]; // 이 거래처 주문화면에서 숨길 공용 품목 id (전용 블렌드만 쓰는 곳)
  payTrack?: boolean; // 💳 입금 관리 적용 여부 (기본 미적용)
  unitBiz?: Record<string, UnitBiz>; // 지점(units 이름)별 사업자 정보
  vatLog?: VatLogEntry[]; // 부가세 설정 변경 기록 (주문 당시 기준으로 해석)
};

function parseVatLog(v: unknown): VatLogEntry[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: VatLogEntry[] = [];
  for (const e of v) {
    if (!e || typeof e !== "object") continue;
    const o = e as Record<string, unknown>;
    if (typeof o.at === "string" && isVatMode(o.from) && isVatMode(o.to) && !Number.isNaN(new Date(o.at).getTime())) {
      out.push({ at: o.at, from: o.from, to: o.to });
    }
  }
  return out.length ? out : undefined;
}

const UNIT_BIZ_KEYS = ["name", "bizNo", "ceo", "address", "bizType", "bizItem", "email"] as const;

function parseUnitBiz(v: unknown): Record<string, UnitBiz> | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out: Record<string, UnitBiz> = {};
  for (const [unit, raw] of Object.entries(v as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const b: UnitBiz = {};
    for (const k of UNIT_BIZ_KEYS) {
      const val = r[k];
      if (typeof val === "string" && val.trim()) b[k] = val.trim();
    }
    if (Object.keys(b).length) out[unit] = b;
  }
  return Object.keys(out).length ? out : undefined;
}

function parseTax(v: unknown): TaxInfo | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const t: TaxInfo = {};
  if (typeof o.ceo === "string") t.ceo = o.ceo;
  if (typeof o.bizType === "string") t.bizType = o.bizType;
  if (typeof o.bizItem === "string") t.bizItem = o.bizItem;
  if (typeof o.email === "string") t.email = o.email;
  return Object.keys(t).length ? t : undefined;
}

export function parseMeta(memo: string | null | undefined): AcctMeta {
  if (!memo) return {};
  const s = memo.trim();
  if (s.startsWith("{")) {
    try {
      const o = JSON.parse(s);
      return {
        bank: o.bank ?? undefined,
        pw: o.pw ?? undefined,
        vat: isVatMode(o.vat) ? o.vat : undefined,
        carry: isCarryList(o.carry) ? o.carry : undefined,
        tax: parseTax(o.tax),
        units:
          Array.isArray(o.units) && o.units.length
            ? o.units.filter((x: unknown) => typeof x === "string")
            : undefined,
        billDay:
          typeof o.billDay === "number" && o.billDay >= 1 && o.billDay <= 28
            ? o.billDay
            : undefined,
        hidden:
          Array.isArray(o.hidden) && o.hidden.length
            ? o.hidden.filter((x: unknown) => typeof x === "string")
            : undefined,
        payTrack: o.payTrack === true ? true : undefined,
        unitBiz: parseUnitBiz(o.unitBiz),
        vatLog: parseVatLog(o.vatLog),
      };
    } catch {
      return { bank: s };
    }
  }
  return { bank: s }; // 예전 평문 memo = 계좌로 간주
}

export function stringifyMeta(m: AcctMeta): string | null {
  const o: AcctMeta = {};
  if (m.bank && m.bank.trim()) o.bank = m.bank.trim();
  if (m.pw && m.pw.trim()) o.pw = m.pw.trim();
  if (isVatMode(m.vat)) o.vat = m.vat;
  if (isCarryList(m.carry) && m.carry.length) o.carry = m.carry.filter((c) => c.qty !== 0);
  const t = parseTax(m.tax);
  if (t) o.tax = t;
  if (Array.isArray(m.units)) {
    const u = m.units.map((s) => s.trim()).filter(Boolean);
    if (u.length) o.units = u;
  }
  if (typeof m.billDay === "number" && m.billDay >= 2 && m.billDay <= 28) {
    o.billDay = Math.round(m.billDay);
  }
  if (Array.isArray(m.hidden)) {
    const h = m.hidden.map((s) => String(s).trim()).filter(Boolean);
    if (h.length) o.hidden = h;
  }
  if (m.payTrack === true) o.payTrack = true;
  const ub = parseUnitBiz(m.unitBiz);
  if (ub) o.unitBiz = ub;
  const vl = parseVatLog(m.vatLog);
  if (vl) o.vatLog = vl;
  return Object.keys(o).length ? JSON.stringify(o) : null;
}
