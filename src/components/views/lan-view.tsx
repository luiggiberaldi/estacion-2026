"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  KeyRound,
  Loader2,
  MessageCircle,
  Plus,
  RefreshCw,
  RotateCw,
  Search,
  Server,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { formatDate } from "@/lib/utils";
import { deleteLanLicense, getLanOverview, issueLanLicense, type LanOverview } from "@/lib/lan-actions";
import {
  addDaysCaracas,
  buildLanWhatsappMessage,
  buildPdalicFileContent,
  buildPdalicFilename,
  caracasEndOfDayIso,
  deriveLanLicenseState,
  formatLanBusinessCode,
  toCaracasDateInput,
  toWhatsappUrl,
  validateLanLicenseInput,
  type LanDerivedState,
  type LanLicenseRecord,
  type LanPlan,
} from "@/lib/lan-model";

const STATE_BADGE: Record<LanDerivedState, { label: string; className: string }> = {
  permanente: { label: "Permanente", className: "bg-emerald-500/15 text-emerald-700 border-transparent" },
  activa: { label: "Activa", className: "bg-success/15 text-success border-transparent" },
  por_vencer: { label: "Por vencer", className: "bg-amber-500/15 text-amber-700 border-transparent" },
  prueba: { label: "Prueba", className: "bg-sky-500/15 text-sky-700 border-transparent" },
  vencida: { label: "Vencida", className: "bg-destructive/15 text-destructive border-transparent" },
  suspendida: { label: "Suspendida", className: "bg-destructive/15 text-destructive border-transparent" },
};

const PLAN_LABEL: Record<LanPlan, string> = {
  monthly: "Mensual",
  permanent: "Permanente",
  trial: "Prueba",
};

interface IssueFormState {
  businessName: string;
  accountId: string;
  clientPhone: string;
  plan: LanPlan;
  maxCajas: number;
  maxSedes: number;
  expiryDate: string;
  amountUsd: string;
  notes: string;
}

function defaultForm(): IssueFormState {
  return {
    businessName: "",
    accountId: "",
    clientPhone: "",
    plan: "monthly",
    maxCajas: 2,
    maxSedes: 1,
    expiryDate: addDaysCaracas(null, 30),
    amountUsd: "",
    notes: "",
  };
}

function downloadPdalic(record: LanLicenseRecord) {
  const content = buildPdalicFileContent(record);
  const blob = new Blob([content], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = buildPdalicFilename(record.businessName);
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function LanView() {
  const { toast } = useToast();
  const [overview, setOverview] = useState<LanOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  const [issueOpen, setIssueOpen] = useState(false);
  const [form, setForm] = useState<IssueFormState>(defaultForm);
  const [submitting, setSubmitting] = useState(false);

  const [issuedResult, setIssuedResult] = useState<LanLicenseRecord | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LanLicenseRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async (isManual = false) => {
    if (isManual) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const data = await getLanOverview();
      setOverview(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudieron cargar las licencias LAN.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  const filtered = useMemo(() => {
    const items = overview?.licenses ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (r) =>
        r.businessName.toLowerCase().includes(q) ||
        r.accountId.toLowerCase().includes(q) ||
        formatLanBusinessCode(r.accountId).toLowerCase().includes(q) ||
        (r.clientPhone ?? "").toLowerCase().includes(q) ||
        (r.notes ?? "").toLowerCase().includes(q)
    );
  }, [overview?.licenses, query]);

  const stats = useMemo(() => {
    const items = overview?.licenses ?? [];
    // Contar el registro más reciente por negocio para KPIs honestos
    const latestByAccount = new Map<string, LanLicenseRecord>();
    for (const r of items) {
      if (!latestByAccount.has(r.accountId)) {
        latestByAccount.set(r.accountId, r);
      }
    }
    let activeBusinesses = 0;
    let expiringSoon = 0;
    let totalCajas = 0;
    for (const r of latestByAccount.values()) {
      const { state } = deriveLanLicenseState(r);
      if (state === "activa" || state === "permanente" || state === "por_vencer" || state === "prueba") {
        activeBusinesses += 1;
        totalCajas += r.maxCajas;
      }
      if (state === "por_vencer") {
        expiringSoon += 1;
      }
    }
    return {
      totalEmissions: items.length,
      activeBusinesses,
      expiringSoon,
      totalCajas,
    };
  }, [overview?.licenses]);

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast({ title: `${label} copiado` });
    } catch {
      toast({ title: "No se pudo copiar al portapapeles", variant: "destructive" });
    }
  };

  const openNewModal = () => {
    setForm(defaultForm());
    setIssueOpen(true);
  };

  const openRenewModal = (record: LanLicenseRecord) => {
    setForm({
      businessName: record.businessName,
      accountId: formatLanBusinessCode(record.accountId),
      clientPhone: record.clientPhone ?? "",
      plan: record.plan,
      maxCajas: record.maxCajas,
      maxSedes: record.maxSedes,
      expiryDate: addDaysCaracas(
        toCaracasDateInput(record.expiresAt),
        record.plan === "trial" ? 15 : 30
      ),
      amountUsd: record.amountUsd !== null ? String(record.amountUsd) : "",
      notes: record.notes ?? "",
    });
    setIssueOpen(true);
  };

  const handleIssue = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const expiresAt =
        form.plan === "permanent" ? null : caracasEndOfDayIso(form.expiryDate);
      const payloadInput = {
        businessName: form.businessName,
        accountId: form.accountId,
        clientPhone: form.clientPhone || null,
        plan: form.plan,
        status: (form.plan === "trial" ? "trial" : "active") as "trial" | "active",
        maxCajas: Number(form.maxCajas),
        maxSedes: Number(form.maxSedes),
        expiresAt,
        amountUsd: form.amountUsd.trim() ? Number(form.amountUsd) : null,
        notes: form.notes || null,
      };
      // Validar primero en cliente para feedback inmediato sin censura de Server Action.
      validateLanLicenseInput(payloadInput);

      const res = await issueLanLicense(payloadInput);
      if (!res.ok) {
        toast({
          title: "No se pudo emitir la licencia",
          description: res.error,
          variant: "destructive",
        });
        return;
      }

      const created = res.record;
      setIssueOpen(false);
      setIssuedResult(created);
      toast({
        title: "Licencia LAN emitida",
        description: `${created.businessName} · ${created.maxCajas} caja(s)`,
      });
      await load(true);
    } catch (err) {
      toast({
        title: "No se pudo emitir la licencia",
        description: err instanceof Error ? err.message : "Error inesperado",
        variant: "destructive",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteLanLicense(deleteTarget.id);
      toast({ title: "Registro eliminado del historial" });
      setDeleteTarget(null);
      await load(true);
    } catch (err) {
      toast({
        title: "No se pudo eliminar",
        description: err instanceof Error ? err.message : "Error inesperado",
        variant: "destructive",
      });
    } finally {
      setDeleting(false);
    }
  };

  const canIssue = Boolean(overview?.signingConfigured && overview?.tableReady);

  return (
    <div className="space-y-6">
      {/* Encabezado */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Server className="size-6 text-emerald-600" />
            Licencias LAN (Offline Multi-caja)
          </h1>
          <p className="text-sm text-muted-foreground">
            Emite un solo token firmado con RSA-2048 por negocio. Al activarlo en la Caja Principal, todas las cajas LAN quedan cubiertas automáticamente.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void load(true)} disabled={refreshing}>
            <RotateCw className={`size-4 mr-1.5 ${refreshing ? "animate-spin" : ""}`} />
            Actualizar
          </Button>
          <Button size="sm" onClick={openNewModal} disabled={!canIssue} className="bg-emerald-600 hover:bg-emerald-700 text-white">
            <Plus className="size-4 mr-1.5" />
            Emitir licencia LAN
          </Button>
        </div>
      </div>

      {/* Avisos de configuración inicial */}
      {!loading && overview && !overview.signingConfigured && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm flex gap-3">
          <AlertTriangle className="size-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-semibold text-amber-900 dark:text-amber-200">
              Falta configurar la clave privada RSA (LAN_LICENSE_PRIVATE_KEY_PEM)
            </p>
            <p className="text-xs text-muted-foreground">
              Ejecuta <code className="rounded bg-muted px-1 py-0.5">node scripts/generate-lan-rsa-keypair.mjs</code> para generar el par RSA-2048 (o carga tu clave privada existente) y define <code className="rounded bg-muted px-1 py-0.5">LAN_LICENSE_PRIVATE_KEY_PEM</code> en <code className="rounded bg-muted px-1 py-0.5">.env.local</code> y en Vercel.
            </p>
          </div>
        </div>
      )}

      {!loading && overview && !overview.tableReady && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm flex gap-3">
          <AlertTriangle className="size-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-semibold text-amber-900 dark:text-amber-200">
              Falta aplicar la migración SQL 012-licencias-lan.sql
            </p>
            <p className="text-xs text-muted-foreground">
              Aplica <code className="rounded bg-muted px-1 py-0.5">docs/migrations/012-licencias-lan.sql</code> en el Supabase de la Estación para habilitar el historial de licencias LAN.
            </p>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">
          {error}
        </div>
      )}

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Card className="p-4">
          <p className="text-xs text-muted-foreground">Negocios LAN activos</p>
          <p className="mt-1 text-2xl font-bold">{loading ? "—" : stats.activeBusinesses}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-muted-foreground">Cajas licenciadas</p>
          <p className="mt-1 text-2xl font-bold">{loading ? "—" : stats.totalCajas}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-muted-foreground">Por vencer (≤ 5 días)</p>
          <p className="mt-1 text-2xl font-bold text-amber-600">{loading ? "—" : stats.expiringSoon}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-muted-foreground">Llave RSA activa</p>
          <p className="mt-1 text-sm font-mono font-semibold truncate">
            {loading
              ? "—"
              : overview?.publicKeyFingerprint
                ? `SHA256:${overview.publicKeyFingerprint}`
                : "No configurada"}
          </p>
        </Card>
      </div>

      {/* Buscador y Tabla */}
      <Card className="p-4 space-y-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="size-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar por negocio, código PDL-, teléfono o nota..."
              className="pl-9"
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {filtered.length} emisión{filtered.length === 1 ? "" : "es"}
          </p>
        </div>

        {loading ? (
          <div className="space-y-2">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-12 text-center text-sm text-muted-foreground space-y-2">
            <KeyRound className="size-8 mx-auto opacity-40" />
            <p>No hay licencias LAN emitidas todavía.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Negocio</TableHead>
                  <TableHead>Estado</TableHead>
                  <TableHead>Cupo</TableHead>
                  <TableHead>Vencimiento</TableHead>
                  <TableHead>Emitida</TableHead>
                  <TableHead className="text-right">Acciones</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((record) => {
                  const { state, daysLeft } = deriveLanLicenseState(record);
                  const badge = STATE_BADGE[state];
                  const waUrl = toWhatsappUrl(record.clientPhone, buildLanWhatsappMessage(record));
                  return (
                    <TableRow key={record.id}>
                      <TableCell>
                        <div className="font-medium">{record.businessName}</div>
                        <div className="text-[11px] font-mono text-muted-foreground">
                          {formatLanBusinessCode(record.accountId)}
                        </div>
                        {record.notes && (
                          <div className="text-[11px] text-muted-foreground truncate max-w-xs" title={record.notes}>
                            {record.notes}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col items-start gap-1">
                          <Badge className={badge.className}>{badge.label}</Badge>
                          <span className="text-[11px] text-muted-foreground">
                            {PLAN_LABEL[record.plan]}
                            {record.amountUsd !== null ? ` · $${record.amountUsd}` : ""}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="text-sm font-medium">
                          {record.maxCajas} {record.maxCajas === 1 ? "caja" : "cajas"}
                        </div>
                        <div className="text-[11px] text-muted-foreground">
                          {record.maxSedes} {record.maxSedes === 1 ? "sede" : "sedes"}
                        </div>
                      </TableCell>
                      <TableCell>
                        {record.perpetual ? (
                          <span className="text-xs font-medium text-emerald-700">Sin vencimiento</span>
                        ) : record.expiresAt ? (
                          <div className="text-xs">
                            <div>{formatDate(record.expiresAt)}</div>
                            {daysLeft !== null && state !== "vencida" && (
                              <div className="text-muted-foreground">
                                {daysLeft === 0 ? "Vence hoy" : `${daysLeft} d restantes`}
                              </div>
                            )}
                          </div>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {formatDate(record.issuedAt)}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="inline-flex items-center gap-1">
                          <Button
                            variant="outline"
                            size="icon"
                            className="h-8 w-8"
                            title="Copiar token"
                            onClick={() => void copyText(record.token, "Token LAN")}
                          >
                            <Copy className="size-3.5" />
                          </Button>
                          <Button
                            variant="outline"
                            size="icon"
                            className="h-8 w-8"
                            title="Descargar archivo .pdalic"
                            onClick={() => downloadPdalic(record)}
                          >
                            <Download className="size-3.5" />
                          </Button>
                          <Button
                            variant="outline"
                            size="icon"
                            className="h-8 w-8 text-emerald-600"
                            title="Enviar por WhatsApp"
                            asChild
                          >
                            <a href={waUrl} target="_blank" rel="noopener noreferrer">
                              <MessageCircle className="size-3.5" />
                            </a>
                          </Button>
                          <Button
                            variant="outline"
                            size="icon"
                            className="h-8 w-8"
                            title="Renovar o ampliar cajas"
                            onClick={() => openRenewModal(record)}
                            disabled={!canIssue}
                          >
                            <RefreshCw className="size-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-muted-foreground hover:text-destructive"
                            title="Eliminar del historial"
                            onClick={() => setDeleteTarget(record)}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </Card>

      {/* Dialog: Emitir / Renovar licencia LAN */}
      <Dialog open={issueOpen} onOpenChange={setIssueOpen}>
        <DialogContent className="sm:max-w-xl max-h-[calc(100dvh-2rem)] overflow-y-auto overflow-x-hidden">
          <DialogHeader>
            <DialogTitle>Emitir licencia offline LAN</DialogTitle>
            <DialogDescription>
              Firma un token RSA amarrado al código del negocio LAN (<code className="font-mono">PDL-...</code>). Una sola activación en la Caja Principal cubre todas las cajas del cupo.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleIssue} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 [&>*]:min-w-0">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="lan-business">Nombre del negocio</Label>
                <Input
                  id="lan-business"
                  required
                  value={form.businessName}
                  onChange={(e) => setForm((f) => ({ ...f, businessName: e.target.value }))}
                  placeholder="Ej: Bodega La Esquina"
                />
              </div>

              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="lan-account-id">Código del negocio LAN (PDL-...)</Label>
                <Input
                  id="lan-account-id"
                  required
                  className="font-mono text-xs"
                  value={form.accountId}
                  onChange={(e) => setForm((f) => ({ ...f, accountId: e.target.value }))}
                  placeholder="PDL-XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX"
                />
                {form.accountId.replace(/\s+/g, "").toUpperCase().startsWith("PDA-") && (
                  <p className="text-xs text-destructive">
                    Ese código es de Bodega/Farmacia (PDA-), no de LAN. Copia el código PDL- desde la pestaña Licencia en la Caja Principal LAN.
                  </p>
                )}
                {form.accountId.replace(/\s+/g, "").toUpperCase().startsWith("PDN-") && (
                  <p className="text-xs text-destructive">
                    Ese código es de Precios al Día Nube (PDN-), no de LAN. Copia el código PDL- desde la pestaña Licencia en la Caja Principal LAN.
                  </p>
                )}
              </div>

              <div className="space-y-1.5 sm:col-span-2">
                <Label>Plan</Label>
                <div className="grid grid-cols-3 gap-2">
                  {(["monthly", "permanent", "trial"] as LanPlan[]).map((p) => (
                    <Button
                      key={p}
                      type="button"
                      size="sm"
                      variant={form.plan === p ? "default" : "outline"}
                      className="w-full text-xs"
                      onClick={() =>
                        setForm((f) => ({
                          ...f,
                          plan: p,
                          expiryDate:
                            p === "trial"
                              ? addDaysCaracas(null, 15)
                              : p === "monthly"
                                ? addDaysCaracas(null, 30)
                                : f.expiryDate,
                        }))
                      }
                    >
                      {PLAN_LABEL[p]}
                    </Button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="lan-cajas">Cantidad de cajas</Label>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Input
                    id="lan-cajas"
                    type="number"
                    min={1}
                    max={100}
                    required
                    value={form.maxCajas}
                    onChange={(e) => setForm((f) => ({ ...f, maxCajas: Number(e.target.value) || 1 }))}
                    className="w-24"
                  />
                  {[1, 2, 3, 5].map((n) => (
                    <Button
                      key={n}
                      type="button"
                      size="sm"
                      variant={form.maxCajas === n ? "secondary" : "outline"}
                      onClick={() => setForm((f) => ({ ...f, maxCajas: n }))}
                    >
                      {n}
                    </Button>
                  ))}
                </div>
              </div>

              {form.plan !== "permanent" && (
                <div className="space-y-1.5">
                  <Label htmlFor="lan-expiry">Vence el (hora Caracas)</Label>
                  <Input
                    id="lan-expiry"
                    type="date"
                    required
                    value={form.expiryDate}
                    onChange={(e) => setForm((f) => ({ ...f, expiryDate: e.target.value }))}
                  />
                </div>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="lan-amount">Monto USD (opcional)</Label>
                <Input
                  id="lan-amount"
                  type="number"
                  min={0}
                  step="0.01"
                  value={form.amountUsd}
                  onChange={(e) => setForm((f) => ({ ...f, amountUsd: e.target.value }))}
                  placeholder="Ej: 20"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="lan-phone">WhatsApp cliente (opcional)</Label>
                <Input
                  id="lan-phone"
                  value={form.clientPhone}
                  onChange={(e) => setForm((f) => ({ ...f, clientPhone: e.target.value }))}
                  placeholder="584121234567"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="lan-sedes">Sedes</Label>
                <Input
                  id="lan-sedes"
                  type="number"
                  min={1}
                  max={50}
                  required
                  value={form.maxSedes}
                  onChange={(e) => setForm((f) => ({ ...f, maxSedes: Number(e.target.value) || 1 }))}
                />
              </div>

              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="lan-notes">Notas internas (opcional)</Label>
                <Input
                  id="lan-notes"
                  value={form.notes}
                  onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                  placeholder="Ref. pago móvil, observación, etc."
                />
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setIssueOpen(false)} disabled={submitting}>
                Cancelar
              </Button>
              <Button type="submit" disabled={submitting} className="bg-emerald-600 hover:bg-emerald-700 text-white">
                {submitting && <Loader2 className="size-4 mr-1.5 animate-spin" />}
                Firmar y emitir
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Dialog: Resultado de licencia recién emitida */}
      <Dialog open={Boolean(issuedResult)} onOpenChange={(open) => !open && setIssuedResult(null)}>
        <DialogContent className="sm:max-w-lg max-h-[calc(100dvh-2rem)] overflow-y-auto overflow-x-hidden">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-emerald-700">
              <CheckCircle2 className="size-5" />
              Licencia LAN lista para enviar
            </DialogTitle>
            <DialogDescription>
              {issuedResult
                ? `${issuedResult.businessName} · ${issuedResult.maxCajas} caja(s) · ${issuedResult.perpetual ? "Permanente" : `Vence ${formatDate(issuedResult.expiresAt ?? "")}`}`
                : ""}
            </DialogDescription>
          </DialogHeader>
          {issuedResult && (
            <div className="space-y-3">
              <div className="rounded-lg border bg-muted/50 p-3 font-mono text-[11px] break-all max-h-36 overflow-y-auto select-all">
                {issuedResult.token}
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <Button variant="outline" onClick={() => void copyText(issuedResult.token, "Token LAN")}>
                  <Copy className="size-4 mr-1.5" />
                  Copiar token
                </Button>
                <Button variant="outline" onClick={() => downloadPdalic(issuedResult)}>
                  <Download className="size-4 mr-1.5" />
                  Archivo .pdalic
                </Button>
                <Button className="bg-emerald-600 hover:bg-emerald-700 text-white" asChild>
                  <a
                    href={toWhatsappUrl(issuedResult.clientPhone, buildLanWhatsappMessage(issuedResult))}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <MessageCircle className="size-4 mr-1.5" />
                    WhatsApp
                  </a>
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Confirmación de borrado */}
      <AlertDialog open={Boolean(deleteTarget)} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Eliminar este registro del historial?</AlertDialogTitle>
            <AlertDialogDescription>
              Se borrará del historial de la Estación el registro de <strong>{deleteTarget?.businessName}</strong>. Ten en cuenta que los tokens offline ya activados en la Caja Principal siguen funcionando hasta su vencimiento.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete} disabled={deleting} className="bg-destructive text-destructive-foreground">
              {deleting ? "Eliminando..." : "Eliminar"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
