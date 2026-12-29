-- A rule can be checked in some currencies only (e.g. the greeting rule in PKR: INR sends the welcome in the workflow).
-- NULL = every currency.
ALTER TABLE sop_rules ADD COLUMN currencies TEXT;
