-- "Paid from" for a new expense is Bank transfer, Cash, Card or Other. Adds two enum values only: no row changes.
-- Old rows keep `momo`, which stays in the enum and still shows as "Mobile money".
ALTER TYPE "ExpensePaidFrom" ADD VALUE IF NOT EXISTS 'card';
ALTER TYPE "ExpensePaidFrom" ADD VALUE IF NOT EXISTS 'other';
