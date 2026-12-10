-- Which currencies (ICX workspaces: INR, PKR) an account may see. NULL = all.
-- The owner (super_admin) always sees all. Existing accounts keep seeing all until changed in Users.
ALTER TABLE users ADD COLUMN currencies TEXT;
