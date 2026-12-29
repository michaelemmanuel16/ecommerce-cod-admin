// Load environment variables FIRST before any other imports
import dotenv from 'dotenv';
dotenv.config();

// Sentry must be initialized before any other imports
import * as Sentry from '@sentry/node';
if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    // Staging runs with NODE_ENV=production; APP_ENV=staging keeps its errors apart from production's.
    environment: process.env.APP_ENV || process.env.NODE_ENV || 'development',
    tracesSampleRate: process.env.NODE_ENV === 'production' ? 0.1 : 0,
    sendDefaultPii: false,
    beforeSend(event) {
      // Scrub PII from request data before sending to Sentry
      if (event.request) {
        delete event.request.cookies;
        delete event.request.data;
        if (event.request.headers) {
          delete event.request.headers.authorization;
          delete event.request.headers.cookie;
        }
      }
      return event;
    },
  });
}

import 'express-async-errors';
import express, { Application } from 'express';
import http from 'http';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import fs from 'fs';
import path from 'path';
import { initializeSocket } from './sockets';
import { errorHandler, notFound } from './middleware/errorHandler';
import { apiLimiter, whatsappWebhookLimiter } from './middleware/rateLimiter';
import { requestTimeout } from './middleware/requestTimeout';
import logger from './utils/logger';
import { validateEnvironment } from './config/validateEnv';
import { setSocketInstance } from './utils/socketInstance';
import { validateGLAccountCodes } from './config/glAccounts';
import { derivePlatformOrigin } from './utils/corsOrigins';
import { forEachTenant } from './utils/tenantLoop';

// Routes
import authRoutes from './routes/authRoutes';
import userRoutes from './routes/userRoutes';
import customerRoutes from './routes/customerRoutes';
import productRoutes from './routes/productRoutes';
import orderRoutes from './routes/orderRoutes';
import deliveryRoutes from './routes/deliveryRoutes';
import deliveryPartnerRoutes from './routes/deliveryPartnerRoutes';
import { getProofPhoto } from './controllers/deliveryProofPhotoController';
import financialRoutes from './routes/financialRoutes';
import findingRoutes from './routes/findingRoutes';
import partnerSettlementRoutes from './routes/partnerSettlementRoutes';
import payoutRoutes from './routes/payoutRoutes';
import workflowRoutes from './routes/workflowRoutes';
import webhookRoutes from './routes/webhookRoutes';
import { importJsonError } from './controllers/webhookController';
import analyticsRoutes from './routes/analyticsRoutes';
import kpiRoutes from './routes/kpiRoutes';
import dashboardRoutes from './routes/dashboardRoutes';
import reportRoutes from './routes/reportRoutes';
import repRoutes from './routes/repRoutes';
import notificationRoutes from './routes/notificationRoutes';
import inboxRoutes from './routes/inboxRoutes';
import aiActionRoutes from './routes/aiActionRoutes';
import reminderRoutes from './routes/reminderRoutes';
import threadRoutes, { commentRoutes } from './routes/threadRoutes';
import healthRoutes from './routes/health.routes';
import uploadRoutes from './routes/uploadRoutes';
import adminRoutes from './routes/adminRoutes';
import checkoutFormRoutes from './routes/checkoutFormRoutes';
import publicOrderRoutes from './routes/publicOrderRoutes';
import publicContactRoutes from './routes/publicContactRoutes';
import unsubscribeRoutes from './routes/unsubscribeRoutes';
import callRoutes from './routes/callRoutes';
import glRoutes from './routes/glRoutes';
import agentReconciliationRoutes from './routes/agentReconciliationRoutes';
import agentInventoryRoutes from './routes/agentInventoryRoutes';
import inventoryRoutes from './routes/inventoryRoutes';
import shipmentRoutes from './routes/shipmentRoutes';
import whatsappRoutes from './routes/whatsappRoutes';
import connectionSettingsRoutes from './routes/connectionSettingsRoutes';
import metaAdsRoutes from './routes/metaAdsRoutes';
import smsRoutes from './routes/smsRoutes';
import emailRoutes from './routes/emailRoutes';
import paystackRoutes from './routes/paystackRoutes';
import paymentRoutes from './routes/paymentRoutes';
import { registerLedgerPoster } from './services/payments/ledgerPoster';
import paymentConnectionRoutes from './routes/paymentConnectionRoutes';
import communicationRoutes from './routes/communicationRoutes';
import messageRoutes from './routes/messageRoutes';
import messageReadRoutes from './routes/messageReadRoutes';
import connectionsRoutes from './routes/connectionsRoutes';
import conversationRoutes from './routes/conversationRoutes';
import messageTemplateRoutes from './routes/messageTemplateRoutes';
import onboardingRoutes from './routes/onboardingRoutes';
import referenceRoutes from './routes/referenceRoutes';
import locationRoutes from './routes/locationRoutes';
import fxRoutes from './routes/fxRoutes';
import marketingRoutes from './routes/marketingRoutes';
import billingRoutes from './routes/billingRoutes';
import platformRoutes from './routes/platformRoutes';
import mcpKeyRoutes from './routes/mcpKeyRoutes';
import roleRoutes from './routes/roleRoutes';
import staffRoutes from './routes/staffRoutes';
import targetRoutes from './routes/targetRoutes';
import rewardRoutes from './routes/rewardRoutes';
import leaderboardRoutes from './routes/leaderboardRoutes';
import badgeRoutes from './routes/badgeRoutes';
import periodCloseRoutes from './routes/periodCloseRoutes';
import auditRoutes from './routes/auditRoutes';
import navRoutes from './routes/navRoutes';
import searchRoutes from './routes/searchRoutes';
import mcpHttpTransport from './mcp/httpTransport';
import { closeRateLimiter } from './mcp/rateLimiter';
import { verifyWebhook, handleWebhook } from './controllers/whatsappController';
import { handleOAuthCallback, stopCleanupInterval } from './controllers/whatsappOAuthController';
import { callback as metaAdsOAuthCallback } from './controllers/metaAdsController';
import { scheduleTokenRefresh } from './services/whatsappTokenRefreshService';
import { seedTenantDefaults } from './services/tenantDefaultsService';
import { TRUSTED_PROXIES } from './config/trustedProxies';
import { assignUsersToPositionRoles } from './services/systemRoleService';
import { GLAccountService } from './services/glAccountService';
import cron from 'node-cron';

// Initialize queue workers
import { setupWorkflowOutboxCron } from './queues/workflowQueue';
import { setupWorkflowSchedules } from './queues/workflowSchedule';
import { registerWorkflowListeners } from './services/workflowService';
import { registerCustomerStatsListeners } from './services/customerStatsService';
import { registerDashboardCacheListeners } from './services/dashboardService';
import './queues/emailCampaignQueue';

import { setupAgingCron } from './queues/agingQueue';
import { setupFxRateCron } from './queues/fxRateQueue';
import { setupMetaPullCron } from './queues/metaPullQueue';
import { setupMetaCapiEventCron } from './queues/metaCapiEventQueue';
import { setupFinancialReconciliationCron } from './queues/financialReconciliationQueue';
import { setupLedgerCheckCron } from './queues/ledgerCheckQueue';
import { setupStockCheckCron } from './queues/stockCheckQueue';
import { setupPeriodCloseCron } from './queues/periodCloseQueue';
import { setupMessageCleanupCron } from './queues/messageCleanupQueue';
import { setupConnectionEventCleanupCron } from './queues/connectionEventCleanupQueue';
import { setupAiActionCron } from './queues/aiActionQueue';
import { setupReminderCron } from './queues/reminderQueue';
import { setupPendingCheckoutCleanupCron } from './queues/pendingCheckoutCleanupQueue';
import * as Money from './utils/money';
import { primeStoreSettings } from './services/storeSettingsService';

// Validate environment variables before starting server
try {
  validateEnvironment();
  logger.info('Environment variables validated successfully');
} catch (error) {
  logger.error('Environment validation failed:', error);
  process.exit(1);
}

// Validate GL account codes before starting server
try {
  validateGLAccountCodes();
  logger.info('GL account codes validated successfully');
} catch (error) {
  logger.error('GL account code validation failed:', error);
  process.exit(1);
}

// Workflows run from the order state machine's events (order.created, order.status_changed)
registerWorkflowListeners();
// Customer stats are rebuilt from the same events (F-357)
registerCustomerStatsListeners();
// The Dashboard cache (30 s) is dropped on the same events (M3-T10)
registerDashboardCacheListeners();

const app: Application = express();
const server = http.createServer(app);
const PORT = process.env.PORT || 3000;

// Initialize Socket.io
export const io = initializeSocket(server);

// Register Socket.io instance for global access (workflow queues, etc.)
setSocketInstance(io);

// Middleware
/**
 * SECURITY: Helmet Configuration
 *
 * All Helmet protections are enabled by default (CSP, frameguard, etc.).
 * For public checkout routes (/api/public/*), we selectively remove
 * the X-Frame-Options header to allow iframe embedding.
 */
app.use(helmet());
app.use(compression());

// CORS for public API routes - allow all origins for embedding
app.use('/api/public', cors({
  origin: '*', // Allow embedding from any domain
  credentials: false, // No credentials needed for public routes
  methods: ['GET', 'POST'],
  allowedHeaders: ['Content-Type']
}));

// Remove X-Frame-Options header for public routes to allow iframe embedding
app.use('/api/public', (_req, res, next) => {
  res.removeHeader('X-Frame-Options');
  next();
});

// CORS for protected routes - restricted to frontend URL only
// Trust proxy - we are behind nginx reverse proxy
// SECURITY: Trust only our own nginx and Cloudflare's edge ranges. Using `true` trusts ALL proxies,
// allowing attackers to spoof X-Forwarded-For and bypass rate limiting. `req.ip` is the address Cloudflare saw.
app.set("trust proxy", TRUSTED_PROXIES);

// M0-T24: money in API responses is a string with 2 decimals. Every Prisma.Decimal in a res.json body goes
// through Money.jsonReplacer, so no route formats money by hand.
app.set("json replacer", Money.jsonReplacer);

const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:5173';
const platformUrl = process.env.PLATFORM_URL || derivePlatformOrigin(frontendUrl);
// Transitional: during the app.codadminpro.com cutover, keep the old apex origin
// allowed so both the apex-served and app-served SPA work. Unset once migrated.
const legacyFrontendUrl = process.env.LEGACY_FRONTEND_URL;
if (legacyFrontendUrl) {
  logger.warn(
    `CORS: transitional LEGACY_FRONTEND_URL is active (${legacyFrontendUrl}). ` +
      `Unset it once the app.codadminpro.com migration has settled.`
  );
}

app.use(cors({
  origin: [
    frontendUrl,
    ...(platformUrl ? [platformUrl] : []),
    ...(legacyFrontendUrl ? [legacyFrontendUrl] : []),
  ],
  credentials: true,
}));

app.use(express.json({
  limit: '10mb',
  // Preserve raw body buffer on webhook routes for HMAC signature verification
  verify: (req: any, _res, buf) => {
    if (req.originalUrl?.startsWith('/api/whatsapp/webhook') ||
        req.originalUrl?.startsWith('/api/paystack/webhook') ||
        req.originalUrl?.startsWith('/api/payments/webhook') ||
        req.originalUrl?.startsWith('/api/paystack/platform-webhook')) {
      req.rawBody = buf;
    }
  },
}));
// A body that is not JSON on the public webhook import URLs: 400 with the place of the error, and a failed log row.
app.use(importJsonError);
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

app.use(requestTimeout(30000));
// tenantRateLimiter is applied per-route after authenticate (in route files), not globally.

// Request logging (sanitized - no auth headers or sensitive data)
app.use((req, _res, next) => {
  // Sanitize user-agent to prevent log injection
  const userAgent = req.get('user-agent')?.substring(0, 200) || 'unknown';

  logger.info(`${req.method} ${req.path}`, {
    ip: req.ip,
    userAgent: userAgent.replace(/[^\x20-\x7E]/g, ''), // Remove non-printable chars
    // Never log: Authorization, Cookie, or sensitive headers
  });
  next();
});

// Serve static files from uploads directory with security headers
app.use('/uploads', (_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', 'inline');
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'");
  next();
}, express.static(path.join(__dirname, '../uploads')));

// Health check routes (without rate limiting for monitoring)
app.use('/', healthRoutes);

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/admin', apiLimiter, adminRoutes);
app.use('/api/users', apiLimiter, userRoutes);
app.use('/api/customers', apiLimiter, customerRoutes);
app.use('/api/products', apiLimiter, productRoutes);
app.use('/api/orders', apiLimiter, orderRoutes);
// Signed photo link (M4-T20): no bearer token, so it is registered before the authenticated delivery routes
app.get('/api/deliveries/proof-photo/:deliveryId', apiLimiter, getProofPhoto);
app.use('/api/deliveries', apiLimiter, deliveryRoutes);
app.use('/api/delivery-partners', apiLimiter, deliveryPartnerRoutes);
app.use('/api/financial', apiLimiter, financialRoutes);
app.use('/api/findings', apiLimiter, findingRoutes);
app.use('/api/partner-settlements', apiLimiter, partnerSettlementRoutes);
app.use('/api/payouts', apiLimiter, payoutRoutes);
app.use('/api/gl', apiLimiter, glRoutes);
app.use('/api/workflows', apiLimiter, workflowRoutes);
app.use('/api/webhooks', apiLimiter, webhookRoutes);
app.use('/api/analytics', apiLimiter, analyticsRoutes);
app.use('/api/kpi', apiLimiter, kpiRoutes);
app.use('/api/dashboard', apiLimiter, dashboardRoutes);
app.use('/api/reports', apiLimiter, reportRoutes);
app.use('/api/rep', apiLimiter, repRoutes);
app.use('/api/notifications', apiLimiter, notificationRoutes);
app.use('/api/inbox', apiLimiter, inboxRoutes);
app.use('/api/ai-actions', apiLimiter, aiActionRoutes);
app.use('/api/reminders', apiLimiter, reminderRoutes);
app.use('/api/threads', apiLimiter, threadRoutes);
app.use('/api/comments', apiLimiter, commentRoutes);
app.use('/api/upload', apiLimiter, uploadRoutes);
app.use('/api/checkout-forms', apiLimiter, checkoutFormRoutes);
app.use('/api/calls', apiLimiter, callRoutes);
app.use('/api/agent-reconciliation', apiLimiter, agentReconciliationRoutes);
app.use('/api/agent-inventory', apiLimiter, agentInventoryRoutes);
app.use('/api/inventory', apiLimiter, inventoryRoutes);
app.use('/api/shipments', apiLimiter, shipmentRoutes);
// WhatsApp webhook endpoints — dedicated high-limit rate limiter (1000/15min prod)
// bypasses apiLimiter (500/15min) since Meta sends bursts of status callbacks
app.get('/api/whatsapp/webhook', whatsappWebhookLimiter, verifyWebhook);
app.post('/api/whatsapp/webhook', whatsappWebhookLimiter, handleWebhook);
// WhatsApp OAuth callback — unauthenticated (CSRF state validates the request)
app.get('/api/whatsapp/oauth/callback', apiLimiter, handleOAuthCallback);
// Admin endpoints use standard rate limiter
app.use('/api/whatsapp', apiLimiter, whatsappRoutes);
// Meta Ads OAuth callback — unauthenticated (CSRF state validates the request)
app.get('/api/meta-ads/oauth/callback', apiLimiter, metaAdsOAuthCallback);
app.use('/api/meta-ads', apiLimiter, metaAdsRoutes);
app.use('/api/sms', apiLimiter, smsRoutes);
app.use('/api/settings', apiLimiter, connectionSettingsRoutes);
app.use('/api/email', apiLimiter, emailRoutes);
app.use('/api/paystack', apiLimiter, paystackRoutes);
app.use('/api/payments', apiLimiter, paymentRoutes);
app.use('/api/payment-connections', apiLimiter, paymentConnectionRoutes);
app.use('/api/communications', apiLimiter, communicationRoutes);
app.use('/api/messages', apiLimiter, messageRoutes);
app.use('/api/messages', apiLimiter, messageReadRoutes);
app.use('/api/connections', apiLimiter, connectionsRoutes);
app.use('/api/conversations', apiLimiter, conversationRoutes);
app.use('/api/message-templates', apiLimiter, messageTemplateRoutes);
app.use('/api/onboarding', apiLimiter, onboardingRoutes);
app.use('/api/reference', apiLimiter, referenceRoutes);
app.use('/api/locations', apiLimiter, locationRoutes);
app.use('/api/fx', apiLimiter, fxRoutes);
app.use('/api/marketing', apiLimiter, marketingRoutes);
app.use('/api/billing', apiLimiter, billingRoutes);
app.use('/api/platform', platformRoutes);
app.use('/api/mcp-keys', apiLimiter, mcpKeyRoutes);
app.use('/api/roles', apiLimiter, roleRoutes);
app.use('/api/staff', apiLimiter, staffRoutes);
app.use('/api/targets', apiLimiter, targetRoutes);
app.use('/api/rewards', apiLimiter, rewardRoutes);
app.use('/api/leaderboard', apiLimiter, leaderboardRoutes);
app.use('/api/badges', apiLimiter, badgeRoutes);
app.use('/api/period-close', apiLimiter, periodCloseRoutes);
app.use('/api/audit-log', apiLimiter, auditRoutes);
app.use('/api/nav', apiLimiter, navRoutes);
app.use('/api/search', apiLimiter, searchRoutes);

// MCP Streamable HTTP transport (auth via API key in Authorization header)
app.use('/mcp', apiLimiter, mcpHttpTransport);

// Public routes (no authentication required).
// Mount the more specific unsubscribe path first so it isn't shadowed.
app.use('/api/public/unsubscribe', unsubscribeRoutes);
app.use('/api/public/contact', publicContactRoutes);
app.use('/api/public', publicOrderRoutes);

// Root route
app.get('/', (_req, res) => {
  res.json({
    message: 'E-commerce COD Admin API',
    version: '1.0.0',
    endpoints: {
      auth: '/api/auth',
      users: '/api/users',
      customers: '/api/customers',
      products: '/api/products',
      orders: '/api/orders',
      deliveries: '/api/deliveries',
      financial: '/api/financial',
      workflows: '/api/workflows',
      webhooks: '/api/webhooks',
      analytics: '/api/analytics',
      notifications: '/api/notifications',
      upload: '/api/upload',
      checkoutForms: '/api/checkout-forms',
      whatsapp: '/api/whatsapp',
      public: '/api/public'
    }
  });
});

// Error handling
app.use(notFound);
// Sentry error handler must be before custom error handler
if (process.env.SENTRY_DSN) {
  Sentry.setupExpressErrorHandler(app);
}
app.use(errorHandler);

// Start server only if not in test environment
if (process.env.NODE_ENV !== 'test') {
  server.listen(PORT, async () => {
    logger.info(`Server running on port ${PORT}`);
    logger.info(`Environment: ${process.env.NODE_ENV || 'development'}`);

    // Every tenant's own time zone and country, before any job runs; refreshed every 5 minutes (a settings change on another instance).
    await primeStoreSettings();
    setInterval(() => { void primeStoreSettings(); }, 5 * 60 * 1000).unref();

    // Book settled online payments to the ledger (F-406). Registered once.
    registerLedgerPoster();

    // Drain the workflow trigger outbox every 30 s (M9-T21)
    await setupWorkflowOutboxCron();

    // One repeat job per schedule workflow, then the late catch-up (M9-T22)
    await setupWorkflowSchedules();

    // Setup Agent Aging Cron Job
    await setupAgingCron();

    // Setup daily FX rate refresh (M1-T30)
    await setupFxRateCron();

    // Setup daily Meta Ads pull (M8-T06)
    await setupMetaPullCron();

    // Setup Meta CAPI Confirmed / Delivered event sender, every 5 minutes (M8b-T07)
    await setupMetaCapiEventCron();

    // Setup Financial Reconciliation Cron Job
    await setupFinancialReconciliationCron();

    // Setup nightly order-versus-ledger check (M1-T28)
    await setupLedgerCheckCron();

    // Setup nightly product-total versus stock-levels check (M4-T17)
    await setupStockCheckCron();

    // Setup month close: day 1 at 03:00 UTC, the month that ended (M6-T10)
    await setupPeriodCloseCron();

    // Setup Message Log Cleanup Cron Job
    await setupMessageCleanupCron();
    await setupConnectionEventCleanupCron();

    // Expire old AI proposals and stuck confirms, hourly (M12-T02)
    await setupAiActionCron();

    // Setup reminder due job: every minute (M9-T18)
    await setupReminderCron();

    // Setup abandoned Paystack pending-checkout cleanup
    await setupPendingCheckoutCleanupCron();

    // Daily GL balance verification at 02:00 AM
    cron.schedule('0 2 * * *', async () => {
      logger.info('Running daily GL balance verification...');
      try {
        // Once per tenant, each inside its own tenant context
        await forEachTenant('GL balance verification', async (tenantId) => {
          const result = await GLAccountService.verifyAllAccountBalances();
          if (result.unbalanced.length > 0) {
            logger.error('GL balance verification found discrepancies', {
              tenantId,
              totalAccounts: result.totalAccounts,
              unbalancedCount: result.unbalanced.length,
              maxDifference: result.maxDifference.toFixed(4),
              unbalanced: result.unbalanced.map(u => ({ code: u.code, difference: u.difference.toFixed(4) }))
            });
          } else {
            logger.info(`GL balance verification passed for tenant ${tenantId}: ${result.totalAccounts} accounts verified`);
          }
        });
      } catch (err) {
        logger.error('GL balance verification cron failed', { error: err });
      }
    });

    // Daily cleanup of old upload files at 03:00 AM
    cron.schedule('0 3 * * *', async () => {
      logger.info('Running daily upload cleanup...');
      try {
        const uploadsDir = path.join(__dirname, '../uploads');
        try { await fs.promises.access(uploadsDir); } catch { return; }
        const files = await fs.promises.readdir(uploadsDir);
        const cutoff = Date.now() - (60 * 24 * 60 * 60 * 1000);
        let deleted = 0;
        for (const file of files) {
          const filePath = path.join(uploadsDir, file);
          const stat = await fs.promises.stat(filePath);
          if (stat.isFile() && stat.mtimeMs < cutoff) {
            await fs.promises.unlink(filePath);
            deleted++;
          }
        }
        logger.info(`Upload cleanup complete: deleted ${deleted} files older than 60 days`);
      } catch (error) {
        logger.error('Upload cleanup failed:', error);
      }
    });

    // Seed each tenant's defaults (chart of accounts, email templates).
    // One tenant failing is logged; the others still run and the server stays up.
    try {
      await forEachTenant('startup seed', async (tenantId) => {
        await seedTenantDefaults(tenantId);
        // A person made outside the app (a seed script, a copied database) holds no role: the role cards read Vacant and the
        // people table shows none. Give each the role of their base role (F-1155). Adds missing rows only; idempotent.
        await assignUsersToPositionRoles(tenantId);
      });
    } catch (error: any) {
      logger.error('Startup seed finished with failures:', error?.message ?? error);
    }

    // Schedule WhatsApp OAuth token refresh (daily at 01:00)
    scheduleTokenRefresh();

    logger.info(`Socket.io initialized`);
    console.log(`
    ╔═══════════════════════════════════════════════════════════════╗
    ║                                                               ║
    ║   E-commerce COD Admin API                                   ║
    ║   Server running on: http://localhost:${PORT}                   ║
    ║   Environment: ${process.env.NODE_ENV || 'development'}                                      ║
    ║                                                               ║
    ╚═══════════════════════════════════════════════════════════════╝
    `);
  });
}

// Graceful shutdown
const shutdown = async (signal: string) => {
  logger.info(`${signal} signal received: closing HTTP server`);

  // Set a force-kill timeout
  const forceKillTimeout = setTimeout(() => {
    logger.error('Could not close connections in time, forcefully shutting down');
    process.exit(1);
  }, 5000);

  try {
    // 0. Stop OAuth cleanup interval
    stopCleanupInterval();

    // 1. Close Socket.io connections
    if (io) {
      logger.info('Closing Socket.io connections...');
      io.close();
    }

    // 2. Close HTTP server
    server.close(() => {
      logger.info('HTTP server closed');

      // 3. Close the MCP rate limiter's Redis connection (fail-open, so an error here is only logged)
      closeRateLimiter().catch((error) => logger.error('Error closing the rate limiter:', error));

      // 4. Disconnect from database
      import('./utils/prisma').then(({ default: prismaBase }) => {
        prismaBase.$disconnect().finally(() => {
          logger.info('Database disconnected');
          clearTimeout(forceKillTimeout);
          process.exit(0);
        });
      });
    });
  } catch (error) {
    logger.error('Error during shutdown:', error);
    process.exit(1);
  }
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// Unhandled rejection handler
process.on('unhandledRejection', (reason, promise) => {
  logger.error('Unhandled Rejection at:', {
    promise,
    reason: reason instanceof Error ? reason.message : reason,
    stack: reason instanceof Error ? reason.stack : undefined
  });
});

export default app;
