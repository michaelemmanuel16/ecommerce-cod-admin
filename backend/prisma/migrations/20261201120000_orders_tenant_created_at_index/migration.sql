-- The orders list sorts by created_at (then id) inside one tenant. With only separate tenant_id and created_at indexes the
-- planner could read and sort every order of the tenant on a wide range ("All time", date sort flipped). Additive: one index.
-- Undo: DROP INDEX "orders_tenant_id_created_at_id_idx";

-- CreateIndex
CREATE INDEX "orders_tenant_id_created_at_id_idx" ON "orders"("tenant_id", "created_at", "id");
