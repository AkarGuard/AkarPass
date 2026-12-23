"use client";

import { useRouter } from "next/navigation";
import { LoginView } from "@akarpass/ui";
import { signIn, signOut, signUp } from "@akarpass/sync";
import * as vaultService from "@/lib/vault-service";

const authService = { signIn, signUp, signOut };

export default function LoginPage() {
  const router = useRouter();
  return (
    <LoginView
      authService={authService}
      vaultService={vaultService}
      navigate={(to) => router.push(to)}
    />
  );
}
