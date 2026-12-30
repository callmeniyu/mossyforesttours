"use client";

import React from "react";

/**
 * Clean, crisp inline SVG brand badges for Malaysian & HitPay payment rails.
 * Zero external image dependencies so logos never break or flicker.
 */
export default function PaymentMethodLogo({
  code,
  className = "w-11 h-8",
}: {
  code: string;
  className?: string;
}) {
  const normalized = (code || "").toLowerCase();

  if (normalized === "fpx") {
    return (
      <div
        className={`${className} rounded-lg bg-[#0A3161] border border-[#072447] flex items-center justify-center flex-shrink-0 shadow-sm`}
      >
        <span className="text-[11px] font-black tracking-tight text-white italic">
          FPX
        </span>
      </div>
    );
  }

  if (normalized === "duitnow" || normalized === "duitnow_qr") {
    return (
      <div
        className={`${className} rounded-lg bg-[#ED2E67] border border-[#C92254] flex flex-col items-center justify-center flex-shrink-0 shadow-sm leading-none`}
      >
        <span className="text-[8px] font-extrabold tracking-tight text-white">
          DuitNow
        </span>
        <span className="text-[7px] font-bold text-white/90 tracking-widest mt-0.5">
          QR
        </span>
      </div>
    );
  }

  if (normalized === "touch_n_go" || normalized === "tng") {
    return (
      <div
        className={`${className} rounded-lg bg-[#005ABB] border border-[#004691] flex flex-col items-center justify-center flex-shrink-0 shadow-sm leading-none`}
      >
        <span className="text-[10px] font-black text-white tracking-tight">
          TNG
        </span>
        <span className="text-[6px] font-semibold text-sky-100 mt-0.5">
          eWallet
        </span>
      </div>
    );
  }

  if (normalized === "grabpay_direct" || normalized === "grabpay") {
    return (
      <div
        className={`${className} rounded-lg bg-[#00B14F] border border-[#009140] flex flex-col items-center justify-center flex-shrink-0 shadow-sm leading-none`}
      >
        <span className="text-[10px] font-black text-white tracking-tight">
          Grab
        </span>
        <span className="text-[7px] font-bold text-emerald-100">Pay</span>
      </div>
    );
  }

  if (normalized === "shopee_pay" || normalized === "shopeepay") {
    return (
      <div
        className={`${className} rounded-lg bg-[#EE4D2D] border border-[#CC3D20] flex flex-col items-center justify-center flex-shrink-0 shadow-sm leading-none`}
      >
        <span className="text-[9px] font-black text-white tracking-tight">
          Shopee
        </span>
        <span className="text-[7px] font-bold text-orange-100">Pay</span>
      </div>
    );
  }

  if (normalized === "paynow_online" || normalized === "paynow") {
    return (
      <div
        className={`${className} rounded-lg bg-[#7A2083] border border-[#5E1665] flex flex-col items-center justify-center flex-shrink-0 shadow-sm leading-none`}
      >
        <span className="text-[8px] font-extrabold text-white tracking-tight">
          PayNow
        </span>
        <span className="text-[7px] font-semibold text-purple-100 mt-0.5">
          QR
        </span>
      </div>
    );
  }

  if (normalized === "upi_qr") {
    return (
      <div
        className={`${className} rounded-lg bg-white border border-slate-200 flex flex-col items-center justify-center flex-shrink-0 shadow-sm leading-none`}
      >
        <span className="text-[10px] font-black tracking-tight text-slate-800">
          UPI
        </span>
        <span className="w-6 h-0.5 mt-0.5 rounded-full bg-gradient-to-r from-orange-500 via-slate-200 to-green-600" />
      </div>
    );
  }

  if (normalized === "card" || normalized === "stripe") {
    return (
      <div
        className={`${className} rounded-lg bg-slate-900 border border-slate-800 flex items-center justify-center flex-shrink-0 shadow-sm relative overflow-hidden`}
      >
        <svg viewBox="0 0 36 22" className="w-8 h-5" aria-hidden="true">
          <rect width="36" height="22" rx="3" fill="#1E293B" />
          <circle cx="14.5" cy="11" r="5.5" fill="#EB001B" fillOpacity="0.92" />
          <circle cx="21.5" cy="11" r="5.5" fill="#F79E1B" fillOpacity="0.9" />
        </svg>
      </div>
    );
  }

  return (
    <div
      className={`${className} rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center flex-shrink-0 text-[10px] font-bold text-slate-600`}
    >
      PAY
    </div>
  );
}
