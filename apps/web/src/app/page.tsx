"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { getAccountSession } from "@akarpass/sync";

/**
 * Root page: redirect to /vault if authenticated, otherwise /login.
 */
export default function RootPage() {
  const router = useRouter();

  useEffect(() => {
    router.replace(getAccountSession() ? "/vault" : "/login");
  }, [router]);

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        height: "100vh",
        background: "var(--color-bg)",
      }}
    >
      <div style={{ color: "var(--color-text-muted)", fontSize: 14 }}>
        Loading AkarPass...
      </div>
    </div>
  );
}
