// Firma y verificación RSA-2048 (solo servidor) para licencias offline de Precios al Día LAN.
//
// Contrato exacto con `precios al dia lan/desktop/server/lanDb.mjs` (`applyOfflineLicenseToken`):
//   - Formato del token: `base64(JSON.stringify(payload)).base64(RSA-SHA256-signature)`
//   - Algoritmo: RSASSA-PKCS1-v1_5 con SHA-256 sobre el string UTF-8 del payload JSON.

import crypto from "node:crypto";
import type { LanLicensePayload } from "./lan-model";

export * from "./lan-model";

/**
 * Lee y normaliza la clave privada PEM desde una variable de entorno.
 * Acepta PEM crudo, PEM con `\n` escapados (típico en .env / Vercel) o PEM en base64.
 */
export function normalizePrivateKeyPem(raw: string | undefined | null): string | null {
  if (!raw || typeof raw !== "string") return null;
  let cleaned = raw.trim();
  if (!cleaned) return null;

  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }

  if (cleaned.includes("\\n")) {
    cleaned = cleaned.replace(/\\n/g, "\n");
  }

  if (!cleaned.includes("BEGIN") && /^[A-Za-z0-9+/=\s]+$/.test(cleaned)) {
    try {
      const decoded = Buffer.from(cleaned.replace(/\s+/g, ""), "base64").toString("utf8").trim();
      if (decoded.includes("BEGIN") && decoded.includes("PRIVATE KEY")) {
        cleaned = decoded;
      }
    } catch {
      // Dejar que la validación de abajo lo rechace
    }
  }

  if (!cleaned.includes("BEGIN") || !cleaned.includes("PRIVATE KEY")) {
    return null;
  }
  return cleaned;
}

/** Devuelve la clave privada RSA configurada en el servidor, o null si falta. */
export function getLanPrivateKeyPem(): string | null {
  return normalizePrivateKeyPem(process.env.LAN_LICENSE_PRIVATE_KEY_PEM);
}

/** Huella corta SHA-256 de la clave pública derivada de la clave privada (para diagnóstico en UI). */
export function getPublicKeyFingerprint(privateKeyPem: string): string {
  const pubKey = crypto.createPublicKey(privateKeyPem);
  const der = pubKey.export({ type: "spki", format: "der" });
  return crypto.createHash("sha256").update(der).digest("hex").slice(0, 16).toUpperCase();
}

/** Firma un payload LAN con RSA-SHA256 en el formato exacto de `applyOfflineLicenseToken`. */
export function signLanLicenseToken(payload: LanLicensePayload, privateKeyPem: string): string {
  const payloadStr = JSON.stringify(payload);
  const payloadB64 = Buffer.from(payloadStr, "utf8").toString("base64");
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(payloadStr, "utf8");
  signer.end();
  const sigB64 = signer.sign(privateKeyPem, "base64");
  return `${payloadB64}.${sigB64}`;
}

/** Verifica un token firmado LAN contra una clave pública PEM o JWK. */
export function verifyLanLicenseToken(
  token: string,
  publicKey: string | crypto.webcrypto.JsonWebKey
): { valid: boolean; payload: LanLicensePayload | null } {
  if (typeof token !== "string" || !token.includes(".")) {
    return { valid: false, payload: null };
  }
  const parts = token.trim().split(".");
  if (parts.length !== 2) return { valid: false, payload: null };

  try {
    const payloadStr = Buffer.from(parts[0], "base64").toString("utf8");
    const signatureBuf = Buffer.from(parts[1], "base64");
    const keyObj =
      typeof publicKey === "string"
        ? crypto.createPublicKey(publicKey)
        : crypto.createPublicKey({ key: publicKey, format: "jwk" });
    const valid = crypto.verify("RSA-SHA256", Buffer.from(payloadStr, "utf8"), keyObj, signatureBuf);
    if (!valid) return { valid: false, payload: null };
    return { valid: true, payload: JSON.parse(payloadStr) as LanLicensePayload };
  } catch {
    return { valid: false, payload: null };
  }
}
