"use server";

import { getSupabaseAdmin } from "./supabase";
import { resolveLicenseState } from "./licensePolicy";
import { isProductId, productName, sharesStationCloud, type ProductId } from "./products";
import type { License, Demo, Backup, Device, DashboardStats, LicenseType, LicenseStatus } from "./types";
import { isDemoType } from "./utils";
import { notify } from "./notifications";
import { unzipSync } from "node:zlib";
import { requireAdmin } from "./require-admin";
import { loadSettings } from "./settings-store";
import { termsFor } from "./settings-schema";
import { LICENSE_TYPES } from "./licensePolicy";
import { looksLikeLanId, looksLikeNubeId } from "./nube-id";
import { selectAllPaged, selectInBatches } from "./db-paging";

function decompressBackupData(backupData: any): any {
  if (backupData && backupData.compressed) {
    try {
      const buffer = Buffer.from(backupData.data, "base64");
      const decompressed = unzipSync(buffer).toString("utf-8");
      return JSON.parse(decompressed);
    } catch (e) {
      console.error("[actions] Failed to decompress backup_data:", e);
      return backupData;
    }
  }
  return backupData;
}

// Helper: Convierte is_active y expires_at al status del frontend.
//
// Regla ÚNICA de vida de una licencia: licensePolicy.js, el mismo módulo que
// aplica la caja en campo. Antes esta función aplicaba 5 días de gracia a TODO
// tipo con vencimiento, así que una demo vencida seguía mostrándose "Activa"
// mientras la caja ya la había bloqueado (AUDITORIA-LICENCIAS.md LIC-04). La
// gracia de 5 días ahora es exclusiva de la licencia mensual.
//
// La gracia de la mensualidad sale de Ajustes (graceDays), igual que en la caja.
function deriveStatus(is_active: boolean, expires_at: string | null, type?: string, graceDays?: number): LicenseStatus {
  return resolveLicenseState({
    type: type ?? null,
    isActive: is_active,
    expiresAt: expires_at,
    graceDays,
  }).status as LicenseStatus;
}

// Las server actions reciben datos del navegador: los tipos de TypeScript no
// existen en tiempo de ejecución, así que se validan aquí.
function assertProduct(productId: unknown): asserts productId is ProductId {
  if (!isProductId(productId)) throw new Error("Producto inválido.");
}

function assertLicenseType(type: unknown): asserts type is LicenseType {
  if (!(LICENSE_TYPES as readonly unknown[]).includes(type)) throw new Error("Tipo de licencia inválido.");
}

function assertDeviceIdArg(deviceId: unknown): asserts deviceId is string {
  if (typeof deviceId !== "string" || !deviceId.trim() || deviceId.length > 128) {
    throw new Error("El ID del dispositivo no es válido.");
  }
}

// Helper: Determina si el dispositivo se considera "online" (visto hace menos de 5 min)
function deriveIsOnline(last_seen_at: string | null): boolean {
  if (!last_seen_at) return false;
  const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000);
  return new Date(last_seen_at) > fiveMinutesAgo;
}

// Helper: Parsea 'business_name' que puede contener ' | ' para separar
// el nombre del negocio del email de marketing.
function parseBusinessName(raw: string | null | undefined): { businessName: string | null; marketingEmail: string | null } {
  if (!raw) return { businessName: null, marketingEmail: null };
  const sepIndex = raw.indexOf(" | ");
  if (sepIndex === -1) return { businessName: raw || null, marketingEmail: null };
  return {
    businessName: raw.slice(0, sepIndex) || null,
    marketingEmail: raw.slice(sepIndex + 3) || null,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// LICENCIAS (CRUD sobre public.licenses y public.cloud_licenses)
// ─────────────────────────────────────────────────────────────────────────────

export async function getLicenses(productId: ProductId = "bodega"): Promise<License[]> {
  await requireAdmin();
  assertProduct(productId);
  const admin = getSupabaseAdmin();
  const { settings } = await loadSettings();
  const graceDays = termsFor(settings, productId).monthlyGraceDays;

  // 1. Obtener datos de la tabla autoritativa de validación (licenses), scoped por producto.
  // Paginado: PostgREST corta en 1000 filas y la lista se truncaría en silencio.
  const dbLicenses = await selectAllPaged<any>(
    () =>
      admin
        .from("licenses")
        .select("*")
        .eq("product_id", productId)
        .not("device_id", "is", null)
        .order("created_at", { ascending: false })
        .order("id", { ascending: true }),
    "Error al obtener licencias"
  );
  const licDeviceIds = dbLicenses.map((l: any) => l.device_id as string);

  // 2. Metadatos administrativos (cloud_licenses), solo de los equipos de esta lista.
  const dbCloudLicenses = await selectInBatches<any>(
    licDeviceIds,
    (batch) => admin.from("cloud_licenses").select("*").in("device_id", batch).order("id", { ascending: true }),
    "Error al obtener metadatos de licencias"
  );

  const cloudLicMap = new Map(dbCloudLicenses.map((cl: any) => [cl.device_id, cl]));

  // 2b. last_seen real por dispositivo (account_devices): única fuente honesta
  // para "en línea" / "última conexión". licenses.updated_at se infla con
  // acciones administrativas (p. ej. revocaciones masivas) y no sirve.
  const dbDevices = await selectInBatches<any>(
    licDeviceIds,
    (batch) =>
      admin.from("account_devices").select("id, device_id, last_seen").in("device_id", batch).order("id", { ascending: true }),
    "Error al obtener la última conexión de los equipos"
  );
  const lastSeenMap = new Map(
    (dbDevices as any[]).map((d) => [d.device_id, d.last_seen as string | null])
  );

  // 3. Cruzar la información
  return dbLicenses.map((l: any) => {
    const cl = cloudLicMap.get(l.device_id) || {};
    const deviceLastSeen: string | null = lastSeenMap.get(l.device_id) ?? null;

    const { businessName, marketingEmail } = parseBusinessName(cl.business_name);

    // Structured client code: CLI-YYYYMMDD-XXXX
    const dateStr = l.created_at ? new Date(l.created_at).toISOString().slice(0, 10).replace(/-/g, '') : 'N/A';
    const last4 = l.device_id ? l.device_id.slice(-4).toUpperCase() : '0000';
    const structuredClientCode = `CLI-${dateStr}-${last4}`;

    return {
      id: l.id,
      deviceId: l.device_id,
      productId: l.product_id ?? productId,
      alias: businessName,
      clientName: cl.client_name || null,
      clientCode: structuredClientCode,
      clientPhone: cl.phone || null,
      marketingEmail,
      type: l.type as LicenseType,
      status: deriveStatus(l.is_active, l.expires_at, l.type, graceDays),
      code: l.code,
      createdAt: l.created_at,
      expiresAt: l.expires_at || null,
      lastSeenAt: deviceLastSeen,
      activatedAt: l.created_at || null,
      isOnline: deriveIsOnline(deviceLastSeen),
      notes: cl.notes || null,
    };
  });
}

export async function getDemos(productId: ProductId = "bodega"): Promise<Demo[]> {
  await requireAdmin();
  const licenses = await getLicenses(productId);
  const now = new Date();
  return licenses
    .filter((l) => isDemoType(l.type))
    .map((l) => {
      // Sin fecha de vencimiento real: no fabricar una. daysRemaining queda en 0
      // y la UI muestra "sin fecha".
      const daysRemaining = l.expiresAt
        ? Math.max(0, Math.ceil((new Date(l.expiresAt).getTime() - now.getTime()) / (1000 * 60 * 60 * 24)))
        : 0;
      return {
        id: l.id,
        deviceId: l.deviceId,
        type: l.type,
        status: l.status,
        alias: l.alias,
        clientName: l.clientName,
        clientPhone: l.clientPhone,
        activatedAt: l.activatedAt || l.createdAt,
        expiresAt: l.expiresAt || "",
        daysRemaining,
        isOnline: l.isOnline,
      };
    });
}

export async function createOrUpdateLicense(licenseData: {
  deviceId: string;
  type: LicenseType;
  expiresAt: string | null;
  alias?: string;
  clientName?: string;
  clientPhone?: string;
  notes?: string;
  status?: LicenseStatus;
  /** Producto comercial. Default 'bodega' (Lite) por compatibilidad. */
  productId?: ProductId;
}): Promise<{ warning?: string }> {
  let warning: string | undefined;
  await requireAdmin();
  if (!licenseData || !licenseData.deviceId || typeof licenseData.deviceId !== "string") {
    throw new Error("El ID del dispositivo es obligatorio.");
  }
  assertDeviceIdArg(licenseData.deviceId);
  if (looksLikeNubeId(licenseData.deviceId)) {
    // Un equipo de la Nube no tiene licencia propia: la licencia es de su cuenta.
    throw new Error("Ese ID es de Precios al Día Nube: su licencia se cambia en la pestaña Nube (Cuentas Nube).");
  }
  if (looksLikeLanId(licenseData.deviceId)) {
    throw new Error("Ese ID es de Precios al Día LAN (PDL-): su licencia offline se emite en la pestaña LAN.");
  }
  assertLicenseType(licenseData.type);
  const admin = getSupabaseAdmin();
  const productId: ProductId = licenseData.productId ?? "bodega";
  assertProduct(productId);
  if (licenseData.expiresAt != null && Number.isNaN(Date.parse(licenseData.expiresAt))) {
    throw new Error("La fecha de vencimiento no es válida.");
  }
  for (const [field, value, max] of [
    ["alias", licenseData.alias, 120],
    ["cliente", licenseData.clientName, 120],
    ["teléfono", licenseData.clientPhone, 40],
    ["notas", licenseData.notes, 1000],
  ] as const) {
    if (value != null && (typeof value !== "string" || value.length > max)) {
      throw new Error(`El campo ${field} no es válido (máximo ${max} caracteres).`);
    }
  }
  const deviceId = licenseData.deviceId.replace(/\s+/g, '').toUpperCase();
  if (!deviceId) {
    throw new Error("El ID del dispositivo no es válido.");
  }
  const now = new Date().toISOString();

  // Generar código autogenerado
  const last8 = deviceId.slice(-8).toUpperCase();
  const code = licenseData.type === "registered"
    ? `SIN-LICENCIA-${deviceId}`
    : `ACTIV-${last8.slice(0, 4)}-${last8.slice(4)}`;

  const isActive = licenseData.status ? (licenseData.status === "active") : (licenseData.type !== "revoked");

  // Un equipo tiene licencia de UN solo producto (clave única por device_id).
  // Antes se borraba en silencio cualquier fila que no fuera de 'bodega': con
  // varios productos eso destruiría la licencia de otro producto (o la propia de
  // Farmacia al editarla). Ahora, si el equipo ya tiene licencia de otro
  // producto, se detiene y lo explica; no se borra nada.
  const { data: otherProductLic, error: otherErr } = await admin
    .from("licenses")
    .select("product_id")
    .eq("device_id", deviceId)
    .neq("product_id", productId)
    .limit(1)
    .maybeSingle();
  if (otherErr) throw new Error(`Error al verificar el producto del equipo: ${otherErr.message}`);
  if (otherProductLic) {
    const other = isProductId(otherProductLic.product_id)
      ? productName(otherProductLic.product_id)
      : String(otherProductLic.product_id);
    throw new Error(
      `Este equipo ya tiene una licencia de ${other}. Revisa que elegiste el producto correcto; ` +
        `si de verdad cambia de producto, elimina primero esa licencia.`
    );
  }

  // El código sale de los últimos 8 caracteres del ID. Si otro equipo ya lo
  // tiene, antes se BORRABA su licencia en silencio (de cualquier producto).
  // Ahora se detiene y se explica: nunca se toca la licencia de otro cliente.
  if (code && !code.startsWith("SIN-LICENCIA-")) {
    const { data: clash, error: clashErr } = await admin
      .from("licenses")
      .select("device_id")
      .eq("code", code)
      .neq("device_id", deviceId)
      .limit(1)
      .maybeSingle();
    if (clashErr) throw new Error(`Error al verificar el código de activación: ${clashErr.message}`);
    if (clash) {
      throw new Error(
        `El código ${code} ya pertenece al equipo ${clash.device_id}. Revisa el ID del equipo; ` +
          `no se modificó ninguna licencia.`
      );
    }
  }

  // 1. Escribir en la tabla 'licenses' (para verificación de la app bodega)
  const { data: existingLic, error: fetchLicErr } = await admin
    .from("licenses")
    .select("id")
    .eq("device_id", deviceId)
    .eq("product_id", productId)
    .maybeSingle();

  if (fetchLicErr) throw new Error(`Error al buscar licencia existente: ${fetchLicErr.message}`);

  let licErr;
  if (existingLic) {
    const { error } = await admin
      .from("licenses")
      .update({
        type: licenseData.type,
        code: code,
        is_active: isActive,
        expires_at: licenseData.expiresAt,
        updated_at: now
      })
      .eq("id", existingLic.id);
    licErr = error;
  } else {
    const { error } = await admin
      .from("licenses")
      .insert({
        device_id: deviceId,
        product_id: productId,
        type: licenseData.type,
        code: code,
        is_active: isActive,
        expires_at: licenseData.expiresAt,
        updated_at: now
      });
    licErr = error;
  }

  if (licErr) throw new Error(`Error al guardar en licenses: ${licErr.message}`);

  // 2. Escribir en la tabla 'cloud_licenses' (para metadatos de Estación Maestra)
  const { data: existingCl, error: fetchClErr } = await admin
    .from("cloud_licenses")
    .select("id, email, business_name, phone")
    .eq("device_id", deviceId)
    .maybeSingle();

  if (fetchClErr) throw new Error(`Error al buscar metadatos de licencia: ${fetchClErr.message}`);

  let clErr;

  // No fabricar emails (@example.com es inutilizable): conservar el existente
  // o usar el fallback local. El nombre del cliente se guarda en business_name.
  const email = existingCl?.email || `${deviceId.toLowerCase()}@pda.local`;

  // Conservar el teléfono existente si el form no envió uno nuevo.
  const phone = licenseData.clientPhone?.trim() || existingCl?.phone || null;

  // business_name guarda 'alias' y opcionalmente ' | email de marketing'.
  // No descartar jamás el email de marketing previo al actualizar el alias.
  const prevBusiness = existingCl?.business_name || null;
  const { marketingEmail: prevMarketingEmail } = parseBusinessName(prevBusiness);
  let businessNameField = licenseData.alias || (prevBusiness ? parseBusinessName(prevBusiness).businessName : null) || null;
  if (prevMarketingEmail && businessNameField && !businessNameField.includes(" | ")) {
    businessNameField = `${businessNameField} | ${prevMarketingEmail}`;
  }

  // Cliente y notas (migración 011): solo se escriben si el formulario trae un
  // valor; las acciones rápidas (cambiar tipo, extender) no los tocan.
  const extras: Record<string, string> = {};
  const clientName = licenseData.clientName?.trim();
  const notes = licenseData.notes?.trim();
  if (clientName) extras.client_name = clientName;
  if (notes) extras.notes = notes;

  const writeCloudLicense = async (fields: Record<string, unknown>) => {
    if (existingCl) {
      const { error } = await admin.from("cloud_licenses").update(fields).eq("id", existingCl.id);
      return error;
    }
    const { error } = await admin.from("cloud_licenses").insert({ device_id: deviceId, ...fields });
    return error;
  };
  const baseFields = {
    email: email,
    license_type: licenseData.type,
    business_name: businessNameField,
    phone: phone,
    is_active: isActive,
    updated_at: now,
  };

  clErr = await writeCloudLicense({ ...baseFields, ...extras });
  if (clErr && Object.keys(extras).length > 0 && isMissingColumnError(clErr)) {
    // Sin la migración 011 la licencia se guarda igual, pero se avisa en vez
    // de descartar el cliente y las notas en silencio.
    clErr = await writeCloudLicense(baseFields);
    if (!clErr) {
      warning =
        "La licencia se guardó, pero el cliente y las notas no: falta aplicar la migración 011 en la base.";
    }
  }

  if (clErr) throw new Error(`Error al guardar en cloud_licenses: ${clErr.message}`);

  // Notificación inmediata: demo NUEVA (insert, no update) de tipo demo y activa.
  // Extender o convertir una demo existente no notifica como "nueva".
  if (!existingLic && isDemoType(licenseData.type) && isActive) {
    const label = licenseData.alias?.trim() || deviceId;
    await notify(
      "demo_created",
      `Nueva demo · ${label}`,
      `Demo ${licenseData.type} activada para ${deviceId}.`,
      `demo_created:${productId}:${deviceId}`,
      productId
    );
  }
  return warning ? { warning } : {};
}

/** Columna desconocida para PostgREST (caché de esquema) o para Postgres. */
function isMissingColumnError(err: { code?: string; message?: string }): boolean {
  return err.code === "PGRST204" || err.code === "42703";
}

/** Cambia solo el alias comercial (business_name), conservando el email de marketing. */
export async function updateLicenseAlias(deviceId: string, alias: string): Promise<void> {
  await requireAdmin();
  assertDeviceIdArg(deviceId);
  if (typeof alias !== "string" || alias.length > 120) throw new Error("El alias no es válido (máximo 120 caracteres).");
  const admin = getSupabaseAdmin();
  const cleanId = deviceId.replace(/\s+/g, "").toUpperCase();
  const cleanAlias = alias.trim();
  if (!cleanId) throw new Error("El ID del dispositivo es obligatorio.");
  if (!cleanAlias) throw new Error("El alias no puede estar vacío.");

  const { data: existing, error: fetchErr } = await admin
    .from("cloud_licenses")
    .select("id, business_name")
    .eq("device_id", cleanId)
    .maybeSingle();
  if (fetchErr) throw new Error(`Error al buscar metadatos de licencia: ${fetchErr.message}`);
  if (!existing) throw new Error("No se encontraron metadatos para este dispositivo.");

  const { marketingEmail } = parseBusinessName(existing.business_name);
  const businessName = marketingEmail ? `${cleanAlias} | ${marketingEmail}` : cleanAlias;

  const { error } = await admin
    .from("cloud_licenses")
    .update({ business_name: businessName, updated_at: new Date().toISOString() })
    .eq("id", existing.id);
  if (error) throw new Error(`Error al actualizar alias: ${error.message}`);
}

export async function revokeLicense(deviceId: string, productId: ProductId = "bodega"): Promise<void> {
  await requireAdmin();
  assertDeviceIdArg(deviceId);
  assertProduct(productId);
  const admin = getSupabaseAdmin();
  const now = new Date().toISOString();

  // Scoped por producto para no tocar licencias de otros productos del mismo dispositivo
  const { error: licErr } = await admin
    .from("licenses")
    .update({ is_active: false, updated_at: now })
    .eq("device_id", deviceId)
    .eq("product_id", productId);

  if (licErr) throw new Error(`Error al revocar en licenses: ${licErr.message}`);

  // cloud_licenses es metadata GLOBAL del dispositivo (alias/negocio/email/tel),
  // no por producto. Su is_active es un espejo: refleja si queda ALGUNA licencia
  // activa del dispositivo en cualquier producto (nada lo lee para decidir status;
  // el status real sale de licenses.is_active).
  const { data: remaining } = await admin
    .from("licenses")
    .select("id")
    .eq("device_id", deviceId)
    .eq("is_active", true)
    .limit(1);

  const { error: clErr } = await admin
    .from("cloud_licenses")
    .update({ is_active: (remaining?.length ?? 0) > 0, updated_at: now })
    .eq("device_id", deviceId);

  if (clErr) throw new Error(`Error al revocar en cloud_licenses: ${clErr.message}`);
}

export async function deleteLicense(deviceId: string, productId: ProductId = "bodega"): Promise<void> {
  await requireAdmin();
  assertDeviceIdArg(deviceId);
  assertProduct(productId);
  const admin = getSupabaseAdmin();

  // Scoped por producto para no eliminar licencias de otros productos del mismo dispositivo
  const { error: licErr } = await admin
    .from("licenses")
    .delete()
    .eq("device_id", deviceId)
    .eq("product_id", productId);

  if (licErr) throw new Error(`Error al eliminar de licenses: ${licErr.message}`);

  // La metadata de cloud_licenses es del dispositivo, no del producto: solo se
  // borra si el dispositivo ya no tiene licencias en NINGÚN producto.
  const { data: remaining } = await admin
    .from("licenses")
    .select("id")
    .eq("device_id", deviceId)
    .limit(1);

  if ((remaining?.length ?? 0) === 0) {
    const { error: clErr } = await admin
      .from("cloud_licenses")
      .delete()
      .eq("device_id", deviceId);

    if (clErr) throw new Error(`Error al eliminar de cloud_licenses: ${clErr.message}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// RESPALDOS (Lectura de public.cloud_backups y envío de solicitudes)
// ─────────────────────────────────────────────────────────────────────────────

export async function getBackups(productId?: ProductId): Promise<Backup[]> {
  await requireAdmin();
  if (productId !== undefined) assertProduct(productId);
  const admin = getSupabaseAdmin();

  // 1. Obtener metadata de respaldos. IMPORTANTE: no traer la columna completa
  // `backup_data` (puede contener el dump comprimido entero). Extraer solo los
  // campos de metadata via operadores JSON de PostgREST.
  const dbBackups = await selectAllPaged<any>(
    () =>
      admin
        .from("cloud_backups")
        .select(
          "id, device_id, updated_at, email, " +
          "backup_data->>drive_url, backup_data->>size_bytes, backup_data->>product_count, " +
          "backup_data->>sales_count, backup_data->>customer_count"
        )
        .order("updated_at", { ascending: false })
        .order("id", { ascending: true }),
    "Error al obtener respaldos"
  );

  // 2. Obtener licencias para extraer alias y nombre de cliente (solo de esos equipos)
  const dbCloudLicenses = await selectInBatches<any>(
    dbBackups.map((b: any) => b.device_id as string),
    // "*": client_name solo existe tras la migración 011.
    (batch) =>
      admin
        .from("cloud_licenses")
        .select("*")
        .in("device_id", batch)
        .order("id", { ascending: true }),
    "Error al obtener metadatos"
  );

  const clMap = new Map(dbCloudLicenses.map((cl: any) => [cl.device_id, cl]));

  // Con producto: solo equipos con licencia de PAGO activa (permanente o
  // mensual) de ese producto. Los respaldos de demos, revocadas, equipos sin
  // licencia o de otro producto no se listan (siguen guardados en la base).
  let rowsToShow: any[] = dbBackups;
  if (productId !== undefined) {
    const paid = await paidBackupDeviceIds(productId);
    rowsToShow = rowsToShow.filter((b) => paid.has(b.device_id));
  }

  return rowsToShow.map((b: any) => {
    const cl = clMap.get(b.device_id) || {};

    const { businessName, marketingEmail } = parseBusinessName(cl.business_name);


    return {
      id: b.id,
      deviceId: b.device_id,
      alias: businessName,
      clientName: cl.client_name || null,
      marketingEmail: marketingEmail || b.email || null,
      driveUrl: b.drive_url || null,
      sizeBytes: Number(b.size_bytes || 0),
      createdAt: b.updated_at,
      status: "completed",
      productCount: Number(b.product_count || 0),
      salesCount: Number(b.sales_count || 0),
      customerCount: Number(b.customer_count || 0),
    };
  });
}

/** Equipos con licencia de pago activa (permanente/mensual) del producto, según licensePolicy. */
async function paidBackupDeviceIds(productId: ProductId): Promise<Set<string>> {
  const licenses = await getLicenses(productId);
  return new Set(
    licenses
      .filter((l) => l.status === "active" && (l.type === "permanent" || l.type === "monthly"))
      .map((l) => l.deviceId)
  );
}

export async function getBackupData(backupId: string): Promise<any> {
  await requireAdmin();
  if (typeof backupId !== "string" || !backupId || backupId.length > 64) throw new Error("Respaldo inválido.");
  const admin = getSupabaseAdmin();
  const { data, error } = await admin
    .from("cloud_backups")
    .select("backup_data")
    .eq("id", backupId)
    .single();

  if (error) throw new Error(`Error al obtener datos del backup: ${error.message}`);
  return decompressBackupData(data?.backup_data || null);
}

// ─────────────────────────────────────────────────────────────────────────────
// Guardas por producto: pedir respaldos y la recarga remota escriben en la nube
// de la Estación (backup_requests / supervisor_commands). Solo los productos que
// comparten esa nube (Lite) las reciben; Farmacia tiene la suya propia y la
// orden quedaría huérfana, así que se rechaza con un mensaje claro.
// ─────────────────────────────────────────────────────────────────────────────

function cloudOnlyError(productId: ProductId): Error {
  return new Error(
    `${productName(productId)} usa su propia nube de datos: los respaldos y la recarga remota ` +
      `se gestionan desde su Supervisor, no desde la Estación.`
  );
}

function assertStationCloud(productId: ProductId): void {
  if (!sharesStationCloud(productId)) throw cloudOnlyError(productId);
}

/** Si el equipo tiene licencia de un producto con nube propia, rechaza la orden. */
async function assertDeviceInStationCloud(deviceId: string): Promise<void> {
  const admin = getSupabaseAdmin();
  const { data, error } = await admin
    .from("licenses")
    .select("product_id")
    .eq("device_id", deviceId)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Error al verificar el producto del equipo: ${error.message}`);
  if (data && isProductId(data.product_id)) assertStationCloud(data.product_id);
}

export async function requestBackup(deviceId: string): Promise<void> {
  await requireAdmin();
  assertDeviceIdArg(deviceId);
  const admin = getSupabaseAdmin();
  const cleanId = deviceId.trim().toUpperCase();
  const now = new Date().toISOString();
  await assertDeviceInStationCloud(cleanId);

  // Solo licencias de pago vivas (permanente/mensual): la caja ignora el resto y
  // la solicitud quedaba "pendiente" para siempre.
  const { data: lic, error: licErr } = await admin
    .from("licenses")
    .select("product_id, type, is_active, expires_at")
    .eq("device_id", cleanId)
    .eq("product_id", "bodega")
    .maybeSingle();
  if (licErr) throw new Error(`Error al verificar la licencia del equipo: ${licErr.message}`);
  const { settings } = await loadSettings();
  const graceDays = termsFor(settings, "bodega").monthlyGraceDays;
  const paid =
    !!lic &&
    (lic.type === "permanent" || lic.type === "monthly") &&
    deriveStatus(lic.is_active, lic.expires_at, lic.type, graceDays) === "active";
  if (!paid) {
    throw new Error("Este equipo no tiene una licencia permanente o mensual activa: no tiene respaldo en la nube.");
  }

  // Limpiar solicitud previa del mismo dispositivo si existe
  await admin.from("backup_requests").delete().eq("device_id", cleanId);

  const { error } = await admin.from("backup_requests").insert({
    device_id: cleanId,
    status: "pending",
    created_at: now,
    completed_at: null,
  });

  if (error) throw new Error(`Error al solicitar respaldo: ${error.message}`);
}

export async function requestAllBackups(productId: ProductId): Promise<number> {
  await requireAdmin();
  assertProduct(productId);
  assertStationCloud(productId);
  const licenses = await getLicenses(productId);
  const paidLicenses = licenses.filter(
    (l) => l.status === "active" && (l.type === "permanent" || l.type === "monthly")
  );
  if (!paidLicenses.length) return 0;

  const admin = getSupabaseAdmin();
  const now = new Date().toISOString();
  const deviceIds = paidLicenses.map((l) => l.deviceId);

  // Limpiar solicitudes previas de estas cuentas
  await admin.from("backup_requests").delete().in("device_id", deviceIds);

  const payload = paidLicenses.map((l) => ({
    device_id: l.deviceId,
    status: "pending",
    created_at: now,
    completed_at: null,
  }));

  const { error } = await admin.from("backup_requests").insert(payload);

  if (error) throw new Error(`Error al solicitar respaldos masivos: ${error.message}`);
  return paidLicenses.length;
}

export async function getPendingBackupRequests(productId?: ProductId): Promise<string[]> {
  await requireAdmin();
  if (productId !== undefined) assertProduct(productId);
  const admin = getSupabaseAdmin();
  const { data, error } = await admin
    .from("backup_requests")
    .select("device_id")
    .eq("status", "pending");

  // Antes devolvía [] ante un error y la pantalla decía "nada pendiente".
  if (error) throw new Error(`Error al consultar solicitudes pendientes: ${error.message}`);
  const ids = (data || []).map((r: any) => r.device_id as string);
  if (productId === undefined) return ids;
  const paid = await paidBackupDeviceIds(productId);
  return ids.filter((id) => paid.has(id));
}

export interface FailedBackupRequest {
  deviceId: string;
  alias: string | null;
  error: string | null;
  createdAt: string;
}

/** Resuelve alias comerciales para una lista de device_ids (vía cloud_licenses). */
async function resolveBackupAliases(
  deviceIds: string[]
): Promise<Map<string, string | null>> {
  const map = new Map<string, string | null>();
  if (deviceIds.length === 0) return map;
  const admin = getSupabaseAdmin();
  const data = await selectInBatches<any>(
    deviceIds,
    (batch) =>
      admin.from("cloud_licenses").select("id, device_id, business_name").in("device_id", batch).order("id", { ascending: true }),
    "Error al obtener alias"
  );
  for (const row of data as any[]) {
    map.set(row.device_id, parseBusinessName(row.business_name).businessName);
  }
  return map;
}

/**
 * Solicitudes de respaldo que el equipo marcó como fallidas (con motivo).
 * Tolerante a que la columna `error` aún no exista (migración pendiente):
 * en ese caso devuelve las filas sin motivo.
 */
export async function getFailedBackupRequests(productId?: ProductId): Promise<FailedBackupRequest[]> {
  await requireAdmin();
  if (productId !== undefined) assertProduct(productId);
  const admin = getSupabaseAdmin();
  const { data, error } = await admin
    .from("backup_requests")
    .select("device_id, created_at, error")
    .eq("status", "failed");

  let rows: Array<{ device_id: string; created_at: string; error: string | null }>;
  if (!error) {
    rows = ((data || []) as any[]).map((r) => ({
      device_id: r.device_id,
      created_at: r.created_at,
      error: r.error ?? null,
    }));
  } else {
    const retry = await admin
      .from("backup_requests")
      .select("device_id, created_at")
      .eq("status", "failed");
    if (retry.error) throw new Error(`Error al consultar respaldos fallidos: ${retry.error.message}`);
    rows = ((retry.data || []) as any[]).map((r) => ({
      device_id: r.device_id,
      created_at: r.created_at,
      error: null,
    }));
  }

  // Con producto: solo equipos con licencia de pago activa (el resto, p. ej. las
  // 39 solicitudes "zombie" de demos y equipos sin licencia, no se muestra).
  if (productId !== undefined) {
    const paid = await paidBackupDeviceIds(productId);
    rows = rows.filter((r) => paid.has(r.device_id));
  }

  const aliasMap = await resolveBackupAliases(rows.map((r) => r.device_id));
  return rows.map((r) => ({
    deviceId: r.device_id,
    alias: aliasMap.get(r.device_id) ?? null,
    error: r.error,
    createdAt: r.created_at,
  }));
}

/** Horas sin respaldo a partir de las que una licencia de pago se considera en riesgo. */
const BACKUP_STALE_HOURS = 48;

export interface BackupHealthItem {
  deviceId: string;
  alias: string | null;
  type: LicenseType;
  /** Fecha del último respaldo en la nube, o null si nunca respaldó. */
  lastBackupAt: string | null;
  /** Desde cuándo debería existir un respaldo: el último, o la creación de la licencia. */
  since: string;
}

/**
 * Licencias de pago activas (permanente/mensual, producto con nube de la
 * Estación) que NO tienen un respaldo en las últimas BACKUP_STALE_HOURS horas.
 * Las licencias nuevas tienen ese mismo margen antes de aparecer.
 */
export async function getBackupHealth(productId: ProductId = "bodega"): Promise<BackupHealthItem[]> {
  await requireAdmin();
  assertProduct(productId);
  if (!sharesStationCloud(productId)) return [];
  const licenses = await getLicenses(productId);
  const paid = licenses.filter(
    (l) => l.status === "active" && (l.type === "permanent" || l.type === "monthly")
  );
  if (paid.length === 0) return [];

  const admin = getSupabaseAdmin();
  const data = await selectInBatches<any>(
    paid.map((l) => l.deviceId),
    (batch) =>
      admin.from("cloud_backups").select("id, device_id, updated_at").in("device_id", batch).order("id", { ascending: true }),
    "Error al consultar respaldos"
  );
  const lastByDevice = new Map<string, string>(
    (data as any[]).map((b) => [b.device_id, b.updated_at as string])
  );

  const limit = Date.now() - BACKUP_STALE_HOURS * 3600 * 1000;
  return paid
    .map((l) => {
      const lastBackupAt = lastByDevice.get(l.deviceId) ?? null;
      return {
        deviceId: l.deviceId,
        alias: l.alias,
        type: l.type,
        lastBackupAt,
        since: lastBackupAt ?? l.createdAt,
      };
    })
    .filter((i) => new Date(i.since).getTime() < limit)
    .sort((a, b) => new Date(a.since).getTime() - new Date(b.since).getTime());
}

// ─────────────────────────────────────────────────────────────────────────────
// COMANDO REMOTO DE RECARGA (tabla supervisor_commands, mecanismo autorizado del POS)
// ─────────────────────────────────────────────────────────────────────────────

const RELOAD_COMMAND_TTL_MS = 5 * 60 * 1000; // el POS ignora comandos expirados

/**
 * Inserta un comando `force_reload` en `public.supervisor_commands`, la tabla
 * RLS autorizada que la app POS escucha (ver useRemoteCommands.js del POS).
 * El broadcast por canal `system_commands` fue retirado del POS y sus
 * guardrails lo prohíben explícitamente.
 */
export async function sendRemoteReloadCommand(productId: ProductId, deviceId?: string): Promise<number> {
  await requireAdmin();
  assertProduct(productId);
  if (deviceId !== undefined) assertDeviceIdArg(deviceId);
  const admin = getSupabaseAdmin();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + RELOAD_COMMAND_TTL_MS);

  assertStationCloud(productId);

  // Resolver los dispositivos destino (scoped por producto: nada de defaults silenciosos)
  let targetIds: string[];
  if (deviceId) {
    targetIds = [deviceId.replace(/\s+/g, "").toUpperCase()];
    await assertDeviceInStationCloud(targetIds[0]);
  } else {
    const licenses = await getLicenses(productId);
    targetIds = licenses
      .filter((l) => l.status === "active" && (l.type === "permanent" || l.type === "monthly"))
      .map((l) => l.deviceId);
  }

  if (!targetIds.length) return 0;

  const payload = targetIds.map((targetDeviceId) => ({
    command_id: `force_reload_${targetDeviceId}_${now.getTime()}`,
    target_device_id: targetDeviceId,
    command_type: "force_reload",
    status: "pending",
    issued_at: now.toISOString(),
    expires_at: expiresAt.toISOString(),
    payload: { requestedBy: "estacion-maestra" },
    schema_version: 1,
  }));

  const { error } = await admin.from("supervisor_commands").insert(payload);
  if (error) throw new Error(`Error al insertar comandos de recarga: ${error.message}`);
  return targetIds.length;
}

// ─────────────────────────────────────────────────────────────────────────────
// DISPOSITIVOS REGISTRADOS (Lectura de public.account_devices)
// ─────────────────────────────────────────────────────────────────────────────

export async function getDevices(productId: ProductId = "bodega"): Promise<Device[]> {
  await requireAdmin();
  assertProduct(productId);
  const admin = getSupabaseAdmin();

  const dbDevices = await selectAllPaged<any>(
    () =>
      admin
        .from("account_devices")
        .select("*")
        .order("created_at", { ascending: false })
        .order("id", { ascending: true }),
    "Error al obtener dispositivos"
  );

  // account_devices no guarda el producto: se toma de la licencia del equipo
  // (toda caja que se registra crea su fila en licenses con su product_id). Los
  // equipos sin licencia son de bodega (las cajas antiguas, anteriores al campo).
  const dbLicenseProducts = await selectAllPaged<any>(
    () =>
      admin
        .from("licenses")
        .select("id, device_id, product_id")
        .not("device_id", "is", null)
        .order("id", { ascending: true }),
    "Error al obtener el producto de los dispositivos"
  );

  const productByDevice = new Map<string, string>(
    (dbLicenseProducts as any[]).map((l) => [l.device_id, l.product_id ?? "bodega"])
  );
  const devicesOfProduct = dbDevices.filter(
    (d: any) => (productByDevice.get(d.device_id) ?? "bodega") === productId
  );

  // Obtener licencias para cruzar el nombre de cliente (solo de esos equipos)
  const dbCloudLicenses = await selectInBatches<any>(
    devicesOfProduct.map((d: any) => d.device_id as string),
    (batch) =>
      admin
        .from("cloud_licenses")
        .select("*") // client_name solo existe tras la migración 011
        .in("device_id", batch)
        .order("id", { ascending: true }),
    "Error al obtener metadatos"
  );

  const clMap = new Map(dbCloudLicenses.map((cl: any) => [cl.device_id, cl]));

  return devicesOfProduct.map((d: any) => {
    const cl = clMap.get(d.device_id) || {};

    const { businessName, marketingEmail } = parseBusinessName(cl.business_name);


    return {
      id: d.id,
      deviceId: d.device_id,
      alias: d.device_alias || null,
      clientName: cl.client_name || null,
      clientPhone: cl.phone || null,
      email: d.email || null,
      marketingEmail,
      registeredAt: d.created_at,
      lastSeenAt: d.last_seen || null,
      isOnline: deriveIsOnline(d.last_seen),
      businessName: businessName || null,
    };
  });
}

export async function updateDeviceAlias(deviceId: string, alias: string): Promise<void> {
  await requireAdmin();
  assertDeviceIdArg(deviceId);
  if (typeof alias !== "string" || alias.trim().length === 0 || alias.length > 120) {
    throw new Error("El alias no es válido (1 a 120 caracteres).");
  }
  const admin = getSupabaseAdmin();
  const { error } = await admin
    .from("account_devices")
    .update({ device_alias: alias.trim() })
    .eq("device_id", deviceId);

  if (error) throw new Error(`Error al actualizar alias: ${error.message}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// ESTADÍSTICAS DEL DASHBOARD
// ─────────────────────────────────────────────────────────────────────────────

export async function getDashboardStats(productId: ProductId = "bodega"): Promise<DashboardStats> {
  await requireAdmin();
  assertProduct(productId);
  const [licenses, backups] = await Promise.all([getLicenses(productId), getBackups(productId)]);
  return computeDashboardStats(licenses, backups, productId);
}

// Antes getDashboardStats aceptaba las listas desde el navegador; ahora el
// cálculo es interno y siempre parte de datos leídos en el servidor.
async function computeDashboardStats(
  licenses: License[],
  backups: Backup[],
  productId: ProductId
): Promise<DashboardStats> {
  const { settings } = await loadSettings();
  const prices = termsFor(settings, productId);

  const now = new Date();
  const in7Days = new Date(now.getTime() + 7 * 86400000);

  const activeLicenses = licenses.filter(l => l.status === "active");

  const permanentCount = activeLicenses.filter(l => l.type === "permanent").length;
  const monthlyCount = activeLicenses.filter(l => l.type === "monthly").length;

  return {
    totalLicenses: licenses.length,
    permanent: permanentCount,
    demos: activeLicenses.filter(l => isDemoType(l.type)).length,
    monthly: monthlyCount,
    revoked: licenses.filter(l => l.status === "revoked").length,
    registered: licenses.filter(l => l.type === "registered").length,
    online: licenses.filter(l => l.isOnline).length,
    expiringIn7Days: activeLicenses.filter(
      (l) => l.expiresAt && new Date(l.expiresAt) > now && new Date(l.expiresAt) <= in7Days
    ).length,
    // Estimado de ingresos con los precios VIGENTES de Ajustes (no histórico).
    totalRevenue: permanentCount * prices.permanent + monthlyCount * prices.monthly,
    monthlyRevenue: monthlyCount * prices.monthly,
    pendingPayments: licenses.filter(l => l.status === "expired" && l.type === "monthly").length,
    // Los respaldos de la nube de la Estación son de Lite; Farmacia guarda los suyos
    // en su propia nube y aquí no se cuentan.
    activeBackups: sharesStationCloud(productId) ? backups.length : 0,
  };
}

/**
 * Carga los datos del dashboard en el mínimo número de round-trips.
 * El dashboard necesita licencias y stats; getDashboardStats() reutiliza
 * las licencias aquí obtenidas en vez de volver a consultarlas.
 */
export async function getDashboardData(productId: ProductId = "bodega"): Promise<{ stats: DashboardStats; licenses: License[] }> {
  await requireAdmin();
  assertProduct(productId);
  const [licenses, backups] = await Promise.all([getLicenses(productId), getBackups(productId)]);
  const stats = await computeDashboardStats(licenses, backups, productId);
  return { stats, licenses };
}
