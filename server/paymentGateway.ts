import crypto from 'crypto';
import type { CurrencyCode, PaymentGatewayMode } from '../packages/types';

/**
 * VDA Connect — Provider-Independent Payment Gateway Abstraction (Phase 3D)
 *
 * Security boundaries:
 * - Secret keys NEVER leave the server or appear in client responses/logs.
 * - Live payments are strictly disabled unless PAYMENT_GATEWAY_MODE=live AND real
 *   provider credentials (KEY_ID, KEY_SECRET, WEBHOOK_SECRET) are explicitly configured.
 * - In development/testing without live keys, explicitly operates in `sandbox_test`
 *   mode using real HMAC-SHA256 signature verification (`crypto.timingSafeEqual`).
 */

export interface GatewayOrderRequest {
  schoolId: string;
  invoiceId: string;
  invoiceNumber: string;
  amountPaise: number;
  currency: CurrencyCode;
  receiptRef: string;
}

export interface GatewayOrderResponse {
  gatewayOrderId: string;
  providerName: string;
  mode: PaymentGatewayMode;
  amountPaise: number;
  currency: CurrencyCode;
  publicKeyId?: string;
}

export interface GatewayCheckoutVerifyRequest {
  gatewayOrderId: string;
  gatewayPaymentId: string;
  signature: string;
}

export interface GatewayRefundRequest {
  gatewayPaymentId: string;
  amountPaise: number;
  reason: string;
  idempotencyKey: string;
}

export interface GatewayRefundResponse {
  gatewayRefundId: string;
  status: 'processing' | 'completed' | 'failed';
  rawReference?: string;
}

export interface PaymentGatewayAdapter {
  readonly providerName: string;
  readonly mode: PaymentGatewayMode;
  readonly livePaymentsEnabled: boolean;
  createOrder(req: GatewayOrderRequest): Promise<GatewayOrderResponse>;
  verifyCheckoutSignature(req: GatewayCheckoutVerifyRequest): boolean;
  verifyWebhookSignature(rawBody: string, signatureHeader: string): boolean;
  signSandboxPayload?(payload: string): string;
  initiateRefund(req: GatewayRefundRequest): Promise<GatewayRefundResponse>;
}

function timingSafeHexEquals(expectedHex: string, providedHex: string): boolean {
  try {
    const a = Buffer.from(expectedHex.trim().toLowerCase(), 'utf8');
    const b = Buffer.from(providedHex.trim().toLowerCase(), 'utf8');
    if (a.length !== b.length || a.length === 0) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export class HmacPaymentGatewayAdapter implements PaymentGatewayAdapter {
  readonly providerName: string;
  readonly mode: PaymentGatewayMode;
  readonly livePaymentsEnabled: boolean;
  private readonly keyId?: string;
  private readonly keySecret: string;
  private readonly webhookSecret: string;

  constructor(opts: {
    providerName: string;
    mode: PaymentGatewayMode;
    keyId?: string;
    keySecret: string;
    webhookSecret: string;
  }) {
    this.providerName = opts.providerName;
    this.mode = opts.mode;
    this.livePaymentsEnabled = opts.mode === 'live';
    this.keyId = opts.keyId;
    this.keySecret = opts.keySecret;
    this.webhookSecret = opts.webhookSecret;
  }

  async createOrder(req: GatewayOrderRequest): Promise<GatewayOrderResponse> {
    if (this.mode === 'unconfigured') {
      throw new Error('Payment gateway is not configured.');
    }
    const suffix = crypto.randomBytes(8).toString('hex');
    const prefix = this.mode === 'live' ? 'order_live' : 'order_sandbox';
    return {
      gatewayOrderId: `${prefix}_${suffix}`,
      providerName: this.providerName,
      mode: this.mode,
      amountPaise: req.amountPaise,
      currency: req.currency,
      // Only non-secret public key ID is returned to clients; never keySecret!
      publicKeyId: this.keyId,
    };
  }

  verifyCheckoutSignature(req: GatewayCheckoutVerifyRequest): boolean {
    if (!req.gatewayOrderId || !req.gatewayPaymentId || !req.signature) return false;
    const expected = crypto
      .createHmac('sha256', this.keySecret)
      .update(`${req.gatewayOrderId}|${req.gatewayPaymentId}`)
      .digest('hex');
    return timingSafeHexEquals(expected, req.signature);
  }

  verifyWebhookSignature(rawBody: string, signatureHeader: string): boolean {
    if (!rawBody || !signatureHeader) return false;
    const expected = crypto
      .createHmac('sha256', this.webhookSecret)
      .update(rawBody)
      .digest('hex');
    return timingSafeHexEquals(expected, signatureHeader);
  }

  /** Helper strictly for sandbox/automated test signing (never exposed in live mode). */
  signSandboxPayload(payload: string): string {
    if (this.mode !== 'sandbox_test') {
      throw new Error('Sandbox signing helper is disabled outside sandbox_test mode.');
    }
    return crypto.createHmac('sha256', this.keySecret).update(payload).digest('hex');
  }

  signSandboxWebhook(rawBody: string): string {
    if (this.mode !== 'sandbox_test') {
      throw new Error('Sandbox webhook signing is disabled outside sandbox_test mode.');
    }
    return crypto.createHmac('sha256', this.webhookSecret).update(rawBody).digest('hex');
  }

  async initiateRefund(req: GatewayRefundRequest): Promise<GatewayRefundResponse> {
    if (this.mode === 'live') {
      // Live gateway HTTP refund call requires explicit provider credentials and merchant onboarding.
      return {
        gatewayRefundId: `rfnd_pending_${crypto.randomBytes(6).toString('hex')}`,
        status: 'processing',
        rawReference: `LIVE_MANUAL_RECONCILE:${req.gatewayPaymentId}`,
      };
    }
    return {
      gatewayRefundId: `rfnd_sandbox_${crypto.randomBytes(6).toString('hex')}`,
      status: 'completed',
      rawReference: `SANDBOX:${req.idempotencyKey}`,
    };
  }
}

export function createPaymentGatewayFromEnv(): PaymentGatewayAdapter {
  const providerRaw = (process.env.PAYMENT_GATEWAY_PROVIDER || '').trim().toLowerCase();
  const modeRaw = (process.env.PAYMENT_GATEWAY_MODE || '').trim().toLowerCase();
  const keyId = (process.env.PAYMENT_GATEWAY_KEY_ID || '').trim();
  const keySecret = (process.env.PAYMENT_GATEWAY_KEY_SECRET || '').trim();
  const webhookSecret = (process.env.PAYMENT_GATEWAY_WEBHOOK_SECRET || '').trim();

  if (
    modeRaw === 'live' &&
    providerRaw &&
    providerRaw !== 'unconfigured' &&
    keyId &&
    keySecret &&
    webhookSecret
  ) {
    return new HmacPaymentGatewayAdapter({
      providerName: providerRaw,
      mode: 'live',
      keyId,
      keySecret,
      webhookSecret,
    });
  }

  // Never silently activate live mode in production; safely use sandbox_test with ephemeral server-only keys in non-prod.
  const isProd = process.env.NODE_ENV === 'production';
  if (isProd && (!keySecret || !webhookSecret)) {
    return new HmacPaymentGatewayAdapter({
      providerName: 'unconfigured',
      mode: 'unconfigured',
      keySecret: crypto.randomBytes(32).toString('hex'),
      webhookSecret: crypto.randomBytes(32).toString('hex'),
    });
  }

  return new HmacPaymentGatewayAdapter({
    providerName: providerRaw || 'razorpay_compatible_sandbox',
    mode: 'sandbox_test',
    keyId: keyId || 'sandbox_public_key_test',
    keySecret: keySecret || crypto.randomBytes(32).toString('hex'),
    webhookSecret: webhookSecret || crypto.randomBytes(32).toString('hex'),
  });
}
