-- People to tag in each group's message ({tags}), e.g. "@ivenlim4577 @abdullahpkr202": different per group.
ALTER TABLE notify_targets ADD COLUMN tags TEXT;
