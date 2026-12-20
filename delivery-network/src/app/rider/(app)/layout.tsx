import type { ReactNode } from "react";
import { AppShell } from "@/components/rider-v2/app-shell";

export const dynamic = "force-dynamic";

/**
 * Access control lives in the client shell: it resolves the session from either
 * the httpOnly cookie or the stored bearer token, and bounces to /signin on 401.
 * Keeping the gate client-side means sign-in keeps working in embedded frames
 * where cookies are dropped.
 */
export default function AppLayout({ children }: { children: ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
