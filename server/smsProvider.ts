import type { OtpChallengePurpose, OtpDeliveryStatus } from '../packages/types';

/**
 * VDA Connect — SMS OTP Provider Adapter (Server Only)
 *
 * IMPORTANT: Never fakes live SMS delivery when no SMS gateway is configured.
 * Production deployments in India require a TRAI DLT-registered SMS provider
 * (e.g., MSG91, Twilio, or AWS SNS) configured strictly via server-side env vars.
 */

export interface SmsOtpDispatchRequest {
  schoolId: string;
  mobileE164: string;
  otpCode: string;
  purpose: OtpChallengePurpose;
  expiresInMinutes: number;
}

export interface SmsOtpDispatchResult {
  status: OtpDeliveryStatus;
  providerName: string;
  providerMessageId?: string;
  reason?: string;
}

export interface SmsOtpProvider {
  readonly isConfigured: boolean;
  readonly providerName: string;
  sendOtp(request: SmsOtpDispatchRequest): Promise<SmsOtpDispatchResult>;
}

/**
 * Default runtime adapter inspecting server-side environment variables.
 * Reports `provider_not_configured` honestly until real provider credentials
 * and provider SDK/HTTP integration are wired and verified.
 */
export function createEnvSmsProvider(): SmsOtpProvider {
  const provider = (process.env.SMS_PROVIDER || '').trim().toLowerCase();
  const apiKey = (process.env.SMS_API_KEY || '').trim();
  const senderId = (process.env.SMS_SENDER_ID || '').trim();

  if (!provider || !apiKey) {
    return {
      isConfigured: false,
      providerName: 'unconfigured',
      async sendOtp(): Promise<SmsOtpDispatchResult> {
        return {
          status: 'provider_not_configured',
          providerName: 'unconfigured',
          reason:
            'No live SMS OTP provider is configured on this server. Set SMS_PROVIDER, SMS_API_KEY, SMS_SENDER_ID, and SMS_DLT_TEMPLATE_ID in server secrets to enable real OTP delivery.',
        };
      },
    };
  }

  // Provider credentials exist, but live HTTP gateway adapter is intentionally
  // deferred until authorized school credentials & DLT template approval are provided.
  const hasSender = Boolean(senderId);
  return {
    isConfigured: false,
    providerName: provider,
    async sendOtp(): Promise<SmsOtpDispatchResult> {
      return {
        status: 'provider_not_configured',
        providerName: provider,
        reason: hasSender
          ? `SMS provider "${provider}" credentials detected, but the live DLT gateway transport has not been verified for this deployment.`
          : `SMS provider "${provider}" is missing SMS_SENDER_ID / DLT template configuration.`,
      };
    },
  };
}
