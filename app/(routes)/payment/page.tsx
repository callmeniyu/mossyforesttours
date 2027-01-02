"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Elements } from "@stripe/react-stripe-js";
import { loadStripe } from "@stripe/stripe-js";
import CheckoutForm from "@/components/ui/CheckoutForm";
import PaymentMethodLogo from "@/components/ui/PaymentMethodLogo";
import { useToast } from "@/context/ToastContext";
import { paymentApi } from "@/lib/paymentApi";
import { generateIdempotencyKey, hitpayApi, HitPayMethod } from "@/lib/hitpayApi";
import { FiShield, FiArrowLeft, FiCheckCircle, FiCreditCard, FiClock, FiExternalLink, FiDownload, FiLock, FiCalendar, FiUsers, FiSmartphone } from "react-icons/fi";
import { format } from "date-fns";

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
        },
      ) => void;
      toggle: (opts: { paymentRequest: string }) => void;
    };
  }
}

const stripePromise = loadStripe(process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY!);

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

function normalizeDropInDomain(hostOrUrl: string, env: "sandbox" | "production"): string {
  let host = "";
  try {
    host = new URL(hostOrUrl).host;
  } catch {
    host = hostOrUrl.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
  }
  // hitpay-main.js prepends "api." to domain — api.securecheckout.hit-pay.com does NOT exist!
  if (!host || host.toLowerCase() === "securecheckout.hit-pay.com") {
    return env === "production" ? "hit-pay.com" : "sandbox.hit-pay.com";
  }
  return host;
}

function PaymentPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { showToast } = useToast();

  const stripeEnabled = process.env.NEXT_PUBLIC_ENABLE_STRIPE === "true";
  const initialGateway = stripeEnabled && searchParams.get("gateway") === "stripe" ? "stripe" : "hitpay";

  const [gateway, setGateway] = useState<"hitpay" | "stripe">(initialGateway);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>("");
  const [bookingData, setBookingData] = useState<any>(null);
  const [isCartBooking, setIsCartBooking] = useState(false);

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
  const [redirectingProvider, setRedirectingProvider] = useState<string>("");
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
  const [paymentNotice, setPaymentNotice] = useState<{
    type: "warning" | "error";
    title: string;
    message: string;
  } | null>(null);
  const idempotencyKeyRef = useRef<Map<string, string>>(new Map());
  // hitpay.js caches onSuccess from the FIRST HitPay.init call; always read the latest ref from here!
  const activeHitPayRef = useRef<string>("");
  const pollContextRef = useRef<{
    mode: "qr" | "dropin" | "redirect";
    startedAt: number;
    returnedAt: number | null;
    wasHidden: boolean;
    bfcacheBack: boolean;
    providerLabel: string;
  }>({
    mode: "qr",
    startedAt: 0,
    returnedAt: null,
    wasHidden: false,
    bfcacheBack: false,
    providerLabel: "",
  });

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

  // 4. Finite status polling while QR / Drop-in / wallet redirect is active (stops cleanly on return without payment or timeout)
  useEffect(() => {
    if ((!qrPolling && !redirectingProvider) || !hitpayRef) return;
    let cancelled = false;
    let timer: NodeJS.Timeout | undefined;
    let pollCount = 0;

    if (!pollContextRef.current.startedAt) {
      pollContextRef.current.startedAt = Date.now();
    }

    const stopWithNotice = (title: string, message: string, type: "warning" | "error" = "warning") => {
      setQrPolling(false);
      setRedirectingProvider("");
      setPaymentNotice({ type, title, message });
    };

    const getTimeoutReason = (): { title: string; message: string; type: "warning" | "error" } | null => {
      const ctx = pollContextRef.current;
      const now = Date.now();
      const totalElapsed = now - ctx.startedAt;
      const returnedElapsed = ctx.returnedAt ? now - ctx.returnedAt : 0;

      if (ctx.mode === "redirect") {
        if (ctx.bfcacheBack && returnedElapsed >= 3500) {
          return {
            title: "Payment Not Completed",
            message: `You returned from ${ctx.providerLabel || "the payment page"} before payment was completed. No booking was created.`,
          };
        }
        if (ctx.returnedAt && returnedElapsed >= 8000) {
          return {
            title: "No Payment Confirmation Received",
            message: `You switched back from ${ctx.providerLabel || "Touch 'n Go"} and no payment confirmation arrived. If you cancelled the payment, no booking was created and you can safely retry.`,
          };
        }
        if (!ctx.wasHidden && totalElapsed >= 30000) {
          return {
            title: "Redirect Timed Out",
            message: `Could not detect a completed payment in ${ctx.providerLabel || "the wallet app"} within 30 seconds. Please try again or pick another payment method.`,
          };
        }
        if (totalElapsed >= 120000) {
          return {
            title: "Confirmation Wait Timed Out",
            message: "No payment response was received from HitPay within 2 minutes. No booking was confirmed.",
          };
        }
      } else if (ctx.mode === "dropin") {
        if (ctx.returnedAt && returnedElapsed >= 5000) {
          return {
            title: "Payment Window Closed",
            message: "The HitPay payment popup was closed before confirmation arrived. No booking was created.",
          };
        }
        if (totalElapsed >= 90000) {
          return {
            title: "Confirmation Wait Timed Out",
            message: "No confirmation response was received within 90 seconds. If your bank already approved the charge, use 'Check Status Again' below.",
          };
        }
      } else if (ctx.mode === "qr") {
        if (qrData?.qrCodeExpiry && now > new Date(qrData.qrCodeExpiry).getTime()) {
          return {
            title: "QR Code Expired",
            message: "This QR code expired before payment confirmation was received. Please generate a new payment request.",
            type: "error",
          };
        }
        if (totalElapsed >= 180000) {
          return {
            title: "QR Confirmation Timed Out",
            message: "No QR payment confirmation was received within 3 minutes. Please generate a new QR or check status again.",
          };
        }
      }
      return null;
    };

    const tick = async (forceSync = false) => {
      if (cancelled) return;
      pollCount += 1;
      const shouldSync = forceSync || Boolean(pollContextRef.current.returnedAt) || pollCount % 3 === 0;

      try {
        const res = await hitpayApi.getStatus(hitpayRef, shouldSync);
        const data = res?.data;
        if (cancelled) return;

        if (data?.status === "COMPLETED" && data?.booking?.id) {
          setQrPolling(false);
          setRedirectingProvider("");
          setPaymentNotice(null);
          showToast({
            type: "success",
            title: "Payment Confirmed!",
            message: "Redirecting to your booking confirmation...",
          });
          router.push(`/booking/confirmation/${data.booking.id}`);
          return;
        }

        if (data?.status === "FAILED" || data?.status === "EXPIRED") {
          idempotencyKeyRef.current.delete(selectedHitPayMethod || "default");
          stopWithNotice(
            data.status === "EXPIRED" ? "Payment Expired" : "Payment Cancelled or Failed",
            data.lastError ||
              `Your ${pollContextRef.current.providerLabel || "HitPay"} payment was not completed. No booking was created.`,
            "error"
          );
          return;
        }

        if (["RECOVERY_REQUIRED", "MANUAL_REFUND_REQUIRED", "REFUNDED"].includes(data?.status)) {
          setQrPolling(false);
          setRedirectingProvider("");
          router.push(`/payment/hitpay-status?ref=${encodeURIComponent(hitpayRef)}`);
          return;
        }
      } catch {
        // Check timeout below
      }

      if (cancelled) return;

      const timedOut = getTimeoutReason();
      if (timedOut) {
        stopWithNotice(timedOut.title, timedOut.message, timedOut.type);
        return;
      }

      timer = setTimeout(() => {
        void tick(false);
      }, 2500);
    };

    const markHidden = () => {
      pollContextRef.current.wasHidden = true;
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        pollContextRef.current.wasHidden = true;
        return;
      }
      if (pollContextRef.current.wasHidden && !pollContextRef.current.returnedAt) {
        pollContextRef.current.returnedAt = Date.now();
      }
      if (timer) clearTimeout(timer);
      void tick(true);
    };

    const handleFocus = () => {
      if (pollContextRef.current.wasHidden && !pollContextRef.current.returnedAt) {
        pollContextRef.current.returnedAt = Date.now();
      }
      if (timer) clearTimeout(timer);
      void tick(true);
    };

    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        pollContextRef.current.wasHidden = true;
        pollContextRef.current.bfcacheBack = true;
        pollContextRef.current.returnedAt = pollContextRef.current.returnedAt || Date.now();
      }
      if (timer) clearTimeout(timer);
      void tick(true);
    };

    void tick(false);
    window.addEventListener("blur", markHidden);
    window.addEventListener("focus", handleFocus);
    window.addEventListener("pageshow", handlePageShow);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener("blur", markHidden);
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener("pageshow", handlePageShow);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [qrPolling, redirectingProvider, hitpayRef, qrData?.qrCodeExpiry, selectedHitPayMethod, router, showToast]);

  // QR expiry countdown timer
  useEffect(() => {
    if (!qrData?.qrCodeExpiry) {
      setQrCountdown(null);
      return;
    }
    const update = () => {
      const secs = Math.max(0, Math.floor((new Date(qrData.qrCodeExpiry!).getTime() - Date.now()) / 1000));
      setQrCountdown(secs);
    };
    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, [qrData?.qrCodeExpiry]);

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
      setPaymentNotice(null);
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
      activeHitPayRef.current = res.referenceNumber || "";
      setHitpayCheckoutUrl(res.checkoutUrl || "");
      if (res.subtotal && res.total) {
        setServerBreakdown({
          subtotal: Number(res.subtotal),
          bankCharge: Number(res.bankCharge || 0),
          total: Number(res.total),
          currency: "MYR",
        });
      }

      // Embedded QR (DuitNow QR / PayNow QR / UPI QR) rendered natively inside our page
      if (res.qrCodeData?.qrCode) {
        pollContextRef.current = {
          mode: "qr",
          startedAt: Date.now(),
          returnedAt: null,
          wasHidden: false,
          bfcacheBack: false,
          providerLabel: "QR Payment",
        };
        setQrData(res.qrCodeData);
        setQrPolling(true);
        return;
      }

      // Redirect wallets (Touch 'n Go, GrabPay, ShopeePay): bypass HitPay's stuck Drop-in redirect screen
      // and navigate straight to the wallet authorization URL (directLinkUrl or checkoutUrl).
      const isRedirectWallet = ["touch_n_go", "grabpay_direct", "shopee_pay"].includes(
        selectedHitPayMethod
      );
      const directTarget = res.directLinkUrl || (isRedirectWallet ? res.checkoutUrl : "");
      if (directTarget) {
        const label =
          hitpayMethods.find((m) => m.code === selectedHitPayMethod)?.label ||
          "payment partner";
        pollContextRef.current = {
          mode: "redirect",
          startedAt: Date.now(),
          returnedAt: null,
          wasHidden: false,
          bfcacheBack: false,
          providerLabel: label,
        };
        setQrPolling(true);
        setRedirectingProvider(label);
        window.location.href = directTarget;
        return;
      }

      // Drop-in UI overlay inside our domain (using hit-pay.com in prod / sandbox.hit-pay.com in sandbox)
      const activeEnv = res.env || hitpayEnv;
      const hitpayDomain = normalizeDropInDomain(res.checkoutHost || checkoutHost || "", activeEnv);
      const safeScriptUrl = `https://${hitpayDomain}/hitpay.js`;

      if (res.paymentRequestId) {
        const loaded = await loadHitPayScript(safeScriptUrl);
        if (loaded && window.HitPay) {
          window.HitPay.init(
            res.checkoutUrl || `https://${hitpayDomain}/`,
            { scheme: "https", domain: hitpayDomain },
            {
              onClose: () => {
                pollContextRef.current.wasHidden = true;
                pollContextRef.current.returnedAt = pollContextRef.current.returnedAt || Date.now();
              },
              onSuccess: () => {
                const latestRef = activeHitPayRef.current || res.referenceNumber || "";
                router.push(`/payment/hitpay-status?ref=${encodeURIComponent(latestRef)}`);
              },
              onError: (err: any) => {
                console.error("[HITPAY_DROPIN] error:", err);
                showToast({
                  type: "error",
                  title: "Payment Error",
                  message: "The popup could not load. You can use 'Open HitPay checkout directly' below.",
                });
              },
            },
          );
          pollContextRef.current = {
            mode: "dropin",
            startedAt: Date.now(),
            returnedAt: null,
            wasHidden: false,
            bfcacheBack: false,
            providerLabel: "HitPay",
          };
          window.HitPay.toggle({ paymentRequest: res.paymentRequestId });
          setQrPolling(true);
          return;
        }
      }

      if (res.checkoutUrl) {
        window.location.href = res.checkoutUrl;
      } else {
        throw new Error("HitPay did not return a checkout URL or QR code");
      }
    } catch (err: any) {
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
            message: isCartBooking ? `${response.data.totalBookings} bookings created successfully` : "Your booking has been confirmed",
          });
          if (isCartBooking) {
            router.push(`/booking/cart-confirmation?bookings=${response.data.bookingIds.join(",")}`);
          } else {
            router.push(`/booking/confirmation/${response.data.bookingIds[0]}`);
          }
        }
      } else {
        throw new Error(response.error || "Failed to create booking after payment");
      }
    } catch {
      setConfirmingBooking(false);
      showToast({
        type: "error",
        title: "Booking Error",
        message: "Payment succeeded but booking confirmation is delayed. Please contact support.",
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
        <div className="max-w-xl mx-auto bg-white border border-red-200 rounded-2xl shadow-sm p-8 text-center">
          <h2 className="text-xl font-bold text-red-700 mb-2">Payment Error</h2>
          <p className="text-gray-600 mb-5 text-sm">{error}</p>
          <button onClick={() => router.back()} className="px-6 py-2.5 bg-primary_green text-white rounded-xl font-semibold hover:bg-primary_green/90">
            Go Back
          </button>
        </div>
      </div>
    );
  }

  if (loading || !bookingData) {
    return (
      <div className="min-h-screen bg-neutral-50 pt-24 pb-16 px-4 text-center">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-emerald-600 mx-auto mb-4" />
        <p className="text-gray-600 text-sm">Preparing secure checkout...</p>
      </div>
    );
  }

  const displaySubtotal = serverBreakdown?.subtotal ?? 0;
  const displayFee = serverBreakdown?.bankCharge ?? 0;
  const displayTotal = serverBreakdown?.total ?? parseFloat(searchParams.get("amount") || "0");

  const qrIsImage = Boolean(qrData?.qrCode && (qrData.qrCode.startsWith("data:image") || (qrData.qrImageMime && qrData.qrImageMime.startsWith("image/")) || /\.(png|jpe?g|svg|webp)(\?|$)/i.test(qrData.qrCode)));
  const qrImageSrc = qrData?.qrCode ? (qrData.qrCode.startsWith("data:image") ? qrData.qrCode : qrData.qrImageMime?.startsWith("image/") ? `data:${qrData.qrImageMime};base64,${qrData.qrCode}` : qrData.qrCode) : "";
  const qrIsMockUrl = Boolean(qrData?.qrCode && qrData.qrCode.startsWith("http"));
  const qrDisplayUrl = qrIsImage ? qrImageSrc : qrData?.qrCode ? `https://api.qrserver.com/v1/create-qr-code/?size=520x520&data=${encodeURIComponent(qrData.qrCode)}` : "";

  const qrLabel = qrData?.paymentType === "paynow_online" ? "PayNow QR" : qrData?.paymentType === "upi_qr" ? "UPI QR" : "DuitNow QR";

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

  const formattedCountdown = qrCountdown !== null ? `${String(Math.floor(qrCountdown / 60)).padStart(2, "0")}:${String(qrCountdown % 60).padStart(2, "0")}` : null;

  const formattedDate = (() => {
    try {
      return bookingData?.date ? format(new Date(bookingData.date), "d MMM yyyy") : "";
    } catch {
      return "";
    }
  })();

  const selectedMethodObj = hitpayMethods.find((m) => m.code === selectedHitPayMethod);

  return (
    <div className="min-h-screen bg-gradient-to-b from-emerald-50/40 via-neutral-50 to-neutral-100 pt-24 pb-16 px-4">
      {confirmingBooking && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl p-8 max-w-md w-full shadow-2xl text-center">
            <div className="animate-spin rounded-full h-14 w-14 border-b-4 border-emerald-600 mx-auto mb-4" />
            <h3 className="text-xl font-bold text-gray-900 mb-2">Payment Successful!</h3>
            <p className="text-sm text-gray-600">Confirming your booking and sending your confirmation email...</p>
          </div>
        </div>
      )}

      {redirectingProvider && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl p-8 max-w-md w-full shadow-2xl text-center">
            <div className="animate-spin rounded-full h-14 w-14 border-b-4 border-emerald-600 mx-auto mb-4" />
            <h3 className="text-xl font-bold text-gray-900 mb-2">
              Authorizing with {redirectingProvider}...
            </h3>
            <p className="text-sm text-gray-600 mb-5">
              Complete your payment in {redirectingProvider}. This page will automatically redirect once webhook confirmation arrives.
            </p>
            <div className="flex flex-col gap-2.5">
              {hitpayRef && (
                <button
                  type="button"
                  onClick={() => router.push(`/payment/hitpay-status?ref=${encodeURIComponent(hitpayRef)}`)}
                  className="w-full py-2.5 px-4 rounded-xl bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 transition-colors"
                >
                  Check Payment Status Now
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setRedirectingProvider("");
                  setQrPolling(false);
                  setPaymentNotice({
                    type: "warning",
                    title: "Payment Cancelled",
                    message: "You stopped waiting for payment confirmation. You can retry or pick another method below.",
                  });
                }}
                className="w-full py-2 px-4 rounded-xl border border-gray-200 text-gray-600 text-xs font-medium hover:bg-gray-50 transition-colors"
              >
                Cancel &amp; Choose Another Method
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="max-w-5xl mx-auto">
        {/* Top Back Link & Security Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
          <button onClick={() => router.back()} className="inline-flex items-center gap-2 text-sm font-medium text-gray-600 hover:text-gray-900 transition-colors">
            <FiArrowLeft /> Back to Guest Details
          </button>
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white text-xs font-semibold text-emerald-700 border border-emerald-200 shadow-sm">
            <FiLock size={13} /> 256-bit Encrypted Checkout
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* LEFT COLUMN: Payment Gateway & Methods */}
          <div className="lg:col-span-7 space-y-5">
            <div className="bg-white border border-neutral-200/80 shadow-sm rounded-3xl p-6 sm:p-7">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
                <div>
                  <h1 className="text-2xl font-bold text-gray-900 tracking-tight">Choose Payment Method</h1>
                  <p className="text-sm text-gray-500 mt-0.5">Pay securely with instant booking confirmation</p>
                </div>
                {gateway === "hitpay" && hitpayEnv === "sandbox" && <span className="text-[11px] font-bold px-3 py-1 rounded-full bg-amber-100 text-amber-800 border border-amber-300">Sandbox ({hitpayCurrency})</span>}
              </div>

              {paymentNotice && (
                <div
                  className={`mb-5 rounded-2xl border p-4 text-sm ${
                    paymentNotice.type === "error"
                      ? "bg-red-50 border-red-200 text-red-900"
                      : "bg-amber-50 border-amber-200 text-amber-900"
                  }`}
                >
                  <p className="font-bold">{paymentNotice.title}</p>
                  <p className="text-xs mt-1 leading-relaxed opacity-90">{paymentNotice.message}</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {hitpayRef && (
                      <button
                        type="button"
                        onClick={() =>
                          router.push(`/payment/hitpay-status?ref=${encodeURIComponent(hitpayRef)}`)
                        }
                        className="px-3 py-1.5 rounded-lg bg-white border border-current/20 text-xs font-semibold hover:bg-black/5"
                      >
                        Check Status
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setPaymentNotice(null)}
                      className="px-3 py-1.5 rounded-lg bg-white/70 text-xs font-medium hover:bg-white"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              )}

              {/* Gateway Tabs (Stripe temporarily hidden unless NEXT_PUBLIC_ENABLE_STRIPE=true) */}
              {stripeEnabled && (
                <div className="grid grid-cols-2 gap-3 p-1.5 bg-neutral-100 rounded-2xl mb-6">
                  <button
                    type="button"
                    onClick={() => {
                      setGateway("hitpay");
                      setQrData(null);
                    }}
                    className={`p-3 rounded-xl text-left transition-all ${gateway === "hitpay" ? "bg-white shadow-sm ring-1 ring-emerald-500/30" : "hover:bg-white/60"}`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-sm text-gray-900">HitPay Malaysia</span>
                      {gateway === "hitpay" && <FiCheckCircle className="text-emerald-600 flex-shrink-0" size={16} />}
                    </div>
                    <p className="text-[11px] text-gray-500 mt-0.5">FPX, DuitNow QR &amp; eWallets</p>
                  </button>

                  <button type="button" onClick={() => setGateway("stripe")} className={`p-3 rounded-xl text-left transition-all ${gateway === "stripe" ? "bg-white shadow-sm ring-1 ring-blue-500/30" : "hover:bg-white/60"}`}>
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-sm text-gray-900 flex items-center gap-1.5">
                        <FiCreditCard size={14} /> Stripe
                      </span>
                      {gateway === "stripe" && <FiCheckCircle className="text-blue-600 flex-shrink-0" size={16} />}
                    </div>
                    <p className="text-[11px] text-gray-500 mt-0.5">International Cards &amp; Apple Pay</p>
                  </button>
                </div>
              )}

              {/* HITPAY PANEL */}
              {gateway === "hitpay" && (
                <div className="space-y-5">
                  {!hitpayEnabled && <div className="bg-amber-50 border border-amber-200 text-amber-800 rounded-xl p-4 text-sm">HitPay is not configured on the server yet. Please use Stripe.</div>}

                  {qrData?.qrCode ? (
                    <div className="border-2 border-emerald-200 bg-gradient-to-b from-white to-emerald-50/40 rounded-2xl overflow-hidden">
                      {/* Brand Header Strip */}
                      <div className={`px-5 py-3 flex items-center justify-between text-white ${qrData.paymentType === "paynow_online" ? "bg-[#7A2083]" : qrData.paymentType === "upi_qr" ? "bg-slate-800" : "bg-[#ED2E67]"}`}>
                        <div className="flex items-center gap-2.5">
                          <PaymentMethodLogo code={qrData.paymentType || "duitnow"} className="w-10 h-7 bg-white/15 border-white/30" />
                          <div>
                            <p className="font-bold text-sm leading-tight">{qrLabel}</p>
                            <p className="text-[11px] text-white/85">RM {displayTotal.toFixed(2)}</p>
                          </div>
                        </div>
                        {formattedCountdown && (
                          <span className="inline-flex items-center gap-1.5 text-xs font-bold bg-black/20 px-2.5 py-1 rounded-full">
                            <FiClock size={12} /> {formattedCountdown}
                          </span>
                        )}
                      </div>

                      <div className="p-6 text-center space-y-4">
                        {/* Prominent Warning Against Regular Camera App */}
                        <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 font-medium">
                          <FiSmartphone className="flex-shrink-0 text-amber-600" />
                          <span>
                            Scan inside your <strong>Banking App or eWallet</strong> (MAE, CIMB, TNG, GrabPay) — <strong>not</strong> your phone camera.
                          </span>
                        </div>

                        <div className="inline-block bg-white p-3.5 rounded-2xl border-2 border-neutral-200 shadow-md">{qrIsImage ? <img src={qrImageSrc} alt={`${qrLabel} Code`} className="mx-auto w-56 h-56 object-contain" /> : <img src={`https://api.qrserver.com/v1/create-qr-code/?size=260x260&data=${encodeURIComponent(qrData.qrCode)}`} alt={`${qrLabel} Code`} className="mx-auto w-56 h-56" />}</div>

                        <div className="text-xs text-gray-500 font-mono">
                          Ref: <span className="font-semibold text-gray-800">{hitpayRef}</span>
                        </div>

                        {qrIsMockUrl && qrData.qrCode && (
                          <div>
                            <a href={qrData.qrCode} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold shadow-sm">
                              Simulate Sandbox Payment <FiExternalLink />
                            </a>
                          </div>
                        )}

                        <p className="text-xs text-emerald-700 font-medium flex items-center justify-center gap-2">
                          <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                          {qrPolling ? "Listening for instant bank confirmation..." : "Checking payment status..."}
                        </p>

                        <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                          <button type="button" onClick={handleDownloadQr} className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-emerald-600 text-emerald-700 bg-white hover:bg-emerald-50 text-sm font-semibold transition-colors">
                            <FiDownload /> Download QR
                          </button>
                          <button type="button" onClick={() => router.push(`/payment/hitpay-status?ref=${encodeURIComponent(hitpayRef)}`)} className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold transition-colors">
                            Check Payment Status
                          </button>
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            setQrData(null);
                            setQrPolling(false);
                          }}
                          className="text-xs text-gray-500 hover:text-gray-800 underline"
                        >
                          Switch payment method
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="space-y-2.5">
                        {hitpayMethods.map((m) => {
                          const active = selectedHitPayMethod === m.code;
                          return (
                            <button key={m.code} type="button" onClick={() => setSelectedHitPayMethod(m.code)} className={`w-full p-3.5 rounded-2xl border-2 text-left transition-all flex items-center gap-3.5 ${active ? "border-emerald-600 bg-emerald-50/60 shadow-sm" : "border-neutral-200 hover:border-neutral-300 bg-white"}`}>
                              <PaymentMethodLogo code={m.code} className="w-12 h-9" />
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-bold text-sm text-gray-900">{m.label}</span>
                                  {m.supportsEmbeddedQr && <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700">Instant QR</span>}
                                </div>
                                <p className="text-xs text-gray-500 mt-0.5 truncate">{m.description}</p>
                              </div>
                              <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center flex-shrink-0 transition-colors ${active ? "border-emerald-600 bg-emerald-600" : "border-neutral-300"}`}>{active && <span className="w-2 h-2 rounded-full bg-white" />}</div>
                            </button>
                          );
                        })}
                      </div>

                      <button type="button" disabled={hitpayCreating || !hitpayEnabled || !selectedHitPayMethod} onClick={handleHitPayCheckout} className="w-full py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-gray-300 disabled:cursor-not-allowed text-white font-bold text-base shadow-sm transition-all flex items-center justify-center gap-2">
                        <FiLock size={15} />
                        {hitpayCreating ? "Preparing HitPay..." : `Pay RM ${displayTotal.toFixed(2)}${selectedMethodObj ? ` via ${selectedMethodObj.shortLabel}` : ""}`}
                      </button>

                      {hitpayRef && (
                        <div className="rounded-xl bg-neutral-50 border border-neutral-200 p-3 text-center text-xs text-gray-600 flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
                          <span>
                            Ref: <span className="font-mono font-semibold">{hitpayRef}</span>
                          </span>
                          <button type="button" onClick={() => router.push(`/payment/hitpay-status?ref=${encodeURIComponent(hitpayRef)}`)} className="underline text-emerald-700 font-semibold">
                            Check payment status
                          </button>
                          {hitpayCheckoutUrl && (
                            <a href={hitpayCheckoutUrl} className="underline text-blue-700 font-semibold inline-flex items-center gap-1">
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
                    <div className="py-12 text-center">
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
                          variables: { colorPrimary: "#059669" },
                        },
                      }}
                    >
                      <CheckoutForm onSuccess={handlePaymentSuccess} onError={handlePaymentError} isCartBooking={isCartBooking} confirmingBooking={confirmingBooking} />
                    </Elements>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* RIGHT COLUMN: Sticky Booking & Price Summary */}
          <aside className="lg:col-span-5 lg:sticky lg:top-24 space-y-4">
            <div className="bg-white border border-neutral-200/80 shadow-sm rounded-3xl overflow-hidden">
              {!isCartBooking && bookingData?.image && (
                <div className="relative h-40 w-full bg-neutral-200">
                  <img src={bookingData.image} alt={bookingData.title || "Tour"} className="w-full h-full object-cover" />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-black/15 to-transparent" />
                  <div className="absolute bottom-3 left-4 right-4 text-white">
                    <p className="text-[10px] uppercase tracking-widest text-white/80 font-semibold">{bookingData.packageType || "Tour"} Summary</p>
                    <h3 className="font-bold text-base leading-snug line-clamp-2">{bookingData.title}</h3>
                  </div>
                </div>
              )}

              <div className="p-6 space-y-4">
                {!bookingData?.image && <h3 className="font-bold text-lg text-gray-900">{isCartBooking ? "Cart Summary" : bookingData?.title || "Booking Summary"}</h3>}

                {!isCartBooking && (
                  <div className="space-y-2.5 text-sm text-gray-600 pb-4 border-b border-neutral-100">
                    {formattedDate && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-gray-500">
                          <FiCalendar size={14} /> Date &amp; Time
                        </span>
                        <span className="font-semibold text-gray-900 text-right">
                          {formattedDate} {bookingData.time ? `• ${bookingData.time}` : ""}
                        </span>
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-gray-500">
                        <FiUsers size={14} /> Guests
                      </span>
                      <span className="font-semibold text-gray-900">{bookingData.isVehicleBooking ? "Private Vehicle" : `${bookingData.adults || 0} Adult${(bookingData.adults || 0) === 1 ? "" : "s"}${bookingData.children ? `, ${bookingData.children} Child${bookingData.children === 1 ? "" : "ren"}` : ""}`}</span>
                    </div>
                  </div>
                )}

                <div className="space-y-2 text-sm">
                  <div className="flex justify-between text-gray-600">
                    <span>Subtotal</span>
                    <span className="font-medium text-gray-900">RM {displaySubtotal.toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between text-gray-600">
                    <span>Bank Processing Fee (3%)</span>
                    <span className="font-medium text-gray-900">RM {displayFee.toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between items-baseline pt-3 border-t border-dashed border-neutral-200">
                    <span className="font-bold text-gray-900">Total Payable</span>
                    <span className="text-2xl font-extrabold text-emerald-700">RM {displayTotal.toFixed(2)}</span>
                  </div>
                </div>

                <div className="rounded-2xl bg-emerald-50/70 border border-emerald-100 p-3.5 text-xs text-emerald-900 flex items-start gap-2.5">
                  <FiShield className="text-emerald-600 mt-0.5 flex-shrink-0" size={16} />
                  <span>Your booking is confirmed automatically once payment is succesfull and e-ticket is emailed immediately after payment succeeds.</span>
                </div>
              </div>
            </div>
          </aside>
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
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-emerald-600 mx-auto mb-4" />
          <p className="text-gray-600 text-sm">Preparing secure checkout...</p>
        </div>
      }
    >
      <PaymentPageContent />
    </Suspense>
  );
}
