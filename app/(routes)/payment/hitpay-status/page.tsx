"use client";

import { useEffect, useState, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { hitpayApi } from "@/lib/hitpayApi";
import { FiCheckCircle, FiClock, FiAlertTriangle, FiArrowRight } from "react-icons/fi";

function HitPayStatusContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const referenceNumber = searchParams.get("ref") || "";
  const urlStatusHint = (searchParams.get("status") || "").toLowerCase();

  const [statusData, setStatusData] = useState<any>(null);
  const [error, setError] = useState<string>("");
  const [attempts, setAttempts] = useState(0);
  const [pollTrigger, setPollTrigger] = useState(0);
  const [pollingDone, setPollingDone] = useState(false);

  useEffect(() => {
    if (!referenceNumber) {
      setError("Missing payment reference number.");
      return;
    }

    setPollingDone(false);
    let cancelled = false;
    let timer: NodeJS.Timeout | undefined;

    const MAX_POLL_ATTEMPTS = 16; // ~40 seconds finite wait window
    const isCancelHint = ["canceled", "cancelled", "failed"].includes(urlStatusHint);

    const poll = async (count: number) => {
      try {
        // Webhook is the sole source of truth — sync=true lets backend verify failure/cancellation with HitPay API without creating bookings.
        const shouldSync = isCancelHint || count === 0 || count % 3 === 0 || count >= MAX_POLL_ATTEMPTS - 1;
        const res = await hitpayApi.getStatus(referenceNumber, shouldSync);
        if (cancelled) return;
        const data = res?.data;
        setStatusData(data);
        setAttempts(count + 1);

        if (data?.status === "COMPLETED" && data?.booking?.id) {
          setPollingDone(true);
          setTimeout(() => {
            if (!cancelled) {
              router.push(`/booking/confirmation/${data.booking.id}`);
            }
          }, 1500);
          return;
        }

        if (["FAILED", "EXPIRED", "RECOVERY_REQUIRED", "MANUAL_REFUND_REQUIRED", "REFUNDED", "PARTIALLY_REFUNDED"].includes(data?.status)) {
          setPollingDone(true);
          return;
        }

        // If HitPay redirected with explicit cancellation, stop polling after 2 checks (~2.5s)
        if (isCancelHint && count >= 1) {
          setPollingDone(true);
          return;
        }

        if (count < MAX_POLL_ATTEMPTS - 1) {
          timer = setTimeout(() => poll(count + 1), 2500);
        } else {
          setPollingDone(true);
        }
      } catch (err: any) {
        if (cancelled) return;
        if (count < 4) {
          timer = setTimeout(() => poll(count + 1), 2500);
        } else {
          setPollingDone(true);
          setError(err?.message || "Unable to verify payment status right now.");
        }
      }
    };

    poll(0);

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [referenceNumber, router, urlStatusHint, pollTrigger]);

  const status = statusData?.status || "PENDING";

  return (
    <div className="min-h-screen bg-neutral-50 pt-28 pb-16 px-4">
      <div className="max-w-xl mx-auto bg-white border border-neutral-200 rounded-2xl shadow-lg p-8 text-center">
        {error ? (
          <>
            <FiAlertTriangle className="mx-auto text-red-500 text-5xl mb-4" />
            <h1 className="text-2xl font-bold text-gray-900 mb-2">Verification Error</h1>
            <p className="text-gray-600 mb-6">{error}</p>
            <Link href="/tours" className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-primary_green text-white font-semibold">
              Back to Tours
            </Link>
          </>
        ) : status === "COMPLETED" && statusData?.booking?.id ? (
          <>
            <FiCheckCircle className="mx-auto text-green-600 text-5xl mb-4" />
            <h1 className="text-2xl font-bold text-gray-900 mb-2">Booking Confirmed!</h1>
            <p className="text-gray-600 mb-2">
              Reference: <span className="font-mono font-semibold">{referenceNumber}</span>
            </p>
            <p className="text-sm text-gray-500 mb-6">
              Total Paid: <strong>RM {statusData.total}</strong>. Redirecting to your confirmation...
            </p>
            <Link href={`/booking/confirmation/${statusData.booking.id}`} className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-primary_green text-white font-semibold">
              View Booking Confirmation <FiArrowRight />
            </Link>
          </>
        ) : status === "REFUNDED" || status === "PARTIALLY_REFUNDED" ? (
          <>
            <FiCheckCircle className="mx-auto text-slate-600 text-5xl mb-4" />
            <h1 className="text-2xl font-bold text-gray-900 mb-2">
              {status === "REFUNDED" ? "Payment Refunded" : "Payment Partially Refunded"}
            </h1>
            <p className="text-gray-600 mb-4">
              Your HitPay payment (Ref: <span className="font-mono font-semibold">{referenceNumber}</span>) has been refunded. Please contact our support team if you need any assistance rebooking.
            </p>
            <Link href="/tours" className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-primary_green text-white font-semibold">
              Browse Tours
            </Link>
          </>
        ) : status === "RECOVERY_REQUIRED" || status === "MANUAL_REFUND_REQUIRED" ? (
          <>
            <FiAlertTriangle className="mx-auto text-amber-500 text-5xl mb-4" />
            <h1 className="text-2xl font-bold text-gray-900 mb-2">Payment Received — Manual Review</h1>
            <p className="text-gray-600 mb-4">
              Your payment (Ref: <span className="font-mono font-semibold">{referenceNumber}</span>) was received successfully, and our team is finalizing your booking or arranging a full manual refund. You will be contacted shortly via email.
            </p>
            <Link href="/tours" className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-primary_green text-white font-semibold">
              Return Home
            </Link>
          </>
        ) : status === "FAILED" || status === "EXPIRED" || (pollingDone && ["canceled", "cancelled", "failed"].includes(urlStatusHint)) ? (
          <>
            <FiAlertTriangle className="mx-auto text-red-500 text-5xl mb-4" />
            <h1 className="text-2xl font-bold text-gray-900 mb-2">Payment {status === "EXPIRED" ? "Expired" : urlStatusHint.startsWith("cancel") ? "Cancelled" : "Failed"}</h1>
            <p className="text-gray-600 mb-3">
              No booking was created for reference <span className="font-mono font-semibold">{referenceNumber}</span>.
            </p>
            {statusData?.lastError && (
              <div className="mb-4 rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-800">
                <strong>Reason:</strong> {statusData.lastError}
              </div>
            )}
            <p className="text-xs text-gray-500 mb-6">If money was deducted from your bank or eWallet, please keep your reference number and our team will reconcile or refund it manually.</p>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <button type="button" onClick={() => router.back()} className="px-5 py-2.5 rounded-xl bg-primary_green text-white font-semibold">
                Try Again
              </button>
              <Link href="/tours" className="px-5 py-2.5 rounded-xl border border-gray-300 text-gray-700 font-semibold">
                Browse Tours
              </Link>
            </div>
          </>
        ) : pollingDone ? (
          <>
            <FiClock className="mx-auto text-amber-500 text-5xl mb-4" />
            <h1 className="text-2xl font-bold text-gray-900 mb-2">No Payment Confirmation Received</h1>
            <p className="text-gray-600 mb-4 text-sm leading-relaxed">
              We checked for confirmation on reference{" "}
              <span className="font-mono font-semibold">{referenceNumber}</span> and did not receive a completed payment response from HitPay. If you cancelled or backed out, no booking was created.
              {urlStatusHint === "completed" && " If funds were deducted from your account, please wait a minute and tap Check Again or contact our team with your reference number."}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <button type="button" onClick={() => setPollTrigger((n) => n + 1)} className="px-5 py-2.5 rounded-xl bg-primary_green text-white font-semibold">
                Check Again
              </button>
              <button type="button" onClick={() => router.back()} className="px-5 py-2.5 rounded-xl border border-gray-300 text-gray-700 font-semibold">
                Try Another Method
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="animate-spin rounded-full h-14 w-14 border-b-4 border-primary_green mx-auto mb-5" />
            <h1 className="text-2xl font-bold text-gray-900 mb-2">Confirming Your Payment</h1>
            <p className="text-xs text-gray-500 mb-4 font-mono">
              Ref: {referenceNumber} {attempts > 0 ? `(check ${attempts} of 16)` : ""}
            </p>
            <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 text-xs text-blue-800 flex items-center gap-2 justify-center">
              <FiClock />
              <span>Please keep this tab open. FPX & DuitNow confirmations usually arrive within seconds.</span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default function HitPayStatusPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-neutral-50 pt-28 pb-16 px-4 text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary_green mx-auto" />
        </div>
      }
    >
      <HitPayStatusContent />
    </Suspense>
  );
}
