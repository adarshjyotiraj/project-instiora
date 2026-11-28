import nodemailer from 'nodemailer';
import type { ApiConfig } from '../env.js';

interface InviteMessage {
  to: string;
  url: string;
  expiresAt: Date;
}

export interface IdentityInviteDelivery {
  email?(message: InviteMessage): Promise<void>;
  sms?(message: InviteMessage): Promise<void>;
}

export function createIdentityInviteDelivery(config: ApiConfig): IdentityInviteDelivery {
  const delivery: IdentityInviteDelivery = {};
  const { SMTP_URL, SMTP_FROM, TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER } = config;
  if (SMTP_URL && SMTP_FROM) {
    const smtp = new URL(SMTP_URL);
    const secure = smtp.protocol === 'smtps:';
    const transport = nodemailer.createTransport({
      host: smtp.hostname,
      port: smtp.port ? Number(smtp.port) : secure ? 465 : 587,
      secure,
      auth: smtp.username ? { user: decodeURIComponent(smtp.username), pass: decodeURIComponent(smtp.password) } : undefined,
      connectionTimeout: 5_000,
      greetingTimeout: 5_000,
      socketTimeout: 10_000,
      requireTLS: config.NODE_ENV === 'production' && !secure,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    delivery.email = async ({ to, url, expiresAt }) => {
      const receipt = await transport.sendMail({
        from: SMTP_FROM, to, subject: 'Your Instiora sign-in invitation',
        text: `Open this one-time link to connect your Instiora account:\n\n${url}\n\nExpires ${expiresAt.toISOString()}.`,
      });
      if (receipt.accepted.length === 0) throw new Error('Invite email was rejected');
    };
  }

  if (TWILIO_ACCOUNT_SID && TWILIO_AUTH_TOKEN && TWILIO_FROM_NUMBER) {
    const uri = `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_ACCOUNT_SID}/Messages.json`;
    const authorization = `Basic ${Buffer.from(`${TWILIO_ACCOUNT_SID}:${TWILIO_AUTH_TOKEN}`).toString('base64')}`;
    delivery.sms = async ({ to, url }) => {
      const response = await fetch(uri, {
        method: 'POST', headers: { authorization }, redirect: 'error', signal: AbortSignal.timeout(10_000),
        body: new URLSearchParams({ From: TWILIO_FROM_NUMBER, To: to, Body: `Your one-time Instiora sign-in invitation: ${url}` }),
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error('Invite SMS was rejected');
    };
  }
  return delivery;
}
