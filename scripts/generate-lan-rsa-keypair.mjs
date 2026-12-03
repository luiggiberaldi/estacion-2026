#!/usr/bin/env node
/**
 * Genera un par de claves RSA-2048 para firmar licencias offline de Precios al Día LAN.
 *
 * Uso:
 *   node scripts/generate-lan-rsa-keypair.mjs
 *
 * Salida:
 *   1. LAN_LICENSE_PRIVATE_KEY_PEM → poner en `.env.local` y en Vercel de `estacion-maestra`.
 *   2. DEFAULT_PUBLIC_KEY_JWK      → poner en `precios al dia lan/desktop/server/lanDb.mjs`
 *                                    y `precios al dia lan/src/security/tokenCrypto.js`.
 */

import crypto from "node:crypto";

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
});

const privPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString().trim();
const pubJwk = publicKey.export({ format: "jwk" });
const pubDer = publicKey.export({ type: "spki", format: "der" });
const fingerprint = crypto.createHash("sha256").update(pubDer).digest("hex").slice(0, 16).toUpperCase();

const envLine = `LAN_LICENSE_PRIVATE_KEY_PEM="${privPem.replace(/\r?\n/g, "\\n")}"`;

console.log("=== 1. Variable de entorno para Estación Maestra (.env.local / Vercel) ===\n");
console.log(envLine);
console.log("\n=== 2. Clave pública JWK para Precios al Día LAN (lanDb.mjs + tokenCrypto.js) ===\n");
console.log(
  JSON.stringify(
    {
      kty: pubJwk.kty,
      n: pubJwk.n,
      e: pubJwk.e,
    },
    null,
    2
  )
);
console.log(`\nHuella pública (SHA-256): ${fingerprint}`);
