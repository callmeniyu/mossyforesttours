const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL;

export interface HitPayMethod {
  code: string;
  label: string;
  shortLabel: string;
  description: string;
  supportsEmbeddedQr: boolean;
  railSupportsApiRefund: boolean;
  settlementDays: number;
}

export interface HitPayMethodsResponse {
  success: boolean;
  env: "sandbox" | "production";
  currency: string;
  dropInScriptUrl: string;
  checkoutHost: string;
  enabled: boolean;
  methods: HitPayMethod[];
  error?: string;
}

export interface CreateHitPayRequestInput {
  bookingType: "single" | "cart";
  selectedMethod?: string;
  returnOrigin?: string;
  packageType?: "tour" | "transfer";
  packageId?: string;
  date?: string;
  time?: string;
  adults?: number;
  children?: number;
  pickupLocation?: string;
  isVehicleBooking?: boolean;
  cartId?: string;
  userEmail?: string;
  contactInfo: {
    name: string;
    email: string;
    phone: string;
    whatsapp?: string;
  };
}

export interface CreateHitPayResponse {
  success: boolean;
  env?: "sandbox" | "production";
  referenceNumber?: string;
  paymentRequestId?: string;
  checkoutUrl?: string;
  directLinkUrl?: string | null;
  dropInScriptUrl?: string;
  checkoutHost?: string;
  selectedMethod?: string | null;
  qrCodeData?: {
    qrCode?: string;
    qrCodeExpiry?: string;
    paymentType?: string;
  } | null;
  currency?: string;
  chargedCurrency?: string;
  subtotal?: string;
  bankCharge?: string;
  total?: string;
  subtotalSen?: number;
  bankChargeSen?: number;
  totalSen?: number;
  expiresAt?: string;
  idempotentReplay?: boolean;
  status?: string;
  error?: string;
}

export function generateIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `cht_${crypto.randomUUID()}`;
  }
  return `cht_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
}

export const hitpayApi = {
  async getMethods(): Promise<HitPayMethodsResponse> {
    const res = await fetch(`${API_BASE_URL}/api/payment/hitpay/methods`, {
      cache: "no-store",
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "Failed to load HitPay payment methods");
    }
    return data;
  },

  async createPaymentRequest(
    payload: CreateHitPayRequestInput,
    idempotencyKey: string
  ): Promise<CreateHitPayResponse> {
    const res = await fetch(`${API_BASE_URL}/api/payment/hitpay/payment-requests`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok && !data.referenceNumber) {
      throw new Error(data.error || "Failed to create HitPay payment request");
    }
    return data;
  },

  async getStatus(referenceNumber: string, sync = false): Promise<any> {
    const res = await fetch(
      `${API_BASE_URL}/api/payment/hitpay/status/${encodeURIComponent(referenceNumber)}${sync ? "?sync=true" : ""}`,
      { cache: "no-store" }
    );
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "Failed to check payment status");
    }
    return data;
  },
};
