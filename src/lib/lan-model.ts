// Modelo puro (seguro en navegador y servidor) para licencias offline de Precios al Día LAN.

export type LanPlan = "trial" | "monthly" | "permanent";
export type LanLicenseStatus = "trial" | "active" | "suspended";
export type LanDerivedState =
  | "activa"
  | "por_vencer"
  | "vencida"
  | "prueba"
  | "suspendida"
  | "permanente";

export interface LanLicensePayload {
  product: "lan";
  accountId: string;
  lanId?: string;
  status: LanLicenseStatus;
  maxCajas: number;
  maxSedes: number;
  perpetual?: true;
  expiresAt?: string;
  issuedAt: string;
}

export interface IssueLanLicenseInput {
  accountId: string;
  lanId?: string | null;
  businessName: string;
  clientPhone?: string | null;
  plan: LanPlan;
  status?: LanLicenseStatus;
  maxCajas: number;
  maxSedes?: number;
  expiresAt?: string | null;
  amountUsd?: number | null;
  notes?: string | null;
}

export interface ValidatedLanLicenseInput {
  accountId: string;
  lanId: string | null;
  businessName: string;
  clientPhone: string | null;
  plan: LanPlan;
  status: LanLicenseStatus;
  maxCajas: number;
  maxSedes: number;
  perpetual: boolean;
  expiresAt: string | null;
  amountUsd: number | null;
  notes: string | null;
}

export interface LanLicenseRecord {
  id: string;
  accountId: string;
  lanId: string | null;
  businessName: string;
  clientPhone: string | null;
  plan: LanPlan;
  status: LanLicenseStatus;
  maxCajas: number;
  maxSedes: number;
  perpetual: boolean;
  expiresAt: string | null;
  amountUsd: number | null;
  notes: string | null;
  token: string;
  issuedBy: string | null;
  issuedAt: string;
  updatedAt: string;
}

export const LAN_ID_PREFIX = "PDL-";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_PLANS = new Set<LanPlan>(["trial", "monthly", "permanent"]);
const VALID_STATUSES = new Set<LanLicenseStatus>(["trial", "active", "suspended"]);

export function isValidUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value.trim());
}

/** Formatea el UUID de un negocio LAN con el prefijo propio `PDL-`. */
export function formatLanBusinessCode(accountId: string): string {
  const cleaned = typeof accountId === "string" ? accountId.replace(/\s+/g, "").toUpperCase() : "";
  if (!cleaned) return "";
  return cleaned.startsWith(LAN_ID_PREFIX) ? cleaned : `${LAN_ID_PREFIX}${cleaned}`;
}

/** Extrae el UUID en minúsculas desde un código `PDL-<UUID>` o un UUID sin prefijo. */
export function parseLanAccountId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/\s+/g, "");
  if (!cleaned) return null;
  const stripped = cleaned.toUpperCase().startsWith(LAN_ID_PREFIX)
    ? cleaned.slice(LAN_ID_PREFIX.length)
    : cleaned;
  return UUID_RE.test(stripped) ? stripped.toLowerCase() : null;
}

/** Valida los datos antes de firmar y guardar una licencia LAN. */
export function validateLanLicenseInput(
  input: IssueLanLicenseInput,
  now = Date.now()
): ValidatedLanLicenseInput {
  if (!input || typeof input !== "object") {
    throw new Error("Datos de licencia LAN inválidos.");
  }

  const rawAccountId = typeof input.accountId === "string" ? input.accountId.replace(/\s+/g, "") : "";
  const rawUpper = rawAccountId.toUpperCase();
  if (rawUpper.startsWith("PDN-")) {
    throw new Error(
      "Ese código es de Precios al Día Nube (PDN-), no de LAN. Pide el código PDL- en la Caja Principal."
    );
  }
  if (rawUpper.startsWith("PDA-")) {
    throw new Error(
      "Ese código es de Bodega/Farmacia (PDA-), no de LAN. Pide el código PDL- en la Caja Principal."
    );
  }

  const accountId = parseLanAccountId(rawAccountId);
  if (!accountId) {
    throw new Error(
      "El código del negocio LAN debe tener formato PDL-<UUID> (ej: PDL-550E8400-E29B-41D4-A716-446655440000)."
    );
  }

  const businessName = typeof input.businessName === "string" ? input.businessName.trim() : "";
  if (businessName.length < 2 || businessName.length > 120) {
    throw new Error("El nombre del negocio debe tener entre 2 y 120 caracteres.");
  }

  const lanIdRaw = typeof input.lanId === "string" ? input.lanId.trim() : "";
  if (lanIdRaw.length > 80) {
    throw new Error("El ID de servidor LAN no puede superar 80 caracteres.");
  }
  const lanId = lanIdRaw || null;

  const phoneRaw = typeof input.clientPhone === "string" ? input.clientPhone.trim() : "";
  if (phoneRaw.length > 30) {
    throw new Error("El teléfono no puede superar 30 caracteres.");
  }
  const clientPhone = phoneRaw || null;

  const plan = input.plan;
  if (!VALID_PLANS.has(plan)) {
    throw new Error("Plan LAN inválido (usa trial, monthly o permanent).");
  }

  const defaultStatus: LanLicenseStatus = plan === "trial" ? "trial" : "active";
  const status: LanLicenseStatus = input.status ?? defaultStatus;
  if (!VALID_STATUSES.has(status)) {
    throw new Error("Estado de licencia inválido.");
  }

  const maxCajas = Number(input.maxCajas);
  if (!Number.isInteger(maxCajas) || maxCajas < 1 || maxCajas > 100) {
    throw new Error("La cantidad de cajas debe ser un número entero entre 1 y 100.");
  }

  const maxSedes = input.maxSedes === undefined ? 1 : Number(input.maxSedes);
  if (!Number.isInteger(maxSedes) || maxSedes < 1 || maxSedes > 50) {
    throw new Error("La cantidad de sedes debe ser un número entero entre 1 y 50.");
  }

  const perpetual = plan === "permanent";
  let expiresAt: string | null = null;
  if (!perpetual) {
    const rawExp = typeof input.expiresAt === "string" ? input.expiresAt.trim() : "";
    const parsed = rawExp ? Date.parse(rawExp) : NaN;
    if (!Number.isFinite(parsed)) {
      throw new Error("Indica una fecha de vencimiento válida para licencias temporales o mensuales.");
    }
    if (parsed <= now) {
      throw new Error("La fecha de vencimiento debe estar en el futuro.");
    }
    expiresAt = new Date(parsed).toISOString();
  }

  let amountUsd: number | null = null;
  if (input.amountUsd !== undefined && input.amountUsd !== null && String(input.amountUsd).trim() !== "") {
    const n = Number(input.amountUsd);
    if (!Number.isFinite(n) || n < 0 || n > 100000) {
      throw new Error("El monto en USD debe ser un número válido mayor o igual a 0.");
    }
    amountUsd = Math.round(n * 100) / 100;
  }

  const notesRaw = typeof input.notes === "string" ? input.notes.trim() : "";
  if (notesRaw.length > 1000) {
    throw new Error("Las notas no pueden superar 1000 caracteres.");
  }
  const notes = notesRaw || null;

  return {
    accountId,
    lanId,
    businessName,
    clientPhone,
    plan,
    status,
    maxCajas,
    maxSedes,
    perpetual,
    expiresAt,
    amountUsd,
    notes,
  };
}

/** Construye el payload exacto que entiende `lanDb.mjs`. */
export function buildLanLicensePayload(
  validated: ValidatedLanLicenseInput,
  now = Date.now()
): LanLicensePayload {
  const payload: LanLicensePayload = {
    product: "lan",
    accountId: validated.accountId,
    status: validated.status,
    maxCajas: validated.maxCajas,
    maxSedes: validated.maxSedes,
    issuedAt: new Date(now).toISOString(),
  };
  if (validated.lanId) {
    payload.lanId = validated.lanId;
  }
  if (validated.perpetual) {
    payload.perpetual = true;
  } else if (validated.expiresAt) {
    payload.expiresAt = validated.expiresAt;
  }
  return payload;
}

/** Deriva el estado visual de una licencia LAN emitida. */
export function deriveLanLicenseState(
  record: Pick<LanLicenseRecord, "status" | "plan" | "perpetual" | "expiresAt">,
  now = Date.now()
): { state: LanDerivedState; daysLeft: number | null } {
  if (record.status === "suspended") {
    return { state: "suspendida", daysLeft: null };
  }
  if (record.perpetual || record.plan === "permanent") {
    return { state: "permanente", daysLeft: null };
  }
  if (!record.expiresAt) {
    return { state: "vencida", daysLeft: 0 };
  }
  const expMs = Date.parse(record.expiresAt);
  if (!Number.isFinite(expMs) || expMs <= now) {
    return { state: "vencida", daysLeft: 0 };
  }
  const daysLeft = Math.max(0, Math.floor((expMs - now) / 86_400_000));
  if (record.status === "trial" || record.plan === "trial") {
    return { state: "prueba", daysLeft };
  }
  if (daysLeft <= 5) {
    return { state: "por_vencer", daysLeft };
  }
  return { state: "activa", daysLeft };
}

/** Contenido descargable para archivo `.pdalic`. */
export function buildPdalicFileContent(record: LanLicenseRecord): string {
  return JSON.stringify(
    {
      format: "preciosaldia-lan-license-v1",
      businessName: record.businessName,
      businessCode: formatLanBusinessCode(record.accountId),
      accountId: record.accountId,
      plan: record.plan,
      maxCajas: record.maxCajas,
      maxSedes: record.maxSedes,
      perpetual: record.perpetual,
      expiresAt: record.expiresAt,
      issuedAt: record.issuedAt,
      token: record.token,
    },
    null,
    2
  );
}

/** Nombre seguro para el archivo `.pdalic`. */
export function buildPdalicFilename(businessName: string): string {
  const slug = businessName
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return `licencia-${slug || "negocio"}.pdalic`;
}

/** Mensaje listo para enviar por WhatsApp al cliente LAN. */
export function buildLanWhatsappMessage(record: LanLicenseRecord): string {
  const planDesc = record.perpetual
    ? "Permanente"
    : record.expiresAt
      ? `Vigente hasta ${new Date(record.expiresAt).toLocaleDateString("es-VE", { timeZone: "America/Caracas" })}`
      : "Temporal";
  const cajasLabel = record.maxCajas === 1 ? "1 caja" : `${record.maxCajas} cajas`;
  return [
    `Hola *${record.businessName}* 👋`,
    `Aquí tienes tu licencia de *Precios al Día LAN* (${cajasLabel} · ${planDesc}):`,
    "",
    "Solo debes activarla *una sola vez en la Caja Principal* (las demás cajas conectadas se activan automáticamente):",
    "1. Abre el botón *Conectar / Licencia* en la Caja Principal.",
    "2. Entra en la pestaña *Licencia*.",
    "3. Pega el código de abajo (o carga el archivo `.pdalic` adjunto) y presiona *Activar licencia offline*.",
    "",
    record.token,
  ].join("\n");
}

/** Limpia un número de teléfono para construir un enlace `wa.me`. */
export function toWhatsappUrl(phone: string | null | undefined, message: string): string {
  const digits = (phone ?? "").replace(/\D+/g, "");
  const encoded = encodeURIComponent(message);
  return digits ? `https://wa.me/${digits}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
}

// ── Fechas de licencia en hora de Venezuela (America/Caracas, UTC-4 sin DST) ──

const CARACAS_DATE_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Caracas",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const DATE_INPUT_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Convierte un ISO a `YYYY-MM-DD` en zona horaria de Venezuela (`""` si falta o es inválido). */
export function toCaracasDateInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return CARACAS_DATE_FMT.format(d);
}

/** Interpreta `YYYY-MM-DD` como fin de día en Venezuela (`-04:00`); vacío devuelve `null`. */
export function caracasEndOfDayIso(dateStr: string): string | null {
  const trimmed = typeof dateStr === "string" ? dateStr.trim() : "";
  if (!trimmed) return null;
  if (!DATE_INPUT_RE.test(trimmed)) throw new Error("Fecha de vencimiento inválida.");
  const iso = `${trimmed}T23:59:59-04:00`;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime()) || toCaracasDateInput(parsed.toISOString()) !== trimmed) {
    throw new Error("Fecha de vencimiento inválida.");
  }
  return iso;
}

/** Suma días calendario desde `baseDateStr` si está en el futuro o desde hoy en Caracas. */
export function addDaysCaracas(baseDateStr: string | null, days: number, now: number = Date.now()): string {
  const todayStr = toCaracasDateInput(new Date(now).toISOString());
  const trimmed = typeof baseDateStr === "string" ? baseDateStr.trim() : "";
  const startStr = DATE_INPUT_RE.test(trimmed) && trimmed > todayStr ? trimmed : todayStr;
  const [y, m, d] = startStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
