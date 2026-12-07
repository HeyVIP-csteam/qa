-- Agent e-mail from ICX (read by "Sync teams from ICX"), shown on Agents & Teams instead of the Agent ID.
ALTER TABLE agents ADD COLUMN email TEXT;
