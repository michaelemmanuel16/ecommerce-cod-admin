# CLAUDE.md

This file provides guidance to Claude Code when working with this repository.

---

## Critical Workflow Rules

### Read these first

- `docs/PRODUCT.md` — what the product is, the plans and prices, the business rules
- `docs/DESIGN.md` — the UI rules
- `docs/SECURITY.md` — the security rules (it wins over `docs/development/SECURITY_GUIDE.md`)
- `.claude/skills/verify/SKILL.md` — how to check a change before you call it done

### Verify before pushing

After completing any change:
1. Run the `verify` skill (build, lint, tests, and the app in a browser for UI changes) and show the output
2. Push only to a feature branch, then open a pull request to `develop`
3. Never push to `main` or `develop`. Never merge a pull request. The owner merges.

In a local session, **stop and wait for explicit user approval before running `git push`**. In a cloud session, push the feature branch and open the pull request without asking.

### Autonomous task execution

Work tasks to **total completion** before reporting back:
1. Implement the change
2. Verify with all relevant checks:
   - `npm run build` (TypeScript)
   - `npm run lint` (ESLint)
   - `npm test` (unit/integration tests)
   - Browser automation via agent-browser / mcp__claude-in-chrome tools when UI changes are involved
3. If any check fails, fix the error and re-verify — repeat until all checks pass
4. Only then summarise the completed work and, if a git push is needed, wait for approval

**Exceptions — always pause and ask before continuing:**
- Ambiguous or conflicting requirements
- Destructive operations (drop table, force-push, delete files)
- Tasks that require credentials or secrets not already in memory

---

## Project Overview

E-Commerce Cash-on-Delivery (COD) Admin Dashboard - A full-stack TypeScript application for managing COD orders, deliveries, customer relationships, and financial reconciliation.

**Project Structure:**
```
ecommerce-cod-admin/
├── backend/          # Node.js/Express REST API with PostgreSQL/Prisma
├── frontend/         # React/Vite SPA with TypeScript
├── e2e/              # Playwright E2E tests
├── docs/             # Project documentation
├── scripts/          # Utility scripts (deploy, backup, etc.)
├── k8s/              # Kubernetes deployment configs
├── nginx/            # Nginx reverse proxy configs
├── monitoring/       # Monitoring and observability configs
└── .claude/          # Claude Code configurations
```

## Git Worktree Configuration

**Worktree Directory:** `.worktrees/` (project-local, hidden)

When using git worktrees for isolated development:
- Create worktrees in `.worktrees/` directory (already in `.gitignore`)
- Copy `.env` files from main workspace to worktree after creation
- Install dependencies in both backend and frontend
- Verify tests pass before beginning work

## Git Workflow & Deployment

**IMPORTANT: Always follow this workflow when making changes.**

### Branch Strategy
```
feature/* → develop (staging) → main (production)
```

**Branches:**
- `main` - Production (app at https://app.codadminpro.com; https://codadminpro.com is the public landing) - **Never push directly**
- `develop` - Staging (https://staging.codadminpro.com) - **Use PRs only**
- `feature/*` - Feature branches (create from develop)

### Standard Workflow

**1. Start new work:**
```bash
git checkout develop && git pull
git checkout -b feature/descriptive-name
```

**2. Make changes and commit:**
```bash
git add .
git commit -m "feat: Description of changes"
git push -u origin feature/descriptive-name
```

**3. Deploy to staging (test first):**
- Create PR on GitHub: `feature/descriptive-name` → `develop`
- Merge PR → Auto-deploys to staging
- Test at: https://staging.codadminpro.com

**4. Deploy to production (after testing):**
- Create PR on GitHub: `develop` → `main`
- Merge PR → Auto-deploys to production
- Verify at: https://app.codadminpro.com (the app; https://codadminpro.com serves the public landing page)

### Commit Conventions
- `feat:` New feature
- `fix:` Bug fix
- `refactor:` Code refactoring
- `test:` Add/update tests
- `docs:` Documentation
- `chore:` Maintenance

### Deployment URLs
- Production App: https://app.codadminpro.com (main branch) — SPA + API, same-origin
- Public Landing: https://codadminpro.com (apex; serves the marketing/landing page, redirects app paths to app.codadminpro.com, still proxies /api, /uploads, /form, /mcp, /socket.io for webhooks + embedded checkout)
- Platform Admin: https://platform.codadminpro.com
- Staging Frontend: https://staging.codadminpro.com (develop branch)
- Staging Backend: https://staging.codadminpro.com/api (develop branch)

### Rules
✅ Always create feature branches from `develop`
✅ Always test in staging before production
✅ Always use PRs (never push directly to main/develop)
❌ Never skip staging deployment
❌ Never commit secrets or .env files
❌ Never force push to main/develop

### Platform admin (`is_platform_admin = true`)

Platform admins manage all tenants via `/api/platform/*`. Distinct from `super_admin` (which is per-tenant since refactor `465bc81`).

To create or promote a platform admin:

```bash
# Env-driven (CI / one-off ops)
PLATFORM_ADMIN_EMAIL=... PLATFORM_ADMIN_PASSWORD=... npm run create-platform-admin

# Interactive
npm run create-platform-admin
```

Promote-or-create: if the email already exists, the user is promoted (`is_platform_admin=true`, `tenant_id=null`); otherwise a new row is created. Run inside the backend container or against the same `DATABASE_URL`.

CORS auto-allows `https://platform.<frontend-host>` derived from `FRONTEND_URL`. Set `PLATFORM_URL` only to override (e.g., a non-`platform.*` admin subdomain).

## Quick Start

### Manual Setup

```bash
# Backend setup
cd backend
npm install
cp .env.example .env           # Edit with your database credentials
npm run prisma:migrate
npm run seed:fixture           # Loads the sample data
npm run dev                    # Runs on port 3000

# Frontend setup (new terminal)
cd frontend
npm install
# Create .env with: VITE_API_URL=http://localhost:3000
npm run dev                    # Runs on port 5173
```

### Docker Setup (Recommended)

```bash
# Start development environment (PostgreSQL + Redis + Backend + Frontend)
./scripts/start-dev.sh

# Or use docker-compose directly
docker-compose -f docker-compose.dev.yml up -d

# Production deployment
./scripts/deploy.sh

# Access: http://localhost:5173
```

## Development Commands

### Backend (port 3000)

```bash
cd backend

# Development
npm run dev
npm run build
npm start
npm run lint

# Database (Prisma)
npm run prisma:generate
npm run prisma:migrate
npm run prisma:migrate -- --name description
npm run prisma:studio
npm run seed:fixture           # Loads the sample data

# Testing
npm test
npm run test:unit
npm run test:integration
npm run test:coverage
npm run test:performance
npm test -- <filename>
```

### Frontend (port 5173)

```bash
cd frontend

# Development
npm run dev
npm run build
npm run preview
npm run lint
npm run check:design           # Design token, contrast and static checks

# Testing
npm test
npm run test:ui
npm run test:coverage
```

### E2E Tests (root directory)

```bash
npm run test:e2e
npm run test:e2e:ui
npm run test:e2e:debug
npm run test:e2e:report
npm run test:e2e:auth
npm run test:e2e:orders
npm run test:e2e:kanban
npm run test:e2e:customers
npm run test:e2e:realtime
```

## Architecture

### Backend

**Layered Structure:**
- **Routes** (`src/routes/*.ts`) - Express route definitions
- **Controllers** (`src/controllers/*.ts`) - Request/response handling, validation
- **Services** (`src/services/*.ts`) - Business logic, database operations
- **Middleware** (`src/middleware/*.ts`) - Auth, rate limiting, error handling
- **Utils** (`src/utils/*.ts`) - JWT, crypto, logging, validators
- **Queues** (`src/queues/*.ts`) - Bull/Redis background jobs

**Key Technologies:**
- PostgreSQL + Prisma ORM (with tenant isolation extension)
- JWT authentication with refresh tokens (includes tenantId claim)
- Socket.io for real-time updates
- Bull + Redis for job queues (workflow automation)
- Sentry for error tracking and performance monitoring
- Express rate limiting, one limiter per route type (`src/middleware/rateLimiter.ts`); limits are relaxed when `NODE_ENV` is development or test
- Per-tenant rate limiting via Redis sliding window (opt-in per tenant)

**Database Models:**
- Tenant, Plan (multi-tenant SaaS)
- User (7 roles: super_admin, admin, manager, sales_rep, inventory_manager, delivery_agent, accountant)
- Order, Customer, Product, OrderItem
- Delivery, DeliveryProof
- Account, JournalEntry, AccountTransaction, Transaction, Expense (GL/financial)
- AgentBalance, AgentStock, AgentCollection, AgentDeposit, InventoryShipment, InventoryTransfer
- Workflow, WorkflowExecution
- WebhookConfig, Notification, CheckoutForm
- MessageLog, SmsTemplate
- PlatformAnnouncement (cross-tenant, managed by platform admin)
- SystemConfig (per-tenant integration credentials and business settings)

**Order Status Flow:**
```
pending_confirmation → confirmed → preparing → ready_for_pickup
  → out_for_delivery → delivered

Can branch to: cancelled, returned, failed_delivery
```

**Multi-Tenant Architecture:**
- Shared-DB row-level isolation via `tenantId` on all business tables
- Prisma extension (`prismaExtensions.ts`) auto-injects tenantId into all queries
- AsyncLocalStorage (`tenantContext.ts`) propagates tenant scope from JWT
- Cache keys include tenantId to prevent cross-tenant data leaks
- FK constraints with CASCADE delete on all tenant_id columns
- Platform admin (`isPlatformAdmin: true`) bypasses tenant scoping with `tenantId: null`
- Permissions cache is keyed per-tenant to prevent cross-tenant leakage

**API Endpoints:**
- `/api/auth` - Authentication (login, register, refresh, register-tenant, delete-account)
- `/api/admin` - Admin panel (user management, settings)
- `/api/users` - User CRUD
- `/api/customers` - Customer management
- `/api/products` - Product catalog
- `/api/orders` - Order management
- `/api/deliveries` - Delivery tracking
- `/api/financial` - Financial reconciliation
- `/api/workflows` - Automation workflows
- `/api/webhooks` - External integrations
- `/api/analytics` - Analytics and reports
- `/api/checkout-forms` - Public checkout form builder
- `/api/billing` - Subscription plans and upgrades
- `/api/onboarding` - Tenant setup wizard
- `/api/communications` - SMS/WhatsApp messaging
- `/api/platform` - Platform admin (metrics, tenant CRUD, announcements, health)
- `/api/public` - Public endpoints (no auth required)

### Frontend

**State Management (Zustand):**
- `authStore` - User session, JWT tokens (localStorage)
- `ordersStore` - Orders, filters, CRUD
- `customerRepsStore` - Rep performance tracking
- `deliveryAgentsStore` - Delivery agent management
- `financialStore` - Financial reconciliation
- `analyticsStore` - Analytics data
- `workflowStore` - Workflow automation
- `inboxStore` - Inbox
- `configStore` - Tenant settings
- `shellStore` - App shell state
- `previewStore` - Preview state
- `platformStore` - Platform admin state
- `productsStore` - Product catalog

**API Layer:**
- `services/api.ts` - Axios client with auth/refresh/error interceptors
- `services/*.service.ts` - Type-safe API methods per resource
- Auto-handles token refresh on 401

**UI Stack:**
- React Router v6 - Protected routes
- Hand-written UI components with design tokens (`frontend/src/components/ui`)
- React Flow - Workflow builder
- @dnd-kit - Drag-and-drop Kanban
- Socket.io - Real-time updates
- React Hook Form + Zod - Form validation
- Recharts - Analytics charts

**Pages:**
- Dashboard, Orders (List), Customers, Products
- Delivery Agents, Customer Reps, Financial, Analytics
- Workflows, Checkout Forms, Settings
- Public Checkout (unauthenticated, embeddable)
- Public Pricing page (unauthenticated)
- Platform Admin: Dashboard, Tenants, Tenant Detail, Announcements (isPlatformAdmin only)

**Special Features:**
- **Public Checkout Forms**: Create embeddable checkout forms for COD orders
  - No authentication required for customers
  - Configurable packages and upsells
  - Ghana regions and cities support
  - Embeddable via iframe or direct link
  - See `frontend/PUBLIC_CHECKOUT_FILES.md` for implementation details

## Important Conventions

### Environment Variables

**Backend** (`.env`):
- `DATABASE_URL` - PostgreSQL connection string
- `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD` - Redis connection (default: localhost:6379)
- `JWT_SECRET` - Access token secret
- `JWT_REFRESH_SECRET` - Refresh token secret
- `NODE_ENV` - development | production (affects rate limits)
- `FRONTEND_URL` - CORS origin (default: http://localhost:5173)
- `SENTRY_DSN` - Sentry error tracking DSN (optional)
- `SAAS_SIGNUP_ENABLED` - `true` opens tenant signup. On for staging (`docker-compose.staging.yml`), off for production
- `PROVIDER_ENCRYPTION_KEY` - AES key for encrypting provider credentials

**Frontend** (`.env`):
- `VITE_API_URL` - Backend URL (default: http://localhost:3000)
- `VITE_SENTRY_DSN` - Sentry error tracking DSN (optional)
- `VITE_SAAS_SIGNUP_ENABLED` - Build-time; must match the backend `SAAS_SIGNUP_ENABLED` (`frontend-ci.yml` sets it by branch)

### Database Migrations

**Always:**
1. Modify `prisma/schema.prisma`
2. Run `npm run prisma:generate`
3. Run `npm run prisma:migrate -- --name descriptive_name`
4. Never edit migration files manually

**Performance:**
- Database has optimized indexes for common queries
- See `backend/DATABASE_OPTIMIZATION_SUMMARY.md` for index strategy
- Run `npm run test:performance` to verify query performance
- Target: <100ms for simple queries, <500ms for complex queries

### Authentication in Routes

```typescript
// Require login
router.get('/protected', authenticate, handler);

// Require specific role
router.delete('/admin-only', authenticate, authorize(['admin', 'super_admin']), handler);
```

### Adding New API Endpoints

1. Define route in `backend/src/routes/*.routes.ts`
2. Create controller in `backend/src/controllers/*.ts`
3. Add service method in `backend/src/services/*.ts`
4. Create frontend service in `frontend/src/services/*.service.ts`
5. Add store method if needed in `frontend/src/stores/*.ts`

### Frontend API Calls

**Always:**
- Use service methods, never raw `fetch` or `axios`
- Services auto-include auth token
- Errors auto-show toast (except 401 → refresh/redirect)

```typescript
// Good
await ordersService.getOrders(filters);

// Bad
await axios.get('/api/orders');
```

### Real-Time Updates

- Socket.io auto-connects in stores
- Backend emits events after mutations
- Frontend listeners update state automatically
- Events: `order:created`, `order:updated`, `order:status_changed`, `delivery:updated`

### Workflow Automation

**Implementation:**
- Bull + Redis for job queues
- Visual workflow builder using React Flow
- Trigger types: order_created, status_change, payment_received, time_based, manual, webhook
- Action types: send_sms, send_email, update_order, assign_agent, add_tag, wait, http_request

**Files:**
- `backend/src/services/workflowService.ts` - Workflow execution logic
- `backend/src/queues/workflowQueue.ts` - Background job processing
- `frontend/src/pages/WorkflowWizard.tsx` - Workflow builder (step wizard)

**Creating workflows:**
1. Define trigger conditions (e.g., order status changes to "confirmed")
2. Add actions to execute (e.g., send email, assign to agent)
3. Configure action parameters (templates, conditions)
4. Test and activate workflow

## Testing

See Development Commands section for test commands.

**Backend (Jest):**
- `src/__tests__/unit/` - Unit tests (mock Prisma)
- `src/__tests__/integration/` - Integration tests (real DB)
- `src/__tests__/mocks/` - Test mocks

**Frontend (Vitest):**
- Vitest + Testing Library
- Mock API calls with MSW
- Colocate tests with components

## Key Files Reference

**Backend:**
- `prisma/schema.prisma` - Database schema
- `src/server.ts` - Express app setup
- `src/middleware/auth.ts` - Authentication (sets tenant context via AsyncLocalStorage)
- `src/utils/prismaExtensions.ts` - Tenant isolation + soft delete Prisma extensions
- `src/utils/tenantContext.ts` - AsyncLocalStorage for tenant scope propagation
- `src/middleware/cache.ts` - Response cache (tenant-aware keys)
- `src/sockets/index.ts` - Socket.io setup
- `src/queues/workflowQueue.ts` - Background jobs
- `src/services/platformService.ts` - Platform admin business logic
- `src/middleware/platformAuth.ts` - Platform admin auth (requirePlatformAdmin)
- `src/middleware/tenantRateLimiter.ts` - Per-tenant rate limiting

**Frontend:**
- `src/services/api.ts` - Axios interceptor
- `src/stores/authStore.ts` - Session management
- `src/stores/platformStore.ts` - Platform admin state
- `src/App.tsx` - Route definitions
- `src/types/index.ts` - TypeScript types


## Development Guidelines

- Frontend: use the hand-written components in `components/ui` and the design tokens
- Backend: Keep business logic in services
- Always validate with Zod
- Type everything with TypeScript
- Test critical paths
- Be concise - no unnecessary docs
- **Before committing/pushing**: Always run `./scripts/validate-workflows.sh` to ensure all GitHub Actions workflows are valid and will pass CI/CD

## Gotchas

- Backend Jest does not exit by itself. Always use `--forceExit` and a time limit, and write the output to a log file.
- `.claude/` is in `.gitignore`. Use `git add -f <path>` to stage a file there.
- A pre-push hook (`scripts/pre-push-check.sh`) runs lint, type checks, backend unit tests and workflow validation. In a new worktree, run `npm ci` in `backend` and `frontend` (and `npx prisma generate` in `backend`) before the first push.
- Both CI workflows deploy staging through `.github/workflows/deploy-staging.yml`. Add a new staging secret there, once.
- Never place test orders on staging. Staging sends real SMS and pixel events.

## Checking your work

Use the project `verify` skill (`.claude/skills/verify/SKILL.md`) for every change. Production is read-only.
