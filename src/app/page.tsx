"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { AuthProvider, useAuth } from "@/lib/auth-context";
import { ProductProvider } from "@/lib/product-context";
import { AdminShell, type AdminView } from "@/components/admin-shell";
import { LoginView } from "@/components/login-view";
import { DashboardView } from "@/components/views/dashboard-view";
import { LicensesView } from "@/components/views/licenses-view";
import { DemosView } from "@/components/views/demos-view";
import { BackupsView } from "@/components/views/backups-view";
import { SubscriptionsView } from "@/components/views/subscriptions-view";
import { DevicesView } from "@/components/views/devices-view";
import { MessagesView } from "@/components/views/messages-view";
import { NotificationsView } from "@/components/views/notifications-view";
import { VisitsView } from "@/components/views/visits-view";
import { SettingsView } from "@/components/views/settings-view";
import { NubeView } from "@/components/views/nube-view";
import { LanView } from "@/components/views/lan-view";
import { SettingsProvider } from "@/lib/settings-context";
import { Loader2 } from "lucide-react";

function AdminAppInternal() {
  const { isAuthenticated, isLoading } = useAuth();
  const [activeView, setActiveView] = useState<AdminView>("dashboard");

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="size-8 animate-spin text-primary" />
      </div>
    );
  }

  // La autenticación la exige el proxy (src/proxy.ts); esta puerta
  // es defensa en profundidad por si el middleware se desactiva.
  if (!isAuthenticated) {
    return <LoginView />;
  }

  return (
    <ProductProvider>
      <SettingsProvider>
      <AdminShell activeView={activeView} onViewChange={setActiveView}>
        {activeView === "dashboard" && <DashboardView />}
        {activeView === "licenses" && <LicensesView />}
        {activeView === "demos" && <DemosView />}
        {activeView === "backups" && <BackupsView />}
        {activeView === "subscriptions" && <SubscriptionsView />}
        {activeView === "devices" && <DevicesView />}
        {activeView === "messages" && <MessagesView />}
        {activeView === "notifications" && <NotificationsView />}
        {activeView === "visits" && <VisitsView />}
        {activeView === "settings" && <SettingsView />}
        {activeView === "nube-accounts" && <NubeView mode="accounts" />}
        {activeView === "nube-devices" && <NubeView mode="devices" />}
        {activeView === "lan-licenses" && <LanView />}
      </AdminShell>
      </SettingsProvider>
    </ProductProvider>
  );
}

const AdminApp = dynamic(() => Promise.resolve(AdminAppInternal), {
  ssr: false,
  loading: () => (
    <div className="min-h-screen flex items-center justify-center bg-background">
      <Loader2 className="size-8 animate-spin text-primary" />
    </div>
  ),
});

export default function Home() {
  return (
    <AuthProvider>
      <AdminApp />
    </AuthProvider>
  );
}

