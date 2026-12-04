import { z } from "zod";

export type RuleKind = "BASE" | "PER_KM" | "PEAK" | "CAMPAIGN" | "CANCELLATION";

export type CompRule = {
  id: string;
  name: string;
  kind: RuleKind;
  params: Record<string, unknown>;
  priority: number;
  active: boolean;
  serviceAreaId?: string | null;
  startsAt?: Date | null;
  endsAt?: Date | null;
};

export type CompOutcome = "DELIVERED" | "CANCELLED_AFTER_ACCEPT" | "FAILED_CUSTOMER_FAULT";

export type CompContext = {
  outcome: CompOutcome;
  deliveryDistanceM: number;
  pickupDistanceM?: number;
  at: Date;
  serviceAreaId?: string | null;
  utcOffsetMinutes?: number;
};

export type CompLine = { ruleId: string; kind: RuleKind; label: string; amountPaise: number };
export type CompResult = { totalPaise: number; lines: CompLine[] };

export const ruleParamSchemas = {
  BASE: z.object({ amountPaise: z.number().int().min(0).max(1_000_000) }),
  PER_KM: z.object({
    ratePaisePerKm: z.number().int().min(0).max(100_000),
    freeKm: z.number().min(0).max(50).default(0),
    includePickupDistance: z.boolean().default(true),
    capPaise: z.number().int().min(0).optional(),
  }),
  PEAK: z.object({
    daysOfWeek: z.array(z.number().int().min(0).max(6)).optional(),
    startHour: z.number().int().min(0).max(23),
    endHour: z.number().int().min(1).max(24),
    flatPaise: z.number().int().min(0).default(0),
    multiplierBps: z.number().int().min(0).max(30000).default(0),
  }),
  CAMPAIGN: z.object({ flatPaise: z.number().int().min(0).max(1_000_000) }),
  CANCELLATION: z.object({ amountPaise: z.number().int().min(0).max(1_000_000) }),
} as const;

export function validateRuleParams(kind: RuleKind, params: unknown) {
  return ruleParamSchemas[kind].parse(params) as Record<string, unknown>;
}

function localParts(at: Date, offsetMin: number) {
  const d = new Date(at.getTime() + offsetMin * 60_000);
  return { hour: d.getUTCHours(), dow: d.getUTCDay() };
}

function inWindow(rule: CompRule, at: Date) {
  if (!rule.active) return false;
  if (rule.startsAt && at < rule.startsAt) return false;
  if (rule.endsAt && at > rule.endsAt) return false;
  return true;
}

/** Pure, deterministic compensation calculation from configured rules. */
export function computeCompensation(rules: CompRule[], ctx: CompContext): CompResult {
  const offset = ctx.utcOffsetMinutes ?? 330;
  const applicable = rules
    .filter((r) => inWindow(r, ctx.at))
    .filter((r) => !r.serviceAreaId || !ctx.serviceAreaId || r.serviceAreaId === ctx.serviceAreaId)
    .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));

  const lines: CompLine[] = [];

  if (ctx.outcome !== "DELIVERED") {
    for (const r of applicable.filter((x) => x.kind === "CANCELLATION")) {
      const p = ruleParamSchemas.CANCELLATION.parse(r.params);
      if (p.amountPaise > 0) lines.push({ ruleId: r.id, kind: r.kind, label: r.name, amountPaise: p.amountPaise });
    }
    return { totalPaise: lines.reduce((s, l) => s + l.amountPaise, 0), lines };
  }

  let core = 0;
  for (const r of applicable.filter((x) => x.kind === "BASE")) {
    const p = ruleParamSchemas.BASE.parse(r.params);
    lines.push({ ruleId: r.id, kind: r.kind, label: r.name, amountPaise: p.amountPaise });
    core += p.amountPaise;
  }
  for (const r of applicable.filter((x) => x.kind === "PER_KM")) {
    const p = ruleParamSchemas.PER_KM.parse(r.params);
    const meters = ctx.deliveryDistanceM + (p.includePickupDistance ? ctx.pickupDistanceM ?? 0 : 0);
    const billableKm = Math.max(0, meters / 1000 - p.freeKm);
    let amt = Math.round(billableKm * p.ratePaisePerKm);
    if (p.capPaise !== undefined) amt = Math.min(amt, p.capPaise);
    if (amt > 0) {
      lines.push({ ruleId: r.id, kind: r.kind, label: r.name, amountPaise: amt });
      core += amt;
    }
  }
  const { hour, dow } = localParts(ctx.at, offset);
  for (const r of applicable.filter((x) => x.kind === "PEAK")) {
    const p = ruleParamSchemas.PEAK.parse(r.params);
    if (p.daysOfWeek && !p.daysOfWeek.includes(dow)) continue;
    if (!(hour >= p.startHour && hour < p.endHour)) continue;
    const amt = p.flatPaise + Math.round((core * p.multiplierBps) / 10000);
    if (amt > 0) lines.push({ ruleId: r.id, kind: r.kind, label: r.name, amountPaise: amt });
  }
  for (const r of applicable.filter((x) => x.kind === "CAMPAIGN")) {
    const p = ruleParamSchemas.CAMPAIGN.parse(r.params);
    if (p.flatPaise > 0) lines.push({ ruleId: r.id, kind: r.kind, label: r.name, amountPaise: p.flatPaise });
  }
  return { totalPaise: lines.reduce((s, l) => s + l.amountPaise, 0), lines };
}
