"use client";

import { useEffect, useState, type ReactNode } from "react";
import {
  LayoutDashboard,
  KeyRound,
  Clock,
  DatabaseBackup,
  BadgeDollarSign,
  Smartphone,
  LogOut,
  Menu,
  X,
  Shield,
  Bell,
  Eye,
  MessageSquare,
  Settings,
  AlertTriangle,
  Cloud,
  Store,
  Server,
} from "lucide-react";
import { useAuth } from "@/lib/auth-context";
import { logoutAction } from "@/lib/auth-actions";
import { AVAILABLE_PRODUCTS, productName } from "@/lib/products";
import { useProduct } from "@/lib/product-context";
import { Button } from "@/components/ui/button";
import { NotificationBell } from "@/components/notification-bell";
import { cn } from "@/lib/utils";
import { getAdminPinStatus } from "@/lib/settings-actions";
import { useSettings } from "@/lib/settings-context";

export type AdminView =
  | "dashboard"
  | "licenses"
  | "demos"
  | "backups"
  | "subscriptions"
  | "devices"
  | "messages"
  | "notifications"
  | "visits"
  | "settings"
  | "nube-accounts"
  | "nube-devices"
  | "lan-licenses";

interface NavItem {
  id: AdminView;
  label: string;
  icon: typeof LayoutDashboard;
  description: string;
}

const NAV_ITEMS: NavItem[] = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard, description: "Resumen general" },
  { id: "licenses", label: "Licencias", icon: KeyRound, description: "Activar, revocar, modificar" },
  { id: "demos", label: "Demos", icon: Clock, description: "Demos activas y expiradas" },
  { id: "backups", label: "Respaldos", icon: DatabaseBackup, description: "Extraer respaldos" },
  { id: "subscriptions", label: "Mensualidades", icon: BadgeDollarSign, description: "Suscripciones recurrentes" },
  { id: "devices", label: "Dispositivos", icon: Smartphone, description: "Dispositivos registrados" },
  { id: "messages", label: "Mensajes", icon: MessageSquare, description: "Plantillas por caso vía WhatsApp" },
  { id: "notifications", label: "Notificaciones", icon: Bell, description: "Avisos de demos y eventos" },
  { id: "visits", label: "Visitas", icon: Eye, description: "Quién abre el link" },
  { id: "settings", label: "Ajustes", icon: Settings, description: "Precios, plazos, PIN y plantillas" },
];

// Precios al Día Nube: licencia por cuenta y equipos PDN-, en su propio Supabase.
const NAV_NUBE: NavItem[] = [
  { id: "nube-accounts", label: "Cuentas Nube", icon: Store, description: "Negocios, licencia, usuarios y equipos" },
  { id: "nube-devices", label: "Equipos Nube", icon: Smartphone, description: "Cajas y consultas PDN- conectadas" },
  { id: "settings", label: "Ajustes", icon: Settings, description: "Prueba de cuentas nuevas, PIN y plantillas" },
];

// Precios al Día LAN: licencias offline firmadas con RSA-2048 por negocio (multi-caja).
const NAV_LAN: NavItem[] = [
  { id: "lan-licenses", label: "Licencias LAN", icon: KeyRound, description: "Emitir, renovar y enviar tokens RSA" },
  { id: "settings", label: "Ajustes", icon: Settings, description: "PIN de acceso y configuración general" },
];

export const STATION_VERSION = "v3.0";

interface AdminShellProps {
  activeView: AdminView;
  onViewChange: (v: AdminView) => void;
  children: ReactNode;
}

export function AdminShell({ activeView, onViewChange, children }: AdminShellProps) {
  const { user, logout } = useAuth();
  const { productId, setProductId, system, setSystem } = useProduct();
  const navItems = system === "nube" ? NAV_NUBE : system === "lan" ? NAV_LAN : NAV_ITEMS;
  const { available: settingsAvailable, loading: settingsLoading } = useSettings();
  const handleLogout = async () => {
    await logoutAction();
    logout();
    window.location.assign("/login");
  };
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const activeItem = navItems.find((n) => n.id === activeView);
  // Aviso persistente mientras el PIN sea uno trivial (p. ej. 000000).
  const [weakPin, setWeakPin] = useState(false);
  useEffect(() => {
    getAdminPinStatus()
      .then((s) => setWeakPin(s.isWeak))
      .catch(() => setWeakPin(false));
  }, [activeView]);

  return (
    <div className="min-h-screen bg-background">
      {/* ── Sidebar (desktop) ── */}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-40 w-64 border-r border-sidebar-border bg-sidebar transition-transform lg:translate-x-0",
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        )}
      >
        <div className="flex h-full flex-col">
          {/* Logo y botón de cierre en móvil */}
          <div className="flex h-16 items-center justify-between border-b border-sidebar-border px-6">
            <div className="flex items-center gap-2">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-primary-foreground">
                <Shield className="size-5" strokeWidth={2} />
              </div>
              <div className="flex flex-col leading-none">
                <span className="font-display text-base text-sidebar-foreground">Estación Maestra</span>
                <span className="text-[10px] uppercase tracking-widest text-muted-foreground">{STATION_VERSION}</span>
              </div>
            </div>
            <Button
              variant="ghost"
              size="icon"
              className="lg:hidden h-8 w-8 text-sidebar-foreground/70 hover:text-sidebar-foreground hover:bg-sidebar-accent"
              onClick={() => setSidebarOpen(false)}
              aria-label="Cerrar menú"
            >
              <X className="size-5" />
            </Button>
          </div>

          {/* Selector de producto: todas las vistas se filtran por el producto elegido.
              Pro permanece en el catálogo/código, pausado. */}
          <div className="border-b border-sidebar-border px-4 py-3">
            <div className="flex flex-wrap gap-1" role="tablist" aria-label="Producto">
              {AVAILABLE_PRODUCTS.map((product) => {
                const selected = system === "clasico" && productId === product.id;
                return (
                  <button
                    key={product.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => {
                      setProductId(product.id);
                      if (system !== "clasico") {
                        setSystem("clasico");
                        onViewChange("dashboard");
                        setSidebarOpen(false);
                      }
                    }}
                    className={cn(
                      "rounded-md px-3 py-1.5 text-xs font-semibold transition-colors",
                      selected
                        ? "bg-primary text-primary-foreground"
                        : "bg-sidebar-accent/60 text-sidebar-foreground hover:bg-sidebar-accent"
                    )}
                  >
                    {product.short}
                  </button>
                );
              })}
              <button
                type="button"
                role="tab"
                aria-selected={system === "nube"}
                onClick={() => {
                  if (system !== "nube") {
                    setSystem("nube");
                    onViewChange("nube-accounts");
                    setSidebarOpen(false);
                  }
                }}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors",
                  system === "nube"
                    ? "bg-[#2b59c3] text-white"
                    : "bg-sidebar-accent/60 text-sidebar-foreground hover:bg-sidebar-accent"
                )}
              >
                <Cloud className="size-3.5" /> Nube
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={system === "lan"}
                onClick={() => {
                  if (system !== "lan") {
                    setSystem("lan");
                    onViewChange("lan-licenses");
                    setSidebarOpen(false);
                  }
                }}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors",
                  system === "lan"
                    ? "bg-emerald-600 text-white"
                    : "bg-sidebar-accent/60 text-sidebar-foreground hover:bg-sidebar-accent"
                )}
              >
                <Server className="size-3.5" /> LAN
              </button>
            </div>
            <p className="mt-2 px-1 text-[10px] leading-tight text-muted-foreground">
              {system === "nube"
                ? "Precios al Día Nube"
                : system === "lan"
                  ? "Precios al Día LAN (Offline Multi-caja)"
                  : productName(productId)}
            </p>
          </div>

          {/* Nav */}
          <nav className="flex-1 space-y-1 overflow-y-auto p-3">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeView === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => {
                    onViewChange(item.id);
                    setSidebarOpen(false);
                  }}
                  className={cn(
                    "w-full flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors text-left",
                    isActive
                      ? "bg-sidebar-primary text-sidebar-primary-foreground shadow-sm"
                      : "text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
                  )}
                >
                  <Icon className="size-4 shrink-0" strokeWidth={isActive ? 2.5 : 2} />
                  <div className="flex flex-col leading-tight min-w-0">
                    <span className="truncate">{item.label}</span>
                    {!isActive && (
                      <span className="text-[10px] text-muted-foreground truncate">{item.description}</span>
                    )}
                  </div>
                </button>
              );
            })}
          </nav>

          {/* User footer */}
          <div className="border-t border-sidebar-border p-3">
            <div className="flex items-center gap-3 rounded-lg px-3 py-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-primary/15 text-primary text-xs font-bold uppercase">
                {user?.name?.charAt(0) || "A"}
              </div>
              <div className="flex flex-col min-w-0 flex-1">
                <span className="text-sm font-medium truncate text-sidebar-foreground">{user?.name}</span>
                <span className="text-xs text-muted-foreground truncate" title={user?.email}>{user?.email}</span>
              </div>
              <Button
                variant="ghost"
                size="icon"
                onClick={handleLogout}
                className="h-8 w-8 text-muted-foreground hover:text-destructive"
                aria-label="Cerrar sesión"
              >
                <LogOut className="size-4" />
              </Button>
            </div>
          </div>
        </div>
      </aside>

      {/* Overlay (mobile) */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/40 backdrop-blur-sm lg:hidden"
          onClick={() => setSidebarOpen(false)}
          aria-hidden
        />
      )}

      {/* ── Main content ── */}
      <div className="lg:pl-64">
        {/* Topbar */}
        <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-border bg-background/80 backdrop-blur-xl px-4 lg:px-8">
          <Button
            variant="ghost"
            size="icon"
            className="lg:hidden"
            onClick={() => setSidebarOpen(true)}
            aria-label="Abrir menú"
          >
            <Menu className="size-5" />
          </Button>

          <div className="flex flex-col">
            <h1 className="font-display text-xl leading-none">{activeItem?.label}</h1>
            <p className="text-xs text-muted-foreground hidden sm:block">{activeItem?.description}</p>
          </div>

          <div className="ml-auto flex items-center gap-2">
            <NotificationBell onSeeAll={() => onViewChange("notifications")} />
          </div>
        </header>

        {/* Page content */}
        <main className="p-4 lg:p-8 max-w-7xl mx-auto">
          {weakPin && activeView !== "settings" && (
            <button
              type="button"
              onClick={() => onViewChange("settings")}
              className="mb-4 flex w-full items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-left text-sm"
            >
              <AlertTriangle className="size-4 shrink-0 text-destructive" />
              <span>
                <strong>El PIN de acceso es muy fácil de adivinar.</strong> Toca aquí para cambiarlo en Ajustes.
              </span>
            </button>
          )}
          {!settingsLoading && !settingsAvailable && activeView !== "settings" && (
            <div className="mb-4 flex w-full items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm">
              <AlertTriangle className="size-4 shrink-0 text-amber-600" />
              <span>
                <strong>No se pudieron leer los Ajustes.</strong> Se están usando precios y plazos por defecto, que pueden
                no coincidir con los que configuraste. Recarga la página; si sigue, revisa la base.
              </span>
            </div>
          )}
          {children}
        </main>
      </div>
    </div>
  );
}
