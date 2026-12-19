import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ADDITIONAL_DATA = Buffer.from("northstar-pos:smtp-settings:v1");

function getEncryptionKey(): Buffer {
  const encoded = process.env.SMTP_SETTINGS_ENCRYPTION_KEY?.trim() ?? "";
  if (!/^[A-Za-z0-9+/]{43}=$/.test(encoded)) {
    throw new Error(
      "Set SMTP_SETTINGS_ENCRYPTION_KEY in the POS server environment before saving SMTP credentials.",
    );
  }
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32 || key.toString("base64") !== encoded) {
    throw new Error("SMTP_SETTINGS_ENCRYPTION_KEY must be a base64-encoded 32-byte key.");
  }
  return key;
}

export function hasSmtpSettingsEncryptionKey(): boolean {
  const encoded = process.env.SMTP_SETTINGS_ENCRYPTION_KEY?.trim() ?? "";
  if (!/^[A-Za-z0-9+/]{43}=$/.test(encoded)) return false;
  const key = Buffer.from(encoded, "base64");
  return key.length === 32 && key.toString("base64") === encoded;
}

export function encryptSmtpPassword(password: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getEncryptionKey(), iv);
  cipher.setAAD(ADDITIONAL_DATA);
  const encrypted = Buffer.concat([
    cipher.update(password, "utf8"),
    cipher.final(),
  ]);
  return [
    "v1",
    iv.toString("base64"),
    cipher.getAuthTag().toString("base64"),
    encrypted.toString("base64"),
  ].join(".");
}

export function decryptSmtpPassword(value: string): string {
  const [version, ivValue, tagValue, encryptedValue, ...extra] = value.split(".");
  if (version !== "v1" || !ivValue || !tagValue || !encryptedValue || extra.length) {
    throw new Error("The saved SMTP password has an invalid encrypted format.");
  }
  const key = getEncryptionKey();
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(ivValue, "base64"),
    );
    decipher.setAAD(ADDITIONAL_DATA);
    decipher.setAuthTag(Buffer.from(tagValue, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(encryptedValue, "base64")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new Error(
      "The saved SMTP password cannot be decrypted. Restore the original SMTP_SETTINGS_ENCRYPTION_KEY or enter the password again.",
    );
  }
}
