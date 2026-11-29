-- M12-T15 D10: comment_add and reminder_create run with no confirm for every non-admin role. Add the two switch keys (ROLE_TOOLS) to the
-- no-confirm list of each role that is not an Admin agent role (the seeded Owner or Admin) and not a system role (Legacy MCP, set in code).
-- A key already there is not added twice. Data only. The role screen can turn the confirm back on (removes the key).
UPDATE "roles" SET "confirm_free_tools" =
  COALESCE("confirm_free_tools", ARRAY[]::TEXT[])
  || ARRAY(SELECT k FROM unnest(ARRAY['comment_add', 'reminder_create']) AS k WHERE NOT (k = ANY(COALESCE("confirm_free_tools", ARRAY[]::TEXT[]))))
WHERE "is_system" = false
  AND NOT (("name" = 'Owner' AND "preset_role" = 'super_admin') OR ("name" = 'Admin' AND "preset_role" = 'admin'));
