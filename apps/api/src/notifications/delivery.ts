import nodemailer from 'nodemailer';
import * as webPush from 'web-push';
import type { ApiConfig } from '../env.js';
import type { PushSubscription } from './models.js';
import { allowedPushEndpoint } from './subscriptions.js';

const pushLifetime = 24 * 60 * 60;

export function createNotificationDelivery(config: ApiConfig) {
  const smtp = config.SMTP_URL && new URL(config.SMTP_URL);
  const from = config.SMTP_FROM;
  const secure = smtp && smtp.protocol === 'smtps:';
  const transport = smtp && from ? nodemailer.createTransport({
    host: smtp.hostname,
    port: smtp.port ? Number(smtp.port) : secure ? 465 : 587,
    secure: Boolean(secure),
    auth: smtp.username ? { user: decodeURIComponent(smtp.username), pass: decodeURIComponent(smtp.password) } : undefined,
    connectionTimeout: 5_000,
    greetingTimeout: 5_000,
    socketTimeout: 10_000,
    requireTLS: config.NODE_ENV === 'production' && !secure,
    disableFileAccess: true,
    disableUrlAccess: true,
  }) : undefined;

  const { VAPID_SUBJECT: subject, VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey } = config;
  const vapidDetails = subject && publicKey && privateKey ? { subject, publicKey, privateKey } : undefined;
  return {
    email: transport && from ? async (to: string, portal: URL, messageId: string) => {
      await transport.sendMail({
        from, to,
        subject: 'New Instiora notification',
        text: `You have a new notification. Open your Instiora portal to read it.\n\n${new URL('notifications', portal).href}`,
        messageId: `<instiora-${messageId}@${portal.hostname}>`,
      });
    } : undefined,
    push: vapidDetails ? async ({ endpoint, keys }: PushSubscription, tag: string) => {
      if (!allowedPushEndpoint(endpoint)) return 'expired';
      try {
        await webPush.sendNotification({ endpoint, keys }, JSON.stringify({ tag }), {
          TTL: pushLifetime, timeout: 10_000, vapidDetails,
        });
        return 'sent';
      } catch (error) {
        if (error instanceof webPush.WebPushError && (error.statusCode === 404 || error.statusCode === 410)) return 'expired';
        throw error;
      }
    } : undefined,
    close() { transport?.close(); },
  };
}
