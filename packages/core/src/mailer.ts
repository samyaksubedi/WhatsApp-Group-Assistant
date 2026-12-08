import nodemailer from "nodemailer";
import type { Config } from "./config.ts";

export type Mailer = (to: string, subject: string, text: string) => Promise<void>;

/** Returns null when email isn't configured. */
export function createMailer(cfg: Config): Mailer | null {
  const from = cfg.MAIL_FROM ?? cfg.SMTP_USER;
  if (!cfg.SMTP_HOST || !from) return null;
  const transport = nodemailer.createTransport({
    host: cfg.SMTP_HOST, port: cfg.SMTP_PORT, secure: cfg.SMTP_PORT === 465,
    requireTLS: Boolean(cfg.SMTP_USER) && cfg.SMTP_PORT !== 465, // never send a password in the clear
    ...(cfg.SMTP_USER ? { auth: { user: cfg.SMTP_USER, pass: cfg.SMTP_PASSWORD ?? "" } } : {}),
  });
  return async (to, subject, text) => { await transport.sendMail({ from, to, subject, text }); };
}
