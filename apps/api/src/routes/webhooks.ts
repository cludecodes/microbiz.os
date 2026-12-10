import { Hono } from "hono";
import type { Env } from "../types";

/**
 * Provider webhook ingestion.
 *
 * Only the Gumroad Ping webhook remains (see `./gumroad.ts`). It authenticates
 * by seller id (+ optional HMAC signature) and confirms through the single
 * authoritative `confirmPayment` path, so it can never invent revenue.
 *
 * Bank / Raast / Payoneer have no machine webhook: a super admin reconciles
 * the real receipt through /api/admin/payments/:id/confirm (see admin.ts).
 *
 * Safepay and Lemon Squeezy are no longer offered — their old paths now 404.
 */
export const webhookRoutes = new Hono<{ Bindings: Env }>();
