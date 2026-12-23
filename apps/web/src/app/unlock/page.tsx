"use client";

import { useRouter } from "next/navigation";
import { UnlockView } from "@akarpass/ui";
import { signOut } from "@akarpass/sync";
import * as vaultService from "@/lib/vault-service";

const authService = { signOut };

export default function UnlockPage() {
  const router = useRouter();
  return (
    <UnlockView
      authService={authService}
      vaultService={vaultService}
      navigate={(to) => router.push(to)}
    />
  );
}
