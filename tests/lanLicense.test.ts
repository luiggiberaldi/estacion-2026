import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  addDaysCaracas,
  buildLanLicensePayload,
  buildLanWhatsappMessage,
  buildPdalicFileContent,
  buildPdalicFilename,
  caracasEndOfDayIso,
  deriveLanLicenseState,
  formatLanBusinessCode,
  getPublicKeyFingerprint,
  normalizePrivateKeyPem,
  parseLanAccountId,
  signLanLicenseToken,
  toCaracasDateInput,
  validateLanLicenseInput,
  verifyLanLicenseToken,
  type LanLicenseRecord,
} from "@/lib/lan-license";
import { classifyDeviceId, isLanBusinessId, looksLikeLanId } from "@/lib/nube-id";

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const privPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const pubJwk = publicKey.export({ format: "jwk" });

const VALID_UUID = "11111111-2222-4333-8444-555555555555";
const NOW = Date.parse("2026-12-03T20:00:00.000Z");

describe("LAN License · validación, firma RSA y helpers", () => {
  it("firma un token mensual verificable con JWK (contrato exacto de lanDb.mjs) y rechaza alteraciones", () => {
    const validated = validateLanLicenseInput(
      {
        accountId: VALID_UUID.toUpperCase(),
        businessName: "Bodega La Esquina",
        plan: "monthly",
        maxCajas: 2,
        maxSedes: 1,
        expiresAt: "2027-01-03T03:59:59.999Z",
        amountUsd: 20,
      },
      NOW
    );

    const payload = buildLanLicensePayload(validated, NOW);
    const token = signLanLicenseToken(payload, privPem);

    expect(token.split(".")).toHaveLength(2);
    const check = verifyLanLicenseToken(token, pubJwk);
    expect(check.valid).toBe(true);
    expect(check.payload).toMatchObject({
      product: "lan",
      accountId: VALID_UUID,
      status: "active",
      maxCajas: 2,
      maxSedes: 1,
      expiresAt: "2027-01-03T03:59:59.999Z",
    });

    // Token adulterado cambiando maxCajas de 2 a 10 debe fallar verificación
    const [, sig] = token.split(".");
    const tamperedB64 = Buffer.from(JSON.stringify({ ...payload, maxCajas: 10 }), "utf8").toString("base64");
    expect(verifyLanLicenseToken(`${tamperedB64}.${sig}`, pubJwk).valid).toBe(false);
  });

  it("firma licencia permanente con perpetual: true y sin expiresAt", () => {
    const validated = validateLanLicenseInput(
      {
        accountId: VALID_UUID,
        businessName: "Abasto Central",
        plan: "permanent",
        maxCajas: 4,
      },
      NOW
    );
    const payload = buildLanLicensePayload(validated, NOW);
    expect(payload.perpetual).toBe(true);
    expect(payload.expiresAt).toBeUndefined();

    const token = signLanLicenseToken(payload, privPem);
    expect(verifyLanLicenseToken(token, pubJwk).valid).toBe(true);
  });

  it("rechaza accountId inválido, fecha pasada y cajas fuera de rango", () => {
    expect(() =>
      validateLanLicenseInput(
        {
          accountId: "no-es-uuid",
          businessName: "Bodega",
          plan: "permanent",
          maxCajas: 2,
        },
        NOW
      )
    ).toThrow(/UUID/i);

    expect(() =>
      validateLanLicenseInput(
        {
          accountId: VALID_UUID,
          businessName: "Bodega",
          plan: "monthly",
          maxCajas: 2,
          expiresAt: "2026-11-01T00:00:00.000Z",
        },
        NOW
      )
    ).toThrow(/futuro/i);

    expect(() =>
      validateLanLicenseInput(
        {
          accountId: VALID_UUID,
          businessName: "Bodega",
          plan: "permanent",
          maxCajas: 0,
        },
        NOW
      )
    ).toThrow(/cajas/i);
  });

  it("normaliza clave privada PEM con saltos \\n escapados y en base64", () => {
    const escaped = `"${privPem.replace(/\n/g, "\\n")}"`;
    const normEscaped = normalizePrivateKeyPem(escaped);
    expect(normEscaped).toContain("BEGIN PRIVATE KEY");
    expect(getPublicKeyFingerprint(normEscaped!)).toHaveLength(16);

    const b64 = Buffer.from(privPem, "utf8").toString("base64");
    const normB64 = normalizePrivateKeyPem(b64);
    expect(normB64).toContain("BEGIN PRIVATE KEY");
    expect(getPublicKeyFingerprint(normB64!)).toBe(getPublicKeyFingerprint(privPem));
  });

  it("deriva correctamente estados activa, por_vencer, vencida, prueba y permanente", () => {
    expect(
      deriveLanLicenseState({ status: "active", plan: "permanent", perpetual: true, expiresAt: null }, NOW).state
    ).toBe("permanente");
    expect(
      deriveLanLicenseState(
        { status: "active", plan: "monthly", perpetual: false, expiresAt: "2026-12-20T00:00:00.000Z" },
        NOW
      ).state
    ).toBe("activa");
    expect(
      deriveLanLicenseState(
        { status: "active", plan: "monthly", perpetual: false, expiresAt: "2026-12-06T00:00:00.000Z" },
        NOW
      ).state
    ).toBe("por_vencer");
    expect(
      deriveLanLicenseState(
        { status: "active", plan: "monthly", perpetual: false, expiresAt: "2026-12-01T00:00:00.000Z" },
        NOW
      ).state
    ).toBe("vencida");
  });

  it("genera archivo .pdalic válido y mensaje de WhatsApp con el token", () => {
    const rec: LanLicenseRecord = {
      id: VALID_UUID,
      accountId: VALID_UUID,
      lanId: null,
      businessName: "Bodega Doña María",
      clientPhone: "584121234567",
      plan: "monthly",
      status: "active",
      maxCajas: 2,
      maxSedes: 1,
      perpetual: false,
      expiresAt: "2027-01-03T03:59:59.999Z",
      amountUsd: 20,
      notes: null,
      token: "abc.def",
      issuedBy: "admin@test.com",
      issuedAt: "2026-12-03T20:00:00.000Z",
      updatedAt: "2026-12-03T20:00:00.000Z",
    };

    expect(buildPdalicFilename(rec.businessName)).toBe("licencia-bodega-dona-maria.pdalic");
    const parsed = JSON.parse(buildPdalicFileContent(rec));
    expect(parsed.format).toBe("preciosaldia-lan-license-v1");
    expect(parsed.businessCode).toBe(`PDL-${VALID_UUID.toUpperCase()}`);
    expect(parsed.token).toBe("abc.def");

    const msg = buildLanWhatsappMessage(rec);
    expect(msg).toContain("Bodega Doña María");
    expect(msg).toContain("2 cajas");
    expect(msg).toContain("abc.def");
  });

  it("acepta y formatea prefijo PDL-, mantiene retrocompatibilidad UUID y rechaza PDN-/PDA-", () => {
    const prefixed = formatLanBusinessCode(VALID_UUID);
    expect(prefixed).toBe(`PDL-${VALID_UUID.toUpperCase()}`);
    expect(formatLanBusinessCode(prefixed)).toBe(prefixed);

    expect(parseLanAccountId(`  pdl-${VALID_UUID.toUpperCase()}  `)).toBe(VALID_UUID);
    expect(parseLanAccountId(VALID_UUID)).toBe(VALID_UUID);
    expect(parseLanAccountId("invalido")).toBeNull();

    const validated = validateLanLicenseInput(
      {
        accountId: `  ${prefixed} `,
        businessName: "Bodega LAN",
        plan: "permanent",
        maxCajas: 2,
      },
      NOW
    );
    expect(validated.accountId).toBe(VALID_UUID);

    expect(() =>
      validateLanLicenseInput(
        {
          accountId: "PDN-0123456789ABCDEF0123456789ABCDEF",
          businessName: "Negocio",
          plan: "permanent",
          maxCajas: 2,
        },
        NOW
      )
    ).toThrow(/Nube \(PDN-\)/i);

    expect(() =>
      validateLanLicenseInput(
        {
          accountId: "PDA-V2-0123456789ABCDEF",
          businessName: "Negocio",
          plan: "permanent",
          maxCajas: 2,
        },
        NOW
      )
    ).toThrow(/Bodega\/Farmacia \(PDA-\)/i);

    expect(isLanBusinessId(prefixed)).toBe(true);
    expect(looksLikeLanId("pdl-123")).toBe(true);
    expect(classifyDeviceId(prefixed)).toBe("lan");
    expect(classifyDeviceId("PDN-0123456789ABCDEF0123456789ABCDEF")).toBe("nube");
    expect(classifyDeviceId("PDA-12345678")).toBe("clasico");
  });

  it("expone helpers de fecha de Caracas desde lan-model", () => {
    expect(toCaracasDateInput("2026-12-03T20:00:00.000Z")).toBe("2026-12-03");
    expect(caracasEndOfDayIso("2026-12-31")).toBe("2026-12-31T23:59:59-04:00");
    expect(addDaysCaracas(null, 30, NOW)).toBe("2027-01-02");
  });
});
