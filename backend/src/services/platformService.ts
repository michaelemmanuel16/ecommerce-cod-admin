import prisma, { TransactionClient } from '../utils/prisma';
import { AppError } from '../middleware/errorHandler';
import { redis } from '../middleware/cache.middleware';
import { SUBSCRIPTION_STATUS, PLAN_NAMES } from '../config/billing';
import { seedTenantDefaults } from './tenantDefaultsService';
import logger from '../utils/logger';
import * as Money from '../utils/money';
import { currencyForCountry } from '../utils/currency';

// ── Metrics ──────────────────────────────────────────────

export async function getPlatformMetrics() {
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

  const [totalTenants, activeTenants, suspendedTenants, activeUsers, plans] = await Promise.all([
    prisma.tenant.count(),
    prisma.tenant.count({ where: { subscriptionStatus: 'active' } }),
    prisma.tenant.count({ where: { subscriptionStatus: 'suspended' } }),
    prisma.user.count({ where: { lastLogin: { gte: thirtyDaysAgo }, isActive: true, isPlatformAdmin: false } }),
    prisma.plan.findMany({ where: { isActive: true } }),
  ]);

  // MRR in naira: count active tenants per plan, multiply by the price the plan is sold at.
  // A plan with no list price (Free, Enterprise) adds nothing.
  const tenantsByPlan = await prisma.tenant.groupBy({
    by: ['currentPlanId'],
    where: { subscriptionStatus: 'active', currentPlanId: { not: null } },
    _count: true,
  });

  const planMap = new Map(plans.map(p => [p.id, p]));
  const mrr = Money.sum(tenantsByPlan.map((group) => {
    const plan = planMap.get(group.currentPlanId!);
    return plan ? Money.mul(Money.orZero(plan.priceNGN), group._count) : Money.ZERO;
  }));

  return { totalTenants, activeTenants, suspendedTenants, mrr, activeUsers };
}

export async function getPlatformTrends(period: string) {
  const days = period === '90d' ? 90 : period === '1y' ? 365 : 30;
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  // Get all tenants (including those created before the period for cumulative count)
  const [tenantsBeforePeriod, tenantsDuringPeriod] = await Promise.all([
    prisma.tenant.count({ where: { createdAt: { lt: since } } }),
    prisma.tenant.findMany({
      where: { createdAt: { gte: since } },
      select: { createdAt: true },
      orderBy: { createdAt: 'asc' },
    }),
  ]);

  // Group new tenants by date
  const dataMap = new Map<string, { date: string; newTenants: number; totalTenants: number }>();
  const toDateKey = (d: Date) => d.toISOString().split('T')[0];

  for (const t of tenantsDuringPeriod) {
    const key = toDateKey(t.createdAt);
    const entry = dataMap.get(key) || { date: key, newTenants: 0, totalTenants: 0 };
    entry.newTenants++;
    dataMap.set(key, entry);
  }

  // Fill cumulative tenant count
  const sorted = Array.from(dataMap.values()).sort((a, b) => a.date.localeCompare(b.date));
  let running = tenantsBeforePeriod;
  for (const entry of sorted) {
    running += entry.newTenants;
    entry.totalTenants = running;
  }

  return { data: sorted };
}

// ── Tenant Management ────────────────────────────────────

export async function listTenants(params: {
  search?: string;
  plan?: string;
  status?: string;
  page?: number;
  limit?: number;
}) {
  const { search, plan, status, page = 1, limit = 20 } = params;
  const where: any = {};

  if (search) {
    where.OR = [
      { name: { contains: search, mode: 'insensitive' } },
      { slug: { contains: search, mode: 'insensitive' } },
    ];
  }
  if (plan) where.currentPlan = { name: plan };
  if (status) where.subscriptionStatus = status;

  const [tenants, total] = await Promise.all([
    prisma.tenant.findMany({
      where,
      include: {
        currentPlan: { select: { name: true, displayName: true } },
        _count: { select: { users: true, orders: true } },
      },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.tenant.count({ where }),
  ]);

  return { tenants, total, page, totalPages: Math.ceil(total / limit) };
}

export async function getTenantDetail(id: string) {
  const tenant = await prisma.tenant.findUnique({
    where: { id },
    include: {
      currentPlan: true,
      _count: { select: { users: true, orders: true } },
    },
  });
  if (!tenant) throw new AppError('Tenant not found', 404);

  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

  const [ordersThisMonth, revenue, adminUser] = await Promise.all([
    prisma.order.count({ where: { tenantId: id, createdAt: { gte: monthStart } } }),
    prisma.order.aggregate({
      where: { tenantId: id, createdAt: { gte: monthStart } },
      _sum: { totalAmount: true },
    }),
    prisma.user.findFirst({
      where: { tenantId: id, role: 'super_admin', isActive: true },
      select: { email: true, firstName: true, lastName: true },
      orderBy: { createdAt: 'asc' },
    }),
  ]);

  return {
    ...tenant,
    adminEmail: adminUser?.email ?? null,
    adminName: adminUser ? `${adminUser.firstName} ${adminUser.lastName}` : null,
    usage: {
      ordersThisMonth,
      revenueThisMonth: Money.orZero(revenue._sum.totalAmount),
      totalUsers: tenant._count.users,
    },
  };
}

export async function createTenant(data: {
  name: string;
  slug: string;
  planName?: string;
  region?: string;
  currency?: string;
}) {
  const existing = await prisma.tenant.findUnique({ where: { slug: data.slug } });
  if (existing) throw new AppError('Tenant slug already exists', 409);

  let currentPlanId: string | undefined;
  if (data.planName) {
    const plan = await prisma.plan.findUnique({ where: { name: data.planName } });
    if (!plan) throw new AppError(`Plan '${data.planName}' not found`, 404);
    currentPlanId = plan.id;
  }

  // The store currency is the one given, else the currency of the country given. Neither: the caller must say.
  const currency = data.currency || (data.region ? currencyForCountry(data.region) : null);
  if (!currency) throw new AppError('Give a currency, or a country to take it from', 400, 'CURRENCY_REQUIRED');

  const tenant = await prisma.tenant.create({
    data: {
      name: data.name,
      slug: data.slug,
      region: data.region,
      currency,
      currentPlanId,
      subscriptionStatus: 'active',
    },
    include: { currentPlan: true },
  });

  // A failed seed is logged, not fatal: the startup seed fills any gap
  await seedTenantDefaults(tenant.id).catch((err) => logger.error(`Seeding defaults failed for tenant ${tenant.id}:`, err));

  return tenant;
}

export async function updateTenant(id: string, data: {
  name?: string;
  slug?: string;
  region?: string;
  currency?: string;
  currentPlanId?: string | null;
  rateLimitEnabled?: boolean;
  rateLimitConfig?: { requestsPer15Min: number; burstPerSec: number } | null;
}) {
  const tenant = await prisma.tenant.findUnique({ where: { id } });
  if (!tenant) throw new AppError('Tenant not found', 404);

  if (data.slug && data.slug !== tenant.slug) {
    const existing = await prisma.tenant.findUnique({ where: { slug: data.slug } });
    if (existing) throw new AppError('Slug already in use', 409);
  }

  const updateData: any = { ...data };
  return prisma.tenant.update({
    where: { id },
    data: updateData,
    include: { currentPlan: true },
  });
}

export async function suspendTenant(id: string) {
  const tenant = await prisma.tenant.findUnique({ where: { id } });
  if (!tenant) throw new AppError('Tenant not found', 404);
  if (tenant.subscriptionStatus === SUBSCRIPTION_STATUS.SUSPENDED) {
    throw new AppError('Tenant is already suspended', 400);
  }

  return prisma.tenant.update({
    where: { id },
    data: { subscriptionStatus: SUBSCRIPTION_STATUS.SUSPENDED },
  });
}

export async function reactivateTenant(id: string) {
  const tenant = await prisma.tenant.findUnique({ where: { id } });
  if (!tenant) throw new AppError('Tenant not found', 404);
  if (tenant.subscriptionStatus !== SUBSCRIPTION_STATUS.SUSPENDED) {
    throw new AppError('Tenant is not suspended', 400);
  }

  return prisma.tenant.update({
    where: { id },
    data: { subscriptionStatus: SUBSCRIPTION_STATUS.ACTIVE },
  });
}

/**
 * Grant the admin-only Free plan to a tenant (comps / partners). Free is
 * Scale-level (unlimited caps) and never billed. `freeAccessExpiresAt` sets the
 * timeframe: a date = free until then, null/undefined = free forever. MAN-61 only
 * stores the field; the expiry lockout itself is evaluated by the enforcement
 * sibling, so granting Free here simply makes the tenant active + unlimited.
 */
export async function grantFreePlan(id: string, freeAccessExpiresAt?: Date | null) {
  const tenant = await prisma.tenant.findUnique({ where: { id } });
  if (!tenant) throw new AppError('Tenant not found', 404);

  const freePlan = await prisma.plan.findUnique({ where: { name: PLAN_NAMES.FREE } });
  if (!freePlan) throw new AppError('Free plan is not configured', 500);

  return prisma.tenant.update({
    where: { id },
    data: {
      currentPlanId: freePlan.id,
      subscriptionStatus: SUBSCRIPTION_STATUS.ACTIVE,
      freeAccessExpiresAt: freeAccessExpiresAt ?? null,
    },
    include: { currentPlan: true },
  });
}

/**
 * Delete every row of one tenant, then the tenant, inside the caller's transaction. Raw SQL bypasses the
 * soft-delete extension and clears the RESTRICT foreign keys to users first. Shared by platform delete-tenant
 * and the owner's delete-account.
 */
export async function purgeTenantRows(tx: Pick<TransactionClient, '$executeRaw'>, tenantId: string): Promise<void> {
  // 1. Delete records with RESTRICT FKs to users
  await tx.$executeRaw`DELETE FROM notifications WHERE user_id IN (SELECT id FROM users WHERE tenant_id = ${tenantId})`;
  await tx.$executeRaw`DELETE FROM audit_logs WHERE user_id IN (SELECT id FROM users WHERE tenant_id = ${tenantId})`;
  await tx.$executeRaw`DELETE FROM commission_entries WHERE tenant_id = ${tenantId}`;
  await tx.$executeRaw`DELETE FROM partner_settlements WHERE tenant_id = ${tenantId}`;
  await tx.$executeRaw`DELETE FROM payouts WHERE payee_id IN (SELECT id FROM users WHERE tenant_id = ${tenantId})`;
  await tx.$executeRaw`DELETE FROM calls WHERE sales_rep_id IN (SELECT id FROM users WHERE tenant_id = ${tenantId})`;
  await tx.$executeRaw`DELETE FROM agent_deposits WHERE agent_id IN (SELECT id FROM users WHERE tenant_id = ${tenantId})`;
  await tx.$executeRaw`DELETE FROM agent_collections WHERE agent_id IN (SELECT id FROM users WHERE tenant_id = ${tenantId})`;
  await tx.$executeRaw`DELETE FROM agent_balances WHERE agent_id IN (SELECT id FROM users WHERE tenant_id = ${tenantId})`;
  await tx.$executeRaw`DELETE FROM agent_stock WHERE agent_id IN (SELECT id FROM users WHERE tenant_id = ${tenantId})`;

  // 2. NULL out user FK columns on tenant-scoped tables to avoid RESTRICT violations on cascade
  await tx.$executeRaw`UPDATE orders SET created_by_id = NULL, customer_rep_id = NULL, delivery_agent_id = NULL WHERE tenant_id = ${tenantId}`;
  await tx.$executeRaw`UPDATE deliveries SET agent_id = NULL WHERE tenant_id = ${tenantId}`;
  await tx.$executeRaw`UPDATE inventory_shipments SET created_by_id = NULL WHERE tenant_id = ${tenantId}`;
  await tx.$executeRaw`UPDATE inventory_transfers SET from_agent_id = NULL, to_agent_id = NULL, created_by_id = NULL WHERE tenant_id = ${tenantId}`;
  await tx.$executeRaw`UPDATE journal_entries SET created_by = NULL, voided_by = NULL WHERE tenant_id = ${tenantId}`;

  // 3. Delete remaining tenant-scoped data in dependency order
  await tx.$executeRaw`DELETE FROM inventory_transfers WHERE tenant_id = ${tenantId}`;
  await tx.$executeRaw`DELETE FROM inventory_shipments WHERE tenant_id = ${tenantId}`;
  await tx.$executeRaw`DELETE FROM form_submissions WHERE form_id IN (SELECT id FROM checkout_forms WHERE tenant_id = ${tenantId})`;
  await tx.$executeRaw`DELETE FROM workflow_executions WHERE tenant_id = ${tenantId}`;
  await tx.$executeRaw`DELETE FROM workflows WHERE tenant_id = ${tenantId}`;
  await tx.$executeRaw`DELETE FROM webhook_configs WHERE tenant_id = ${tenantId}`;
  await tx.$executeRaw`DELETE FROM account_transactions WHERE tenant_id = ${tenantId}`;
  await tx.$executeRaw`DELETE FROM journal_entries WHERE tenant_id = ${tenantId}`;
  await tx.$executeRaw`DELETE FROM accounts WHERE tenant_id = ${tenantId}`;
  await tx.$executeRaw`DELETE FROM system_config WHERE tenant_id = ${tenantId}`;
  await tx.$executeRaw`DELETE FROM message_logs WHERE tenant_id = ${tenantId}`;

  // 4. Delete tenant: CASCADE handles orders, customers, products, partner_settlement_lines, etc.
  await tx.$executeRaw`DELETE FROM users WHERE tenant_id = ${tenantId}`;
  await tx.$executeRaw`DELETE FROM tenants WHERE id = ${tenantId}`;
}

export async function deleteTenant(id: string, confirmSlug: string) {
  const tenant = await prisma.tenant.findUnique({ where: { id } });
  if (!tenant) throw new AppError('Tenant not found', 404);
  if (tenant.slug !== confirmSlug) throw new AppError('Slug confirmation does not match', 400);

  await prisma.$transaction((tx) => purgeTenantRows(tx, id));

  return { deleted: true };
}

// ── Announcements ────────────────────────────────────────

export async function listAnnouncements() {
  return prisma.platformAnnouncement.findMany({ orderBy: { createdAt: 'desc' } });
}

export async function getActiveAnnouncements() {
  const now = new Date();
  return prisma.platformAnnouncement.findMany({
    where: {
      isActive: true,
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    orderBy: { createdAt: 'desc' },
  });
}

export async function createAnnouncement(data: {
  title: string;
  body: string;
  type?: string;
  expiresAt?: string;
  createdBy?: number;
}) {
  return prisma.platformAnnouncement.create({
    data: {
      title: data.title,
      body: data.body,
      type: data.type || 'info',
      expiresAt: data.expiresAt ? new Date(data.expiresAt) : null,
      createdBy: data.createdBy,
    },
  });
}

export async function deleteAnnouncement(id: string) {
  const announcement = await prisma.platformAnnouncement.findUnique({ where: { id } });
  if (!announcement) throw new AppError('Announcement not found', 404);
  await prisma.platformAnnouncement.delete({ where: { id } });
  return { deleted: true };
}

// ── System Health ────────────────────────────────────────

export async function getSystemHealth() {
  const uptime = process.uptime();

  let dbStatus = 'healthy';
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    dbStatus = 'unhealthy';
  }

  let redisStatus = 'healthy';
  let redisInfo: any = {};
  try {
    const info = await redis.info('memory');
    const clientInfo = await redis.info('clients');
    redisInfo = {
      memoryUsage: info.match(/used_memory_human:(.+)/)?.[1]?.trim(),
      connectedClients: clientInfo.match(/connected_clients:(\d+)/)?.[1],
    };
  } catch {
    redisStatus = 'unhealthy';
  }

  return {
    uptime: Math.round(uptime),
    database: { status: dbStatus },
    redis: { status: redisStatus, ...redisInfo },
  };
}
