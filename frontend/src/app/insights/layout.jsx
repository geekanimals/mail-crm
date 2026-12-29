"use client";

// Insights area: only the admin and Insights logins get in (others go to their own page)
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, getToken, setRole } from "@/lib/api";
import AppShell from "@/components/insights/AppShell";
import { DataProvider } from "@/components/insights/DataProvider";
import { SessionProvider } from "@/components/insights/Session";
import { Tracker } from "@/app/portal/WorkProof";

export default function InsightsLayout({ children }) {
  const router = useRouter();
  const [me, setMe] = useState(null);

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }
    api("/api/auth/me")
      .then((r) => {
        setRole(r.role);
        if (r.role === "admin" || r.role === "insights") setMe({ user: r.user, role: r.role, tracked: !!r.tracked }); // tracked: an employee — work tracking keeps running here too
        else router.replace("/portal");
      })
      .catch(() => router.replace("/login"));
  }, [router]);

  if (!me) {
    return (
      <div style={s.loading}>
        <style>{"@keyframes ins-spin { to { transform: rotate(360deg) } }"}</style>
        <span style={s.spinner} />
      </div>
    );
  }

  return (
    <div style={s.page}>
      <SessionProvider value={me}>
        <DataProvider>
          <AppShell>{children}</AppShell>
          {me.tracked && <Tracker compact />}
        </DataProvider>
      </SessionProvider>
    </div>
  );
}

const s = {
  page: { color: "#17302b", minHeight: "100vh" },
  loading: { minHeight: "100vh", display: "grid", placeItems: "center", background: "#eef5f2" },
  spinner: {
    width: 34,
    height: 34,
    borderRadius: "50%",
    border: "3px solid rgba(45,106,95,0.14)",
    borderTopColor: "#2d6a5f",
    animation: "ins-spin .8s linear infinite",
  },
};
