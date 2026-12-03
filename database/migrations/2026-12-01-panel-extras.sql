-- SurfSync Mail: panel and webmail extras (2026-12-01).
-- Adds: webmail_labels, webmail_folders, messages.folder_id, email_forwarding_rules.keep_copy.
-- Optional: the API creates all of these automatically on first use. Safe to run more than once; only adds, never removes.

USE surfsync_mail;

CREATE TABLE IF NOT EXISTS webmail_labels (
  id VARCHAR(32) NOT NULL PRIMARY KEY,
  user_id VARCHAR(32) NOT NULL,
  name VARCHAR(40) NOT NULL,
  color VARCHAR(20) NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  UNIQUE KEY webmail_labels_name (user_id, name)
);

CREATE TABLE IF NOT EXISTS webmail_folders (
  id VARCHAR(32) NOT NULL PRIMARY KEY,
  mailbox VARCHAR(160) NOT NULL,
  name VARCHAR(60) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  UNIQUE KEY webmail_folders_name (mailbox, name)
);

CREATE TABLE IF NOT EXISTS email_forwarding_rules (
  id VARCHAR(32) NOT NULL PRIMARY KEY,
  domain_id VARCHAR(32) NULL,
  mailbox_id VARCHAR(32) NULL,
  source_pattern VARCHAR(200) NOT NULL,
  destination_email VARCHAR(160) NOT NULL,
  status ENUM('active','suspended') NOT NULL DEFAULT 'active',
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  KEY forwarding_domain (domain_id),
  KEY forwarding_mailbox (mailbox_id)
);

-- messages.folder_id (custom folder of a message kept in the database), only if missing.
SET @sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'messages' AND COLUMN_NAME = 'folder_id') = 0,
  'ALTER TABLE messages ADD COLUMN folder_id VARCHAR(32) NULL',
  'SELECT ''messages.folder_id already exists'' AS note'
);
PREPARE step FROM @sql; EXECUTE step; DEALLOCATE PREPARE step;

-- email_forwarding_rules.keep_copy (1 = keep a copy in the mailbox), only if missing.
SET @sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'email_forwarding_rules' AND COLUMN_NAME = 'keep_copy') = 0,
  'ALTER TABLE email_forwarding_rules ADD COLUMN keep_copy TINYINT(1) NOT NULL DEFAULT 1',
  'SELECT ''email_forwarding_rules.keep_copy already exists'' AS note'
);
PREPARE step FROM @sql; EXECUTE step; DEALLOCATE PREPARE step;

SELECT COUNT(*) AS tables_now FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE();
