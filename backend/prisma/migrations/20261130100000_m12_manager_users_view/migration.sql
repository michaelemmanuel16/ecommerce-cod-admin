-- M12-T15: the default Manager role can open the Staff page (read only): users:view. The seeded Manager role stores a copy of the grid in `permissions`,
-- so the new default does not reach it. Add 'view' to `users` ONLY for a seeded Manager role whose stored cells all still equal the old default
-- (users empty or missing; every other stored resource has the old default's actions, in any order). A role the owner edited is not touched. Data only.
WITH old_default(resource, actions) AS (
  VALUES
    ('orders', '["bulk_import","assign","update","view"]'::jsonb),
    ('customers', '["create","delete","export","update","view"]'::jsonb),
    ('products', '["view"]'::jsonb),
    ('financial', '["view"]'::jsonb),
    ('analytics', '["export","view"]'::jsonb),
    ('marketing', '["view"]'::jsonb),
    ('workflows', '["execute","view"]'::jsonb),
    ('settings', '[]'::jsonb),
    ('calls', '["view"]'::jsonb),
    ('gl', '["view"]'::jsonb),
    ('payouts', '["create","view"]'::jsonb),
    ('expenses', '["view_all"]'::jsonb),
    ('targets', '["view"]'::jsonb),
    ('messages', '["create","view"]'::jsonb),
    ('comments', '["create"]'::jsonb),
    ('reminders', '["create"]'::jsonb)
)
UPDATE "roles" r SET "permissions" = jsonb_set(r."permissions", '{users}', '["view"]'::jsonb, true)
WHERE r."preset_role" = 'manager' AND r."is_system" = false AND r."name" = 'Manager'
  AND jsonb_typeof(r."permissions") = 'object'
  AND COALESCE(r."permissions"->'users', '[]'::jsonb) = '[]'::jsonb
  AND NOT EXISTS (
    SELECT 1 FROM jsonb_each(r."permissions" - 'users') AS g(resource, actions)
    WHERE jsonb_typeof(g.actions) <> 'array'
       OR NOT EXISTS (
         SELECT 1 FROM old_default d
         WHERE d.resource = g.resource
           AND (SELECT COALESCE(jsonb_agg(e ORDER BY e), '[]'::jsonb) FROM jsonb_array_elements_text(d.actions) AS e)
             = (SELECT COALESCE(jsonb_agg(e ORDER BY e), '[]'::jsonb) FROM jsonb_array_elements_text(g.actions) AS e)
       )
  );
