import { NextResponse } from "next/server";
import {
  getAuthenticatedUser,
  hasCompanyWideReportAccess,
  isSameOriginMutation,
} from "@/lib/auth";
import { getPool } from "@/lib/db";
import {
  getSmtpSettingsForAdmin,
  isValidEmailAddress,
  saveSmtpSettings,
  sendEmail,
  SmtpSettingsInputError,
} from "@/lib/sales-email";
import { hasSmtpSettingsEncryptionKey } from "@/lib/smtp-settings-encryption";
import { renderSmtpTestEmail } from "@/lib/sales-email-templates";

export const runtime = "nodejs";

async function requireOwnerOrAdmin() {
  const user = await getAuthenticatedUser();
  if (!user || !hasCompanyWideReportAccess(user.role)) return null;
  return user;
}

export async function GET() {
  try {
    const user = await requireOwnerOrAdmin();
    if (!user) {
      return NextResponse.json({ error: "Owner or Admin access is required." }, { status: 403 });
    }

    const result = await getPool().query<{ recipient_email: string; enabled: boolean }>(
      "SELECT recipient_email, enabled FROM sale_email_settings WHERE id = 1",
    );
    const mail = await getSmtpSettingsForAdmin();
    return NextResponse.json({
      recipientEmail: result.rows[0]?.recipient_email ?? "",
      enabled: result.rows[0]?.enabled ?? false,
      providerConfigured: mail.configured,
      senderEmail: mail.configured ? mail.from : "",
      smtpHost: mail.host,
      smtpPort: mail.port,
      smtpSecure: mail.secure,
      smtpUser: mail.user,
      smtpFromEmail: mail.from,
      smtpPasswordConfigured: mail.passwordConfigured,
      smtpPasswordError: mail.passwordError,
      smtpEncryptionKeyConfigured: mail.encryptionKeyConfigured,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Could not load sales email settings.", error);
    return NextResponse.json({ error: "Sales email settings are unavailable." }, { status: 503 });
  }
}

export async function PUT(request: Request) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: "Request origin was not accepted." }, { status: 403 });
  }
  try {
    const user = await requireOwnerOrAdmin();
    if (!user) {
      return NextResponse.json({ error: "Owner or Admin access is required." }, { status: 403 });
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Enter valid email notification settings." }, { status: 400 });
    }
    if (
      typeof body !== "object" || body === null || Array.isArray(body) ||
      !("recipientEmail" in body) || typeof body.recipientEmail !== "string" ||
      !("enabled" in body) || typeof body.enabled !== "boolean"
    ) {
      return NextResponse.json({ error: "Enter an admin email and choose whether notifications are enabled." }, { status: 400 });
    }
    const recipientEmail = body.recipientEmail.trim().toLowerCase();
    if ((recipientEmail && !isValidEmailAddress(recipientEmail)) || (body.enabled && !recipientEmail)) {
      return NextResponse.json({ error: "Enter a valid admin email before enabling sale notifications." }, { status: 400 });
    }

    const smtpFieldsProvided = [
      "smtpHost",
      "smtpPort",
      "smtpSecure",
      "smtpUser",
      "smtpPassword",
      "smtpFromEmail",
    ].some((key) => key in body);
    if (smtpFieldsProvided) {
      if (
        !("smtpHost" in body) || typeof body.smtpHost !== "string" ||
        !("smtpPort" in body) || typeof body.smtpPort !== "number" ||
        !("smtpSecure" in body) || typeof body.smtpSecure !== "boolean" ||
        !("smtpUser" in body) || typeof body.smtpUser !== "string" ||
        !("smtpPassword" in body) || typeof body.smtpPassword !== "string" ||
        !("smtpFromEmail" in body) || typeof body.smtpFromEmail !== "string"
      ) {
        return NextResponse.json({ error: "Enter valid SMTP settings." }, { status: 400 });
      }

      const smtpHost = body.smtpHost.trim();
      const smtpUser = body.smtpUser.trim();
      const smtpFromEmail = body.smtpFromEmail.trim().toLowerCase();
      const hasAnySmtpSetting = Boolean(
        smtpHost || smtpUser || smtpFromEmail || body.smtpPassword,
      );
      if (hasAnySmtpSetting) {
        if (
          !smtpHost || smtpHost.length > 255 || /[\s\r\n@]/.test(smtpHost) ||
          !Number.isInteger(body.smtpPort) || body.smtpPort < 1 || body.smtpPort > 65535 ||
          !smtpUser || smtpUser.length > 254 ||
          body.smtpPassword.length > 1024 ||
          !isValidEmailAddress(smtpFromEmail)
        ) {
          return NextResponse.json({ error: "Complete the SMTP host, port, username, password, and valid sender email." }, { status: 400 });
        }
        if (!hasSmtpSettingsEncryptionKey()) {
          return NextResponse.json({
            error: "Set SMTP_SETTINGS_ENCRYPTION_KEY in the POS server's .env.local, then restart it before saving SMTP credentials.",
          }, { status: 400 });
        }
        try {
          await saveSmtpSettings({
            host: smtpHost,
            port: body.smtpPort,
            secure: body.smtpSecure,
            user: smtpUser,
            password: body.smtpPassword,
            from: smtpFromEmail,
          });
        } catch (error) {
          if (error instanceof SmtpSettingsInputError) {
            return NextResponse.json({ error: error.message }, { status: 400 });
          }
          throw error;
        }
      }
    }

    await getPool().query(
      `INSERT INTO sale_email_settings (id, recipient_email, enabled, updated_at)
       VALUES (1, $1, $2, now())
       ON CONFLICT (id) DO UPDATE
       SET recipient_email = EXCLUDED.recipient_email,
           enabled = EXCLUDED.enabled,
           updated_at = now()`,
      [recipientEmail, body.enabled],
    );
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Could not save sales email settings.", error);
    return NextResponse.json({ error: "Sales email settings could not be saved." }, { status: 503 });
  }
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json({ error: "Request origin was not accepted." }, { status: 403 });
  }
  try {
    const user = await requireOwnerOrAdmin();
    if (!user) {
      return NextResponse.json({ error: "Owner or Admin access is required." }, { status: 403 });
    }
    const result = await getPool().query<{ recipient_email: string }>(
      "SELECT recipient_email FROM sale_email_settings WHERE id = 1 AND enabled = true",
    );
    const recipientEmail = result.rows[0]?.recipient_email;
    if (!recipientEmail) {
      return NextResponse.json({ error: "Save and enable sale notifications with an admin email first." }, { status: 400 });
    }

    const content = renderSmtpTestEmail();
    await sendEmail({
      to: recipientEmail,
      subject: "Northstar POS email test",
      ...content,
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Could not send sales email test.", error);
    return NextResponse.json({
      error: error instanceof Error ? error.message : "The test email could not be sent.",
    }, { status: 503 });
  }
}
