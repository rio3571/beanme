"use client";

import { useRef, useState } from "react";
import { won, kstDate, ymLabel } from "@/lib/format";
import { SUPPLIER } from "@/lib/supplier";
import { vatAmounts, VAT_LABEL, DEFAULT_VAT, type VatMode } from "@/lib/vat";

export type StmtRow = {
  date: string;
  floor?: string; // 층/부서 (공용 주문 거래처)
  name: string;
  unit: string;
  qty: number;
  unitPrice: number;
  amount: number;
  vat?: VatMode; // 이 줄을 주문할 당시의 부가세 기준 (없으면 거래처 현재 설정)
};

export type StmtBuyer = {
  company_name: string;
  contact_name: string | null;
  phone: string | null;
  business_no: string | null;
  address: string | null;
  bank?: string | null;
  email?: string | null;
} | null;

export default function StatementView({
  buyer,
  monthYm,
  rows,
  total,
  vatMode = DEFAULT_VAT,
  periodLabel,
  onSaveEmail,
}: {
  buyer: StmtBuyer;
  monthYm: string;
  rows: StmtRow[];
  total: number;
  vatMode?: VatMode;
  periodLabel?: string;
  /** 발송 성공 시 이메일을 어딘가에 저장해두고 싶을 때 (거래처 DB, localStorage 등) */
  onSaveEmail?: (email: string) => void | Promise<unknown>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [inAppWarning, setInAppWarning] = useState(false);
  const [showEmailForm, setShowEmailForm] = useState(false);
  const [emailTo, setEmailTo] = useState(buyer?.email ?? "");
  const [emailSending, setEmailSending] = useState(false);
  const [emailResult, setEmailResult] = useState<{ ok: boolean; msg: string } | null>(null);

  // 줄마다 '주문 당시' 부가세 기준이 다를 수 있다 (거래처가 별도↔포함을 바꾼 경우).
  const baseOf = (r: StmtRow): VatMode => r.vat ?? vatMode;
  const modeSet = new Set(rows.map(baseOf));
  const homo: VatMode | null = rows.length === 0 ? vatMode : modeSet.size === 1 ? [...modeSet][0] : null;
  const allCash = homo === "cash";
  // 공급가 / 부가세 포함가로 환산 (현금은 그대로)
  const toSupply = (r: StmtRow, n: number) => (baseOf(r) === "included" ? n / 1.1 : n);
  const toIncl = (r: StmtRow, n: number) => (baseOf(r) === "excluded" ? n * 1.1 : n);

  let supply: number;
  let vat: number;
  let grand: number;
  if (homo) {
    ({ supply, vat, total: grand } = vatAmounts(total, homo));
  } else {
    supply = Math.round(rows.reduce((sum, r) => sum + toSupply(r, r.amount), 0));
    grand = Math.round(rows.reduce((sum, r) => sum + toIncl(r, r.amount), 0));
    vat = grand - supply;
  }

  // 표시 방식: 한 가지 기준이면 그 기준, 섞여 있으면 거래처 현재 설정으로 시작.
  // 화면에서 '별도 / 포함'을 바꿔 볼 수 있고, 합계(청구액)는 어느 쪽이든 같다.
  const [pick, setPick] = useState<"excluded" | "included" | null>(null);
  const [showKg, setShowKg] = useState(false); // 단가 칸에 별도·포함 가격 병기 (기본 꺼짐)
  const startMode: VatMode = (homo ?? vatMode) === "cash" ? "excluded" : (homo ?? vatMode);
  const dispMode: VatMode = allCash ? "cash" : pick ?? startMode;
  const shownRows: StmtRow[] = (() => {
    if (rows.length === 0 || dispMode === "cash" || homo === dispMode) return rows;
    const conv = dispMode === "excluded" ? toSupply : toIncl;
    const out = rows.map((r) => ({
      ...r,
      unitPrice: Math.round(conv(r, r.unitPrice)),
      amount: Math.round(conv(r, r.amount)),
    }));
    // 줄별 반올림 오차(몇 원)는 마지막 줄에 맞춰 합계와 일치시킨다
    const target = dispMode === "excluded" ? supply : grand;
    const diff = target - out.reduce((sum, r) => sum + r.amount, 0);
    const last = out[out.length - 1];
    out[out.length - 1] = { ...last, amount: last.amount + diff };
    return out;
  })();

  // 부가세 모드에 따라 표의 열 이름이 달라져야 한다.
  // 포함/현금 모드에서 입력 단가는 이미 최종가라, 그 열을 '공급가액'이라 부르면
  // 아래 요약의 공급가액(÷1.1)과 뜻이 어긋나 부가세가 또 붙는 것처럼 읽힌다.
  const unitLabel = dispMode === "included" ? "단가 (VAT 포함)" : "단가";
  const amountLabel = dispMode === "excluded" ? "공급가액" : "금액";
  const vatRowLabel =
    dispMode === "cash" ? "부가세 (현금·면세)"
    : dispMode === "included" ? "부가세 (10%, 위 금액에 포함)"
    : "부가세 (10%)";

  const filename = `거래내역서_${buyer?.company_name ?? ""}_${monthYm}.pdf`;

  async function blobToBase64(blob: Blob): Promise<string> {
    const buf = await blob.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  async function sendEmail() {
    const to = emailTo.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      setEmailResult({ ok: false, msg: "올바른 이메일 주소를 입력해주세요." });
      return;
    }
    setEmailSending(true);
    setEmailResult(null);
    try {
      const blob = await makePdfBlob();
      if (!blob) {
        setEmailResult({ ok: false, msg: "PDF 생성에 실패했습니다." });
        return;
      }
      const pdfBase64 = await blobToBase64(blob);
      const res = await fetch("/api/send-statement", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to,
          subject: `${buyer?.company_name ?? ""} ${periodLabel ?? ymLabel(monthYm)} 거래명세서`,
          text: `${buyer?.company_name ?? ""}님, ${periodLabel ?? ymLabel(monthYm)} 거래명세서를 첨부해 드립니다.`,
          filename,
          pdfBase64,
        }),
      });
      const data = await res.json();
      if (data.ok) {
        setEmailResult({ ok: true, msg: `${to} 로 발송했습니다.` });
        if (onSaveEmail) {
          try {
            await onSaveEmail(to);
          } catch {
            // 저장 실패는 발송 자체를 막을 이유가 없어 조용히 무시
          }
        }
      } else {
        setEmailResult({ ok: false, msg: data.error || "발송에 실패했습니다." });
      }
    } catch {
      setEmailResult({ ok: false, msg: "발송 중 오류가 발생했습니다." });
    } finally {
      setEmailSending(false);
    }
  }

  async function makePdfBlob(): Promise<Blob | null> {
    if (!ref.current) return null;
    const [{ default: html2canvas }, jspdf] = await Promise.all([
      import("html2canvas-pro"),
      import("jspdf"),
    ]);
    const JsPDF = jspdf.jsPDF;
    const canvas = await html2canvas(ref.current, {
      scale: 2,
      backgroundColor: "#ffffff",
    });
    const img = canvas.toDataURL("image/jpeg", 0.95);
    const pdf = new JsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    const pageW = 210;
    const pageH = 297;
    const imgW = pageW;
    const imgH = (canvas.height * pageW) / canvas.width;
    let heightLeft = imgH;
    let position = 0;
    pdf.addImage(img, "JPEG", 0, position, imgW, imgH);
    heightLeft -= pageH;
    while (heightLeft > 0) {
      position -= pageH;
      pdf.addPage();
      pdf.addImage(img, "JPEG", 0, position, imgW, imgH);
      heightLeft -= pageH;
    }
    return pdf.output("blob") as Blob;
  }

  function isKakaoInApp() {
    return typeof navigator !== "undefined" && /KAKAOTALK/i.test(navigator.userAgent);
  }

  async function savePdf() {
    setBusy(true);
    try {
      const blob = await makePdfBlob();
      if (!blob) return;
      // jsPDF의 내장 save()는 카카오톡 인앱 브라우저 등에서 조용히 실패하는 경우가 있어
      // Blob + 앵커 클릭 방식으로 직접 다운로드를 트리거한다.
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      if (isKakaoInApp()) setInAppWarning(true);
    } catch (err) {
      console.error("PDF 생성 실패:", err);
      alert(`PDF 생성 중 오류가 발생했습니다: ${(err as Error)?.message ?? err}`);
    } finally {
      setBusy(false);
    }
  }

  async function sharePdf() {
    setSharing(true);
    try {
      const blob = await makePdfBlob();
      if (!blob) return;

      let shared = false;
      try {
        const file = new File([blob], filename, { type: "application/pdf" });
        const nav = navigator as Navigator & {
          canShare?: (data?: ShareData) => boolean;
          share?: (data: ShareData) => Promise<void>;
        };
        if (nav.canShare && nav.canShare({ files: [file] }) && nav.share) {
          await nav.share({
            files: [file],
            title: "거래명세서",
            text: `${buyer?.company_name ?? ""} ${ymLabel(monthYm)} 거래명세서`,
          });
          shared = true;
        }
      } catch (err) {
        // 사용자가 공유 시트를 취소한 경우는 정상 흐름 — 폴백 없이 조용히 종료
        if ((err as Error)?.name === "AbortError") {
          shared = true;
        }
        // 그 외 실패(데스크톱 브라우저에 공유 대상 앱이 없는 경우 등)는 아래 새 탭 폴백으로 이어간다
      }

      if (!shared) {
        // 공유 API 미지원·실패 — 새 탭에서 열어 거기서 저장/공유하도록 안내
        const url = URL.createObjectURL(blob);
        window.open(url, "_blank");
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
        if (isKakaoInApp()) {
          setInAppWarning(true);
        } else {
          alert("공유 대신 새 탭에서 PDF를 열었어요. 거기서 저장하거나 다른 방법으로 공유해주세요.");
        }
      }
    } catch (err) {
      console.error("PDF 생성 실패:", err);
      alert(`PDF 생성 중 오류가 발생했습니다: ${(err as Error)?.message ?? err}`);
    } finally {
      setSharing(false);
    }
  }

  const supplierLines = [
    SUPPLIER.bizNo && `사업자번호 ${SUPPLIER.bizNo}`,
    SUPPLIER.ceo && `대표 ${SUPPLIER.ceo}`,
    SUPPLIER.tel && `Tel ${SUPPLIER.tel}`,
    SUPPLIER.address && `주소 : ${SUPPLIER.address}`,
    SUPPLIER.email && `email : ${SUPPLIER.email}`,
  ].filter(Boolean) as string[];

  const buyerLines = [
    buyer?.business_no && `사업자번호 ${buyer.business_no}`,
    buyer?.contact_name && `담당 ${buyer.contact_name}`,
    buyer?.phone && `Tel ${buyer.phone}`,
    buyer?.address,
  ].filter(Boolean) as string[];

  return (
    <div>
      {inAppWarning && (
        <div className="mb-3 rounded-xl border border-amber-300 bg-amber-50 text-amber-800 text-xs sm:text-sm px-4 py-3">
          ⚠️ 카카오톡 안에서 열려 있으면 다운로드·공유가 안 될 수 있어요. 우측 상단 <b>≡ 메뉴 → &quot;다른 브라우저로 열기&quot;</b>를 눌러 Chrome/Safari로 열어주세요.
        </div>
      )}
      {!allCash && (
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <span className="text-xs font-medium text-stone-500">부가세 표시</span>
          {(["excluded", "included"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setPick(m)}
              className={`rounded-full px-3.5 py-1.5 text-sm font-semibold border ${
                dispMode === m
                  ? "bg-stone-800 text-white border-stone-800"
                  : "bg-white text-stone-600 border-stone-300"
              }`}
            >
              {m === "excluded" ? "별도 (공급가 + 부가세)" : "포함 (합계에 포함)"}
            </button>
          ))}
          <span className="mx-1 text-stone-300">|</span>
          <button
            type="button"
            onClick={() => setShowKg((v) => !v)}
            className={`rounded-full px-3.5 py-1.5 text-sm font-semibold border ${
              showKg
                ? "bg-stone-800 text-white border-stone-800"
                : "bg-white text-stone-600 border-stone-300"
            }`}
          >
            {showKg ? "✓ " : ""}키로당 별도·포함 가격 병기
          </button>
          {!homo && (
            <span className="w-full text-xs text-amber-700">
              ※ 이 기간 중 부가세 설정이 바뀌었어요. 주문 당시 기준(별도/포함)으로 환산해 표시합니다.
            </span>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2 mb-3">
        <button
          onClick={sharePdf}
          disabled={sharing || rows.length === 0}
          className="rounded-xl bg-[#FEE500] text-[#3C1E1E] font-semibold px-5 py-2.5 text-sm disabled:opacity-40"
        >
          {sharing ? "준비 중…" : "📤 카톡 등으로 공유"}
        </button>
        <button
          onClick={savePdf}
          disabled={busy || rows.length === 0}
          className="rounded-xl bg-amber-700 text-white font-semibold px-5 py-2.5 text-sm disabled:opacity-40"
        >
          {busy ? "PDF 만드는 중…" : "📄 PDF 저장"}
        </button>
        <button
          onClick={() => window.print()}
          disabled={rows.length === 0}
          className="rounded-xl border border-stone-300 text-stone-700 font-semibold px-5 py-2.5 text-sm disabled:opacity-40"
        >
          🖨 인쇄
        </button>
        <button
          onClick={() => {
            setShowEmailForm((v) => !v);
            setEmailResult(null);
          }}
          disabled={rows.length === 0}
          className="rounded-xl border border-stone-300 text-stone-700 font-semibold px-5 py-2.5 text-sm disabled:opacity-40"
        >
          📧 메일로 보내기
        </button>
      </div>

      {showEmailForm && (
        <div className="mb-4 flex flex-wrap items-center gap-2 bg-stone-50 border border-stone-200 rounded-xl p-3">
          <input
            type="email"
            value={emailTo}
            onChange={(e) => setEmailTo(e.target.value)}
            placeholder="받는 사람 이메일"
            className="flex-1 min-w-[200px] rounded-lg border border-stone-300 px-3 py-2 text-sm"
          />
          <button
            onClick={sendEmail}
            disabled={emailSending}
            className="rounded-lg bg-amber-700 text-white font-semibold px-4 py-2 text-sm disabled:opacity-40"
          >
            {emailSending ? "보내는 중…" : "보내기"}
          </button>
          {emailResult && (
            <div
              className={`w-full text-xs ${
                emailResult.ok ? "text-emerald-700" : "text-red-600"
              }`}
            >
              {emailResult.ok ? "✅" : "⚠️"} {emailResult.msg}
            </div>
          )}
        </div>
      )}

      {/* 인쇄/캡처 대상 */}
      <div className="overflow-x-auto">
        <div
          ref={ref}
          className="bg-white text-stone-800 mx-auto"
          style={{ width: 720, padding: 28 }}
        >
          <div className="text-center text-2xl font-bold tracking-wide border-b-2 border-stone-800 pb-3 mb-4">
            거 래 명 세 서
          </div>
          <div className="text-center text-sm text-stone-500 mb-4">
            {periodLabel ?? ymLabel(monthYm)} 거래내역 · {VAT_LABEL[dispMode]}
          </div>

          <div className="grid grid-cols-2 gap-3 mb-5 text-sm">
            <div className="border border-stone-300 rounded-lg p-3">
              <div className="text-xs text-amber-700 font-bold mb-1">공급자</div>
              <div className="font-bold">{SUPPLIER.name}</div>
              {supplierLines.map((l, i) => (
                <div key={i} className="text-stone-600 text-xs mt-0.5">
                  {l}
                </div>
              ))}
            </div>
            <div className="border border-stone-300 rounded-lg p-3">
              <div className="text-xs text-amber-700 font-bold mb-1">
                공급받는자
              </div>
              <div className="font-bold">{buyer?.company_name ?? "-"}</div>
              {buyerLines.map((l, i) => (
                <div key={i} className="text-stone-600 text-xs mt-0.5">
                  {l}
                </div>
              ))}
            </div>
          </div>

          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="bg-stone-100">
                <th className="border border-stone-300 px-2 py-1.5 text-left">
                  일자
                </th>
                <th className="border border-stone-300 px-2 py-1.5 text-left">
                  품목
                </th>
                <th className="border border-stone-300 px-2 py-1.5 text-right">
                  수량
                </th>
                <th className="border border-stone-300 px-2 py-1.5 text-right">
                  {unitLabel}
                </th>
                <th className="border border-stone-300 px-2 py-1.5 text-right">
                  {amountLabel}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr>
                  <td
                    colSpan={5}
                    className="border border-stone-300 px-2 py-6 text-center text-stone-400"
                  >
                    해당 월 거래내역이 없습니다.
                  </td>
                </tr>
              )}
              {shownRows.map((r, i) => (
                <tr key={i}>
                  <td className="border border-stone-300 px-2 py-1.5">
                    {kstDate(r.date)}
                  </td>
                  <td className="border border-stone-300 px-2 py-1.5">
                    {r.floor && (
                      <span className="text-stone-500">[{r.floor}] </span>
                    )}
                    {r.name}
                  </td>
                  <td className="border border-stone-300 px-2 py-1.5 text-right">
                    {r.qty}
                    {r.unit}
                  </td>
                  <td className="border border-stone-300 px-2 py-1.5 text-right">
                    {r.unitPrice.toLocaleString("ko-KR")}
                    {(() => {
                      // 키로당(단위당) 가격을 별도·포함 두 가지로 함께 보여준다. 현금 거래는 제외.
                      if (!showKg || dispMode === "cash") return null;
                      const o = rows[i];
                      const b = o.vat ?? vatMode;
                      const supplyU = b === "included" ? Math.round(o.unitPrice / 1.1) : o.unitPrice;
                      const inclU = b === "excluded" ? Math.round(o.unitPrice * 1.1) : o.unitPrice;
                      const suffix = o.unit ? `/${o.unit}` : "";
                      return (
                        <div className="text-[11px] leading-tight text-stone-400">
                          {dispMode === "excluded"
                            ? `VAT 포함 ${inclU.toLocaleString("ko-KR")}${suffix}`
                            : `공급가 ${supplyU.toLocaleString("ko-KR")}${suffix}`}
                        </div>
                      );
                    })()}
                  </td>
                  <td className="border border-stone-300 px-2 py-1.5 text-right">
                    {r.amount.toLocaleString("ko-KR")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="flex justify-end mt-4">
            <table className="text-sm">
              <tbody>
                {dispMode === "excluded" ? (
                  <>
                    <tr>
                      <td className="px-3 py-1 text-stone-500">공급가액</td>
                      <td className="px-3 py-1 text-right font-medium w-36">
                        {won(supply)}
                      </td>
                    </tr>
                    <tr>
                      <td className="px-3 py-1 text-stone-500">부가세 (10%)</td>
                      <td className="px-3 py-1 text-right font-medium">{won(vat)}</td>
                    </tr>
                    <tr className="border-t-2 border-stone-800">
                      <td className="px-3 py-1.5 font-bold">합계금액</td>
                      <td className="px-3 py-1.5 text-right font-bold text-base">
                        {won(grand)}
                      </td>
                    </tr>
                  </>
                ) : (
                  <>
                    <tr className="border-b border-stone-300">
                      <td className="px-3 py-1.5 font-bold">
                        합계금액
                        <span className="ml-1 font-normal text-stone-500 text-xs">
                          {dispMode === "cash" ? "(현금)" : "(부가세 포함)"}
                        </span>
                      </td>
                      <td className="px-3 py-1.5 text-right font-bold text-base w-36">
                        {won(grand)}
                      </td>
                    </tr>
                    {dispMode === "included" ? (
                      <tr>
                        <td
                          className="px-3 py-1.5 text-right text-stone-400 text-xs"
                          colSpan={2}
                        >
                          이 중 부가세 {won(vat)} (공급가액 {won(supply)})
                        </td>
                      </tr>
                    ) : (
                      <tr>
                        <td className="px-3 py-1.5 pl-6 text-stone-400 text-xs" colSpan={2}>
                          부가세 없음 (현금 거래)
                        </td>
                      </tr>
                    )}
                  </>
                )}
              </tbody>
            </table>
          </div>

          {dispMode === "included" && (
            <div className="text-right text-xs text-stone-500 mt-1">
              ※ 모든 단가와 금액에 부가세가 이미 포함된 금액입니다.
              합계금액 {won(grand)}이 최종 청구액이며, 여기에 부가세가 더 붙지 않습니다.
            </div>
          )}

          {buyer?.bank && (
            <div className="mt-5 border border-stone-300 rounded-lg p-3 text-sm">
              <span className="text-amber-700 font-bold">입금계좌 </span>
              <span className="whitespace-pre-wrap">{buyer.bank}</span>
            </div>
          )}

          <div className="text-center text-xs text-stone-400 mt-6">
            {SUPPLIER.name} · 본 명세서는 거래 참고용입니다.
          </div>
        </div>
      </div>
    </div>
  );
}
