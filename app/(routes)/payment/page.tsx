"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Elements } from "@stripe/react-stripe-js";
import { loadStripe } from "@stripe/stripe-js";
import CheckoutForm from "@/components/ui/CheckoutForm";
import { useToast } from "@/context/ToastContext";
import { paymentApi } from "@/lib/paymentApi";
import {
  generateIdempotencyKey,
  hitpayApi,
  HitPayMethod,
} from "@/lib/hitpayApi";
import {
  FiShield,
  FiArrowLeft,
  FiCheckCircle,
  FiCreditCard,
  FiClock,
  FiExternalLink,
  FiDownload,
} from "react-icons/fi";

declare global {
  interface Window {
    HitPay?: {
      init: (
        url: string,
        options: Record<string, any>,
        callbacks: {
          onClose?: () => void;
          onSuccess?: (data: any) => void;
          onError?: (err: any) => void;
        }
      ) => void;
      toggle: (opts: { paymentRequest: string }) => void;
    };
  }
}

const stripePromise = loadStripe(
  process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY!
);

function loadHitPayScript(src: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof window === "undefined") return resolve(false);
    if (window.HitPay) return resolve(true);
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      existing.addEventListener("load", () => resolve(Boolean(window.HitPay)));
      existing.addEventListener("error", () => resolve(false));
      return;
    }
    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.onload = () => resolve(Boolean(window.HitPay));
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

function PaymentPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { showToast } = useToast();

  const initialGateway =
    searchParams.get("gateway") === "stripe" ? "stripe" : "hitpay";

  const [gateway, setGateway] = useState<"hitpay" | "stripe">(initialGateway);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>("");
  const [bookingData, setBookingData] = useState<any>(null);
  const [isCartBooking, setIsCartBooking] = useState(false);

  // Authoritative server-calculated breakdown (single source of display truth)
  const [serverBreakdown, setServerBreakdown] = useState<{
    subtotal: number;
    bankCharge: number;
    total: number;
    currency: string;
  } | null>(null);

  // Stripe state
  const [clientSecret, setClientSecret] = useState<string>("");
  const [paymentIntentCreated, setPaymentIntentCreated] = useState(false);
  const [confirmingBooking, setConfirmingBooking] = useState(false);

  // HitPay state
  const [hitpayMethods, setHitpayMethods] = useState<HitPayMethod[]>([]);
  const [hitpayEnv, setHitpayEnv] = useState<"sandbox" | "production">("sandbox");
  const [hitpayCurrency, setHitpayCurrency] = useState<string>("MYR");
  const [hitpayEnabled, setHitpayEnabled] = useState<boolean>(true);
  const [dropInScriptUrl, setDropInScriptUrl] = useState<string>("");
  const [checkoutHost, setCheckoutHost] = useState<string>("");
  const [selectedHitPayMethod, setSelectedHitPayMethod] = useState<string>("");
  const [hitpayCreating, setHitpayCreating] = useState(false);
  const [hitpayRef, setHitpayRef] = useState<string>("");
  const [hitpayCheckoutUrl, setHitpayCheckoutUrl] = useState<string>("");
  const [qrData, setQrData] = useState<{
    qrCode?: string;
    qrImageMime?: string;
    qrCodeExpiry?: string;
    paymentType?: string;
  } | null>(null);
  const [qrPolling, setQrPolling] = useState(false);
  const [qrCountdown, setQrCountdown] = useState<number | null>(null);
  const idempotencyKeyRef = useRef<Map<string, string>>(new Map());

  // 1. Parse URL booking data
  useEffect(() => {
    try {
      const bookingDataParam = searchParams.get("bookingData");
      const cartDataParam = searchParams.get("cartData");
      const contactInfoParam = searchParams.get("contactInfo");

      if (cartDataParam && contactInfoParam) {
        setIsCartBooking(true);
        const cartData = JSON.parse(decodeURIComponent(cartDataParam));
        const contactInfo = JSON.parse(decodeURIComponent(contactInfoParam));
        setBookingData({ cartData, contactInfo });
      } else if (bookingDataParam) {
        setIsCartBooking(false);
        const parsed = JSON.parse(decodeURIComponent(bookingDataParam));
        setBookingData(parsed);

        // Initial preview estimate before server returns authoritative figure
        const estSub = Number(parsed.subtotal || parsed.totalPrice || 0);
        if (estSub > 0) {
          const estFee = Math.round(estSub * 0.03 * 100) / 100;
          setServerBreakdown({
            subtotal: estSub,
            bankCharge: estFee,
            total: Math.round((estSub + estFee) * 100) / 100,
            currency: "MYR",
          });
        }
      } else {
        throw new Error("No booking data found");
      }
      setLoading(false);
    } catch (err: any) {
      setError(err?.message || "Invalid payment data");
      setLoading(false);
    }
  }, [searchParams]);

  // 2. Load HitPay config-driven Payment Method Registry
  useEffect(() => {
    let active = true;
    hitpayApi
      .getMethods()
      .then((res) => {
        if (!active) return;
        setHitpayMethods(res.methods || []);
        setHitpayEnv(res.env || "sandbox");
        setHitpayCurrency(res.currency || "MYR");
        setHitpayEnabled(res.enabled !== false);
        setDropInScriptUrl(res.dropInScriptUrl || "");
        setCheckoutHost(res.checkoutHost || "");
        if (res.methods?.length > 0) {
          setSelectedHitPayMethod(res.methods[0].code);
        }
      })
      .catch((err) => {
        console.warn("[PAYMENT_PAGE] Failed to fetch HitPay methods:", err);
      });
    return () => {
      active = false;
    };
  }, []);

  // 3. Create Stripe PaymentIntent only when user selects Stripe tab
  useEffect(() => {
    if (gateway !== "stripe" || paymentIntentCreated || !bookingData || loading) {
      return;
    }

    let cancelled = false;
    const initStripe = async () => {
      try {
        const amountParam = searchParams.get("amount");
        const amount = amountParam ? parseFloat(amountParam) : 0;

        const response = isCartBooking
          ? await paymentApi.createCartPaymentIntent({
              amount,
              cartData: bookingData.cartData,
              contactInfo: bookingData.contactInfo,
            })
          : await paymentApi.createPaymentIntent({
              amount,
              bookingData,
            });

        if (cancelled) return;
        if (response.success && response.data) {
          setClientSecret(response.data.clientSecret);
          setPaymentIntentCreated(true);
          if (response.data.subtotal && response.data.total) {
            setServerBreakdown({
              subtotal: Number(response.data.subtotal),
              bankCharge: Number(response.data.bankCharge || 0),
              total: Number(response.data.total),
              currency: "MYR",
            });
          }
        } else {
          throw new Error(response.error || "Failed to initialize Stripe payment");
        }
      } catch (err: any) {
        if (!cancelled) {
          setError(err?.message || "Failed to initialize Stripe");
          showToast({
            type: "error",
            title: "Stripe Error",
            message: err?.message || "Failed to initialize payment",
          });
        }
      }
    };

    initStripe();
    return () => {
      cancelled = true;
    };
  }, [gateway, paymentIntentCreated, bookingData, loading, isCartBooking, searchParams, showToast]);

  // 4. Poll HitPay status while inline DuitNow / PayNow QR is shown
  useEffect(() => {
    if (!qrPolling || !hitpayRef) return;
    let cancelled = false;
    let timer: NodeJS.Timeout | undefined;

    const tick = async () => {
      try {
        const res = await hitpayApi.getStatus(hitpayRef);
        const data = res?.data;
        if (cancelled) return;

        if (data?.status === "COMPLETED" && data?.booking?.id) {
          setQrPolling(false);
          showToast({
            type: "success",
            title: "Payment Confirmed!",
            message: "Redirecting to your booking confirmation...",
          });
          router.push(`/booking/confirmation/${data.booking.id}`);
          return;
        }

        if (
          ["RECOVERY_REQUIRED", "MANUAL_REFUND_REQUIRED", "FAILED", "EXPIRED"].includes(
            data?.status
          )
        ) {
          setQrPolling(false);
          router.push(`/payment/hitpay-status?ref=${encodeURIComponent(hitpayRef)}`);
          return;
        }
      } catch {
        // Keep polling gently
      }
      if (!cancelled) {
        timer = setTimeout(tick, 3000);
      }
    };

    tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [qrPolling, hitpayRef, router, showToast]);

  // QR expiry countdown timer
  useEffect(() => {
    if (!qrData?.qrCodeExpiry) {
      setQrCountdown(null);
      return;
    }
    const update = () => {
      const secs = Math.max(
        0,
        Math.floor((new Date(qrData.qrCodeExpiry!).getTime() - Date.now()) / 1000)
      );
      setQrCountdown(secs);
    };
    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, [qrData?.qrCodeExpiry]);

  // HitPay Checkout Trigger (inline QR or Drop-in JS overlay inside domain)
  const handleHitPayCheckout = async () => {
    if (!bookingData || hitpayCreating) return;

    const methodKey = selectedHitPayMethod || "default";
    let idemKey = idempotencyKeyRef.current.get(methodKey);
    if (!idemKey) {
      idemKey = generateIdempotencyKey();
      idempotencyKeyRef.current.set(methodKey, idemKey);
    }

    try {
      setHitpayCreating(true);
      const payload = isCartBooking
        ? {
            bookingType: "cart" as const,
            selectedMethod: selectedHitPayMethod || undefined,
            returnOrigin: window.location.origin,
            cartId: bookingData.cartData?.cartId,
            userEmail: bookingData.contactInfo?.email,
            contactInfo: bookingData.contactInfo,
          }
        : {
            bookingType: "single" as const,
            selectedMethod: selectedHitPayMethod || undefined,
            returnOrigin: window.location.origin,
            packageType: bookingData.packageType,
            packageId: bookingData.packageId,
            date: bookingData.date,
            time: bookingData.time,
            adults: Number(bookingData.adults ?? 0),
            children: Number(bookingData.children ?? 0),
            pickupLocation: bookingData.pickupLocation,
            isVehicleBooking: Boolean(bookingData.isVehicleBooking),
            contactInfo: bookingData.contactInfo,
          };

      const res = await hitpayApi.createPaymentRequest(payload, idemKey);

      if (!res.success) {
        if (res.status === "UNKNOWN" && res.referenceNumber) {
          router.push(`/payment/hitpay-status?ref=${encodeURIComponent(res.referenceNumber)}`);
          return;
        }
        throw new Error(res.error || "Failed to initiate HitPay payment");
      }

      setHitpayRef(res.referenceNumber || "");
      setHitpayCheckoutUrl(res.checkoutUrl || "");
      if (res.subtotal && res.total) {
        setServerBreakdown({
          subtotal: Number(res.subtotal),
          bankCharge: Number(res.bankCharge || 0),
          total: Number(res.total),
          currency: "MYR",
        });
      }

      // If embedded QR (DuitNow QR / PayNow QR) was returned, render natively in-page
      if (res.qrCodeData?.qrCode) {
        setQrData(res.qrCodeData);
        setQrPolling(true);
        return;
      }

      // Otherwise try HitPay Drop-in JS overlay inside our domain first
      const scriptUrl = res.dropInScriptUrl || dropInScriptUrl;
      const host = res.checkoutHost || checkoutHost;
      if (scriptUrl && res.paymentRequestId && host) {
        const loaded = await loadHitPayScript(scriptUrl);
        if (loaded && window.HitPay) {
          let hitpayDomain = "hit-pay.com";
          try {
            hitpayDomain = new URL(host).host;
          } catch {
            hitpayDomain = hitpayEnv === "production" ? "securecheckout.hit-pay.com" : "sandbox.hit-pay.com";
          }
          window.HitPay.init(
            res.checkoutUrl || `${host}/`,
            { scheme: "https", domain: hitpayDomain },
            {
              onClose: () => {
                // Keep reference handy; user can reopen or check status
              },
              onSuccess: () => {
                router.push(
                  `/payment/hitpay-status?ref=${encodeURIComponent(res.referenceNumber || "")}`
                );
              },
              onError: (err: any) => {
                console.error("[HITPAY_DROPIN] error:", err);
                showToast({
                  type: "error",
                  title: "Payment Error",
                  message: "HitPay could not complete this payment. Please try again.",
                });
              },
            }
          );
          window.HitPay.toggle({ paymentRequest: res.paymentRequestId });
          setQrPolling(true);
          return;
        }
      }

      // Fallback to HitPay checkout URL if Drop-in JS is blocked by browser extension
      if (res.checkoutUrl) {
        window.location.href = res.checkoutUrl;
      } else {
        throw new Error("HitPay did not return a checkout URL or QR code");
      }
    } catch (err: any) {
      // Clear idempotency key on hard client validation/availability errors so user can retry cleanly
      idempotencyKeyRef.current.delete(methodKey);
      showToast({
        type: "error",
        title: "HitPay Error",
        message: err?.message || "Failed to start HitPay payment",
      });
    } finally {
      setHitpayCreating(false);
    }
  };

  // Stripe Success Handler
  const handlePaymentSuccess = async (paymentIntent: any) => {
    try {
      setConfirmingBooking(true);
      const response = await paymentApi.confirmPayment({
        paymentIntentId: paymentIntent.id,
        bookingData,
      });

      if (response.success) {
        if ((response as any).delayed) {
          showToast({
            type: "success",
            title: "Payment Successful!",
            message: "Your booking is being confirmed. You'll receive an email shortly.",
          });
          router.push("/?booking=processing");
          return;
        }
        if (response.data) {
          showToast({
            type: "success",
            title: "Payment Successful!",
            message: isCartBooking
              ? `${response.data.totalBookings} bookings created successfully`
              : "Your booking has been confirmed",
          });
          if (isCartBooking) {
            router.push(
              `/booking/cart-confirmation?bookings=${response.data.bookingIds.join(",")}`
            );
          } else {
            router.push(`/booking/confirmation/${response.data.bookingIds[0]}`);
          }
        }
      } else {
        throw new Error(response.error || "Failed to create booking after payment");
      }
    } catch (err: any) {
      setConfirmingBooking(false);
      showToast({
        type: "error",
        title: "Booking Error",
        message:
          "Payment succeeded but booking confirmation is delayed. Please contact support.",
      });
    }
  };

  const handlePaymentError = (err: any) => {
    showToast({
      type: "error",
      title: "Payment Failed",
      message: err?.message || "Payment was not successful",
    });
  };

  if (error) {
    return (
      <div className="min-h-screen bg-neutral-50 pt-24 pb-16 px-4">
        <div className="max-w-2xl mx-auto">
          <div className="bg-red-50 border border-red-200 rounded-lg p-6 text-center">
            <h2 className="text-xl font-semibold text-red-800 mb-2">Payment Error</h2>
            <p className="text-red-600 mb-4">{error}</p>
            <button
              onClick={() => router.back()}
              className="px-6 py-2 bg-primary_green text-white rounded-lg hover:bg-primary_green/90"
            >
              Go Back
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (loading || !bookingData) {
    return (
      <div className="min-h-screen bg-neutral-50 pt-24 pb-16 px-4 text-center">
        <div className="animate-spin rounded-full h-14 w-14 border-b-2 border-primary_green mx-auto mb-4" />
        <p className="text-gray-600">Preparing secure checkout...</p>
      </div>
    );
  }

  const displaySubtotal = serverBreakdown?.subtotal ?? 0;
  const displayFee = serverBreakdown?.bankCharge ?? 0;
  const displayTotal = serverBreakdown?.total ?? parseFloat(searchParams.get("amount") || "0");
  const qrIsImage = Boolean(
    qrData?.qrCode &&
      (qrData.qrCode.startsWith("data:image") ||
        (qrData.qrImageMime && qrData.qrImageMime.startsWith("image/")) ||
        /\.(png|jpe?g|svg|webp)(\?|$)/i.test(qrData.qrCode))
  );
  const qrImageSrc = qrData?.qrCode
    ? qrData.qrCode.startsWith("data:image")
      ? qrData.qrCode
      : qrData.qrImageMime?.startsWith("image/")
        ? `data:${qrData.qrImageMime};base64,${qrData.qrCode}`
        : qrData.qrCode
    : "";
  const qrIsMockUrl = Boolean(
    qrData?.qrCode && qrData.qrCode.startsWith("http")
  );
  const qrDisplayUrl = qrIsImage
    ? qrImageSrc
    : qrData?.qrCode
      ? `https://api.qrserver.com/v1/create-qr-code/?size=520x520&data=${encodeURIComponent(
          qrData.qrCode
        )}`
      : "";

  const handleDownloadQr = async () => {
    if (!qrDisplayUrl) return;
    const filename = `hitpay-qr-${hitpayRef || "payment"}.png`;
    try {
      const response = await fetch(qrDisplayUrl);
      const blob = await response.blob();
      const blobUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = blobUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(blobUrl);
    } catch {
      window.open(qrDisplayUrl, "_blank", "noopener,noreferrer");
    }
  };
  const formattedCountdown =
    qrCountdown !== null
      ? `${String(Math.floor(qrCountdown / 60)).padStart(2, "0")}:${String(
          qrCountdown % 60
        ).padStart(2, "0")}`
      : null;

  return (
    <div className="min-h-screen bg-neutral-50 pt-24 pb-16 px-4">
      {confirmingBooking && (
        <div className="fixed inset-0 bg-black bg-opacity-50 z-50 flex items-center justify-center">
          <div className="bg-white rounded-2xl p-8 max-w-md mx-4 shadow-2xl text-center">
            <div className="animate-spin rounded-full h-14 w-14 border-b-4 border-primary_green mx-auto mb-4" />
            <h3 className="text-2xl font-bold text-gray-900 mb-2">Payment Successful!</h3>
            <p className="text-gray-600">
              Confirming your booking and sending confirmation email...
            </p>
          </div>
        </div>
      )}

      <div className="max-w-4xl mx-auto">
        <div className="bg-white border border-neutral-200 shadow-lg rounded-2xl p-6 md:p-8">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
            <div>
              <h1 className="text-2xl font-bold text-gray-900">Secure Payment</h1>
              <p className="text-sm text-gray-600 mt-1">
                Complete your {isCartBooking ? "cart" : ""} booking inside our website
              </p>
            </div>
            <div className="flex items-center gap-2 px-3 py-2 rounded-full bg-green-50 text-xs text-green-700 border border-green-200">
              <FiShield className="text-green-600" /> Secure Checkout
            </div>
          </div>

          {/* Authoritative 3% Fee Summary */}
          <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 mb-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs uppercase tracking-wider text-emerald-700 font-semibold">
                  Total Amount Payable
                </p>
                <p className="text-2xl font-bold text-emerald-950">
                  RM {displayTotal.toFixed(2)}
                </p>
                <p className="text-xs text-emerald-800 mt-1">
                  Subtotal RM {displaySubtotal.toFixed(2)} + 3% bank charge (RM{" "}
                  {displayFee.toFixed(2)})
                </p>
              </div>
              {gateway === "hitpay" && hitpayEnv === "sandbox" && (
                <span className="text-xs font-semibold px-3 py-1 rounded-full bg-amber-100 text-amber-800 border border-amber-300">
                  Sandbox Mode ({hitpayCurrency})
                </span>
              )}
            </div>
          </div>

          {/* Gateway Switcher: HitPay vs Stripe */}
          <div className="grid grid-cols-2 gap-3 mb-6">
            <button
              type="button"
              onClick={() => setGateway("hitpay")}
              className={`p-4 rounded-xl border-2 text-left transition-all ${
                gateway === "hitpay"
                  ? "border-emerald-600 bg-emerald-50/70"
                  : "border-gray-200 bg-white hover:border-gray-300"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold text-gray-900 text-sm sm:text-base">
                  HitPay Malaysia
                </span>
                {gateway === "hitpay" && (
                  <FiCheckCircle className="text-emerald-600 flex-shrink-0" />
                )}
              </div>
              <p className="text-xs text-gray-500 mt-1">
                FPX, DuitNow QR, Touch &apos;n Go, GrabPay, ShopeePay &amp; Card
              </p>
            </button>

            <button
              type="button"
              onClick={() => setGateway("stripe")}
              className={`p-4 rounded-xl border-2 text-left transition-all ${
                gateway === "stripe"
                  ? "border-blue-600 bg-blue-50/70"
                  : "border-gray-200 bg-white hover:border-gray-300"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold text-gray-900 text-sm sm:text-base flex items-center gap-1.5">
                  <FiCreditCard /> Stripe
                </span>
                {gateway === "stripe" && (
                  <FiCheckCircle className="text-blue-600 flex-shrink-0" />
                )}
              </div>
              <p className="text-xs text-gray-500 mt-1">
                Visa, Mastercard, Apple Pay &amp; international cards
              </p>
            </button>
          </div>

          {/* HITPAY PANEL */}
          {gateway === "hitpay" && (
            <div className="space-y-5">
              {!hitpayEnabled && (
                <div className="bg-amber-50 border border-amber-200 text-amber-800 rounded-xl p-4 text-sm">
                  HitPay is not configured on the server yet (`HITPAY_API_KEY` missing). Please use
                  Stripe or configure HitPay environment variables.
                </div>
              )}

              {/* Embedded DuitNow / PayNow QR View */}
              {qrData?.qrCode ? (
                <div className="border border-emerald-200 bg-emerald-50/40 rounded-2xl p-6 text-center space-y-4">
                  <h2 className="text-lg font-bold text-gray-900">
                    Scan to Pay ({qrData.paymentType === "paynow_online" ? "PayNow QR" : "DuitNow QR"})
                  </h2>
                  <p className="text-sm text-gray-600">
                    Open your banking app or eWallet and scan the QR code below. Do not close this
                    page until confirmation completes.
                  </p>

                  {qrIsImage ? (
                    <img
                      src={qrImageSrc}
                      alt="DuitNow QR Code"
                      className="mx-auto w-64 h-64 rounded-xl border border-gray-200 bg-white p-3 object-contain"
                    />
                  ) : (
                    <img
                      src={`https://api.qrserver.com/v1/create-qr-code/?size=260x260&data=${encodeURIComponent(
                        qrData.qrCode || ""
                      )}`}
                      alt="DuitNow QR Code"
                      className="mx-auto w-64 h-64 rounded-xl border border-gray-200 bg-white p-3"
                    />
                  )}

                  {qrIsMockUrl && qrData.qrCode && (
                    <div>
                      <a
                        href={qrData.qrCode}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-semibold"
                      >
                        Open Sandbox Mock Payment Simulator <FiExternalLink />
                      </a>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-center gap-4 text-sm text-gray-700">
                    <span className="font-mono text-xs bg-white px-3 py-1 rounded-lg border">
                      Ref: {hitpayRef}
                    </span>
                    {formattedCountdown && (
                      <span className="inline-flex items-center gap-1.5 font-semibold text-amber-700">
                        <FiClock /> Expires in {formattedCountdown}
                      </span>
                    )}
                  </div>

                  <p className="text-xs text-emerald-800">
                    {qrPolling
                      ? "Waiting for instant bank confirmation via webhook..."
                      : "Checking status..."}
                  </p>

                  <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                    <button
                      type="button"
                      onClick={handleDownloadQr}
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-emerald-600 text-emerald-700 bg-white hover:bg-emerald-50 text-sm font-semibold"
                    >
                      <FiDownload /> Download QR
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        router.push(`/payment/hitpay-status?ref=${encodeURIComponent(hitpayRef)}`)
                      }
                      className="px-5 py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700"
                    >
                      I&apos;ve Completed Payment — Check Status
                    </button>
                    {hitpayCheckoutUrl && (
                      <a
                        href={hitpayCheckoutUrl}
                        className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-gray-300 text-sm text-gray-700 hover:bg-white"
                      >
                        Open Hosted Page <FiExternalLink />
                      </a>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  <div className="space-y-2.5">
                    <p className="text-sm font-semibold text-gray-900">
                      Select your Malaysian payment method:
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {hitpayMethods.map((m) => (
                        <button
                          key={m.code}
                          type="button"
                          onClick={() => setSelectedHitPayMethod(m.code)}
                          className={`p-3.5 rounded-xl border-2 text-left transition-all ${
                            selectedHitPayMethod === m.code
                              ? "border-emerald-600 bg-emerald-50/70"
                              : "border-gray-200 hover:border-gray-300 bg-white"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-sm text-gray-900">{m.label}</span>
                            {m.supportsEmbeddedQr && (
                              <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700">
                                Inline QR
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-gray-500 mt-1">{m.description}</p>
                        </button>
                      ))}
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={hitpayCreating || !hitpayEnabled}
                    onClick={handleHitPayCheckout}
                    className="w-full py-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-gray-300 disabled:cursor-not-allowed text-white font-semibold text-base transition-colors"
                  >
                    {hitpayCreating
                      ? "Preparing HitPay Checkout..."
                      : `Pay RM ${displayTotal.toFixed(2)} with HitPay`}
                  </button>

                  {hitpayRef && (
                    <div className="text-center text-xs text-gray-600 space-x-3">
                      <span>
                        Payment created (Ref: <span className="font-mono">{hitpayRef}</span>).
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          router.push(`/payment/hitpay-status?ref=${encodeURIComponent(hitpayRef)}`)
                        }
                        className="underline text-emerald-700 font-medium"
                      >
                        Check payment status
                      </button>
                      {hitpayCheckoutUrl && (
                        <a
                          href={hitpayCheckoutUrl}
                          className="underline text-blue-700 font-medium inline-flex items-center gap-1"
                        >
                          Open HitPay checkout directly <FiExternalLink />
                        </a>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* STRIPE PANEL */}
          {gateway === "stripe" && (
            <div>
              {!clientSecret ? (
                <div className="py-10 text-center">
                  <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600 mx-auto mb-3" />
                  <p className="text-sm text-gray-600">Loading Stripe secure card form...</p>
                </div>
              ) : (
                <Elements
                  stripe={stripePromise}
                  options={{
                    clientSecret,
                    appearance: {
                      theme: "stripe",
                      variables: { colorPrimary: "#16a34a" },
                    },
                  }}
                >
                  <CheckoutForm
                    onSuccess={handlePaymentSuccess}
                    onError={handlePaymentError}
                    isCartBooking={isCartBooking}
                    confirmingBooking={confirmingBooking}
                  />
                </Elements>
              )}
            </div>
          )}

          <div className="mt-6 pt-6 border-t border-gray-200">
            <button
              onClick={() => router.back()}
              className="text-sm text-gray-600 hover:text-gray-900 flex items-center gap-2"
            >
              <FiArrowLeft /> Go Back
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function PaymentPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-neutral-50 pt-24 pb-16 px-4 text-center">
          <div className="animate-spin rounded-full h-14 w-14 border-b-2 border-primary_green mx-auto mb-4" />
          <p className="text-gray-600">Preparing secure checkout...</p>
        </div>
      }
    >
      <PaymentPageContent />
    </Suspense>
  );
}
