import { z } from "zod";
import { NextRequest } from "next/server";
import { ApiError, E, makeRouter, route, type Route } from "@/lib/http";
import { adminRoutes } from "@/modules/api-admin";
import {
  authenticateAdminIntegration,
  authenticateAdminIntegrationService,
  verifySuperAdminCredentials,
  type AdminIntegrationAuth,
  type AdminIntegrationServiceAuth,
} from "@/modules/admin-integration-auth";

type A = AdminIntegrationAuth;

/**
 * Separate signed bridge for Marketplace Ops. It reuses the existing admin
 * route definitions verbatim so business logic, RBAC and audit stay in the
 * Rider backend; only the authentication boundary changes.
 */
const routes: Route<A>[] = (adminRoutes as Route<A>[]).map((r) => {
  if (r.method === "POST" && r.pattern === "auth/login") {
    return route<A>("POST", r.pattern, async () => {
      throw E.forbidden("Browser admin login is not available on the integration bridge", "USE_ADMIN_API");
    }, r.opts);
  }
  if (r.method === "POST" && r.pattern === "auth/logout") {
    return route<A>("POST", r.pattern, async () => ({ ok: true }), r.opts);
  }
  return r;
});

const verifyRoutes: Route<AdminIntegrationServiceAuth>[] = [
  route<AdminIntegrationServiceAuth>("POST", "auth/verify", async (c) => {
    const b = parse(z.object({ email: z.string().email().max(200), password: z.string().min(1).max(200) }), c.body);
    const admin = await verifySuperAdminCredentials(b.email, b.password, c.ip);
    return { admin };
  }, {}),
];

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    const details = result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
    throw new ApiError(400, "VALIDATION_ERROR", "Invalid request", details);
  }
  return result.data;
}

export async function handleAdminIntegration(req: NextRequest, ctx: { params: Promise<{ path?: string[] }> }) {
  const segs = (await ctx.params).path ?? [];
  if (req.method === "POST" && segs.join("/") === "auth/verify") {
    return makeRouter<AdminIntegrationServiceAuth>(verifyRoutes, authenticateAdminIntegrationService, "admin-integration-service")(req, ctx);
  }
  return makeRouter<A>(routes, authenticateAdminIntegration, "admin-integration")(req, ctx);
}
