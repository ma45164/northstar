import nodemailer from "nodemailer";
import { getPool } from "@/lib/db";
import {
  decryptSmtpPassword,
  encryptSmtpPassword,
  hasSmtpSettingsEncryptionKey,
} from "@/lib/smtp-settings-encryption";

type SendEmailInput = {
  to: string;
  subject: string;
  html: string;
  text: string;
};

type SmtpConfiguration = {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password: string;
  from: string;
  configured: boolean;
};

type StoredSmtpSettings = {
  smtp_host: string;
  smtp_port: number;
  smtp_secure: boolean;
  smtp_user: string;
  smtp_password_encrypted: string;
  smtp_from_email: string;
};

export class SmtpSettingsInputError extends Error {}

export function isValidEmailAddress(value: string): boolean {
  return value.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function isValidSmtpConfiguration(
  host: string,
  port: number,
  user: string,
  password: string,
  from: string,
): boolean {
  return Boolean(
    host &&
    host.length <= 255 &&
    !/[\s\r\n@]/.test(host) &&
    Number.isInteger(port) && port > 0 && port <= 65535 &&
    user &&
    password.trim() &&
    isValidEmailAddress(from),
  );
}

function isSmtpAuthenticationFailure(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const hasAuthCode = "code" in error && error.code === "EAUTH";
  const hasRejectedCredentials = "responseCode" in error && error.responseCode === 535;
  return hasAuthCode || hasRejectedCredentials;
}

export function getEnvironmentSmtpConfiguration(): SmtpConfiguration {
  const host = process.env.SMTP_HOST?.trim() ?? "";
  const portValue = process.env.SMTP_PORT?.trim() ?? "";
  const parsedPort = portValue ? Number(portValue) : 465;
  const portValid = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535;
  const port = portValid ? parsedPort : 465;
  const secureValue = process.env.SMTP_SECURE?.trim().toLowerCase() ?? "";
  const secure = secureValue ? secureValue === "true" : port === 465;
  const user = process.env.SMTP_USER?.trim() ?? "";
  const password = process.env.SMTP_PASSWORD ?? "";
  const from = process.env.SMTP_FROM_EMAIL?.trim() ?? "";
  return {
    host,
    port,
    secure,
    user,
    password,
    from,
    configured: Boolean(
      portValid &&
      isValidSmtpConfiguration(host, port, user, password, from) &&
      (!secureValue || secureValue === "true" || secureValue === "false")
    ),
  };
}

async function getStoredSmtpSettings(): Promise<StoredSmtpSettings | null> {
  const result = await getPool().query<StoredSmtpSettings>(
    `SELECT smtp_host, smtp_port, smtp_secure, smtp_user,
            smtp_password_encrypted, smtp_from_email
     FROM sale_email_settings
     WHERE id = 1`,
  );
  const settings = result.rows[0];
  if (!settings || !settings.smtp_host) return null;
  return settings;
}

export async function getSmtpConfiguration(): Promise<SmtpConfiguration> {
  const stored = await getStoredSmtpSettings();
  if (stored) {
    const password = stored.smtp_password_encrypted
      ? decryptSmtpPassword(stored.smtp_password_encrypted)
      : "";
    return {
      host: stored.smtp_host,
      port: stored.smtp_port,
      secure: stored.smtp_secure,
      user: stored.smtp_user,
      password,
      from: stored.smtp_from_email,
      configured: isValidSmtpConfiguration(
        stored.smtp_host,
        stored.smtp_port,
        stored.smtp_user,
        password,
        stored.smtp_from_email,
      ),
    };
  }
  return getEnvironmentSmtpConfiguration();
}

export async function getSmtpSettingsForAdmin() {
  const stored = await getStoredSmtpSettings();
  if (stored) {
    const keyConfigured = hasSmtpSettingsEncryptionKey();
    let passwordUsable = false;
    let passwordError = "";
    if (stored.smtp_password_encrypted && keyConfigured) {
      try {
        decryptSmtpPassword(stored.smtp_password_encrypted);
        passwordUsable = true;
      } catch (error) {
        passwordError = error instanceof Error ? error.message : "The saved SMTP password cannot be decrypted.";
      }
    }
    return {
      host: stored.smtp_host,
      port: stored.smtp_port,
      secure: stored.smtp_secure,
      user: stored.smtp_user,
      from: stored.smtp_from_email,
      passwordConfigured: Boolean(stored.smtp_password_encrypted),
      passwordError,
      encryptionKeyConfigured: keyConfigured,
      configured: passwordUsable && isValidSmtpConfiguration(
        stored.smtp_host,
        stored.smtp_port,
        stored.smtp_user,
        "configured",
        stored.smtp_from_email,
      ),
    };
  }
  const environment = getEnvironmentSmtpConfiguration();
  return {
    host: environment.host,
    port: environment.port,
    secure: environment.secure,
    user: environment.user,
    from: environment.from,
    passwordConfigured: Boolean(environment.password),
    passwordError: "",
    encryptionKeyConfigured: hasSmtpSettingsEncryptionKey(),
    configured: environment.configured,
  };
}

export async function saveSmtpSettings(input: {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password: string;
  from: string;
}): Promise<void> {
  let savedPassword = "";
  if (!input.password) {
    try {
      savedPassword = (await getSmtpConfiguration()).password;
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("The saved SMTP password")) {
        throw new SmtpSettingsInputError(error.message);
      }
      throw error;
    }
  }
  const password = input.password || savedPassword;
  if (!password) {
    throw new SmtpSettingsInputError("Enter the SMTP password or Gmail App Password before saving SMTP settings.");
  }
  if (!isValidSmtpConfiguration(input.host, input.port, input.user, password, input.from)) {
    throw new SmtpSettingsInputError("Complete all SMTP settings with a valid host, port, username, password, and sender email.");
  }
  const encryptedPassword = encryptSmtpPassword(password);
  await getPool().query(
    `UPDATE sale_email_settings
     SET smtp_host = $1,
         smtp_port = $2,
         smtp_secure = $3,
         smtp_user = $4,
         smtp_password_encrypted = $5,
         smtp_from_email = $6,
         updated_at = now()
     WHERE id = 1`,
    [input.host, input.port, input.secure, input.user, encryptedPassword, input.from],
  );
}

export async function sendEmail(input: SendEmailInput): Promise<void> {
  const { host, port, secure, user, password, from, configured } = await getSmtpConfiguration();
  if (!configured) {
    throw new Error("Email is not configured. Enter and save the SMTP settings in Settings → Email Notifications.");
  }
  if (!isValidEmailAddress(input.to)) {
    throw new Error("Enter a valid recipient email address.");
  }

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass: password },
    requireTLS: !secure,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
  try {
    await transporter.sendMail({
      from,
      to: input.to,
      subject: input.subject,
      html: input.html,
      text: input.text,
    });
  } catch (error) {
    if (isSmtpAuthenticationFailure(error)) {
      throw new Error(
        "SMTP authentication was rejected. Verify the full Gmail username and replace the saved password with a current Google App Password, entered without spaces.",
      );
    }
    throw error;
  }
}

export function escapeEmailHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
  })[character]!);
}
