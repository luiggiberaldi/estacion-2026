"use server";

// Acciones de la Estación Maestra para Precios al Día LAN (licencias offline firmadas RSA).
// Cada acción exige sesión de administrador (requireAdmin) y usa service_role de la Estación.

import { requireAdmin } from "./require-admin";
import { getSupabaseAdmin } from "./supabase";
import {
  buildLanLicensePayload,
  getLanPrivateKeyPem,
  getPublicKeyFingerprint,
  isValidUuid,
  signLanLicenseToken,
  validateLanLicenseInput,
  type IssueLanLicenseInput,
  type LanLicenseRecord,
  type LanLicenseStatus,
  type LanPlan,
} from "./lan-license";

export interface LanOverview {
  signingConfigured: boolean;
  publicKeyFingerprint: string | null;
  tableReady: boolean;
  licenses: LanLicenseRecord[];
  loadedAt: string;
}

interface RawLanLicenseRow {
  id: string;
  account_id: string;
  lan_id: string | null;
  business_name: string;
  client_phone: string | null;
  plan: LanPlan;
  status: LanLicenseStatus;
  max_cajas: number;
  max_sedes: number;
  perpetual: boolean;
  expires_at: string | null;
  amount_usd: number | string | null;
  notes: string | null;
  token: string;
  issued_by: string | null;
  issued_at: string;
  updated_at: string;
}

function mapRow(row: RawLanLicenseRow): LanLicenseRecord {
  return {
    id: row.id,
    accountId: row.account_id,
    lanId: row.lan_id,
    businessName: row.business_name,
    clientPhone: row.client_phone,
    plan: row.plan,
    status: row.status,
    maxCajas: Number(row.max_cajas),
    maxSedes: Number(row.max_sedes),
    perpetual: Boolean(row.perpetual),
    expiresAt: row.expires_at,
    amountUsd: row.amount_usd === null || row.amount_usd === undefined ? null : Number(row.amount_usd),
    notes: row.notes,
    token: row.token,
    issuedBy: row.issued_by,
    issuedAt: row.issued_at,
    updatedAt: row.updated_at,
  };
}

function isMissingTableError(err: { code?: string; message?: string } | null): boolean {
  if (!err) return false;
  const code = err.code ?? "";
  const msg = err.message ?? "";
  return code === "42P01" || code === "PGRST205" || /lan_licenses|schema cache|does not exist/i.test(msg);
}

/** Carga el estado de configuración RSA y el historial de licencias LAN emitidas. */
export async function getLanOverview(): Promise<LanOverview> {
  await requireAdmin();

  const privateKeyPem = getLanPrivateKeyPem();
  let signingConfigured = false;
  let publicKeyFingerprint: string | null = null;
  if (privateKeyPem) {
    try {
      publicKeyFingerprint = getPublicKeyFingerprint(privateKeyPem);
      signingConfigured = true;
    } catch {
      signingConfigured = false;
    }
  }

  const admin = getSupabaseAdmin();
  const { data, error } = await admin
    .from("lan_licenses")
    .select(
      "id, account_id, lan_id, business_name, client_phone, plan, status, max_cajas, max_sedes, perpetual, expires_at, amount_usd, notes, token, issued_by, issued_at, updated_at"
    )
    .order("issued_at", { ascending: false })
    .limit(500);

  if (error) {
    if (isMissingTableError(error)) {
      return {
        signingConfigured,
        publicKeyFingerprint,
        tableReady: false,
        licenses: [],
        loadedAt: new Date().toISOString(),
      };
    }
    throw new Error(`LAN (lectura): ${error.message}`);
  }

  return {
    signingConfigured,
    publicKeyFingerprint,
    tableReady: true,
    licenses: ((data ?? []) as RawLanLicenseRow[]).map(mapRow),
    loadedAt: new Date().toISOString(),
  };
}

export type IssueLanLicenseResult =
  | { ok: true; record: LanLicenseRecord }
  | { ok: false; error: string };

/** Emite y firma con RSA-2048 una licencia offline LAN y la registra en `lan_licenses`. */
export async function issueLanLicense(input: IssueLanLicenseInput): Promise<IssueLanLicenseResult> {
  const adminEmail = await requireAdmin();

  try {
    const privateKeyPem = getLanPrivateKeyPem();
    if (!privateKeyPem) {
      return {
        ok: false,
        error: "Falta configurar LAN_LICENSE_PRIVATE_KEY_PEM en el servidor de la Estación Maestra.",
      };
    }

    const validated = validateLanLicenseInput(input);
    const payload = buildLanLicensePayload(validated);
    const token = signLanLicenseToken(payload, privateKeyPem);

    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from("lan_licenses")
      .insert({
        account_id: validated.accountId,
        lan_id: validated.lanId,
        business_name: validated.businessName,
        client_phone: validated.clientPhone,
        plan: validated.plan,
        status: validated.status,
        max_cajas: validated.maxCajas,
        max_sedes: validated.maxSedes,
        perpetual: validated.perpetual,
        expires_at: validated.expiresAt,
        amount_usd: validated.amountUsd,
        notes: validated.notes,
        token,
        issued_by: adminEmail,
      })
      .select(
        "id, account_id, lan_id, business_name, client_phone, plan, status, max_cajas, max_sedes, perpetual, expires_at, amount_usd, notes, token, issued_by, issued_at, updated_at"
      )
      .single();

    if (error) {
      if (isMissingTableError(error)) {
        return {
          ok: false,
          error: "Falta aplicar la migración 012-licencias-lan.sql en el Supabase de la Estación.",
        };
      }
      return { ok: false, error: `No se pudo registrar la licencia LAN: ${error.message}` };
    }

    return { ok: true, record: mapRow(data as RawLanLicenseRow) };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "No se pudo emitir la licencia LAN.",
    };
  }
}

/** Elimina un registro del historial de licencias LAN (no revoca tokens ya aplicados offline). */
export async function deleteLanLicense(id: string): Promise<{ ok: true }> {
  await requireAdmin();
  if (!isValidUuid(id)) {
    throw new Error("ID de registro inválido.");
  }

  const admin = getSupabaseAdmin();
  const { error } = await admin.from("lan_licenses").delete().eq("id", id);
  if (error) {
    throw new Error(`No se pudo eliminar el registro: ${error.message}`);
  }
  return { ok: true };
}
