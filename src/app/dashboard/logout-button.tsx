"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { GlassButton } from "@home-network/liquid-glass";

export function LogoutButton() {
  const router = useRouter();
  const [loading, setLoading] = useState(false);

  async function handleLogout() {
    if (loading) return;
    setLoading(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      router.replace("/login");
      router.refresh();
    } finally {
      setLoading(false);
    }
  }

  return (
    <GlassButton
      size="sm"
      disabled={loading}
      onClick={() => {
        void handleLogout();
      }}
    >
      {loading ? "正在退出…" : "退出登录"}
    </GlassButton>
  );
}
