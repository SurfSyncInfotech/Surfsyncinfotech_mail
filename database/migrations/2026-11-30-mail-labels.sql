-- SurfSync Mail: labels for real mail-server messages (webmail Phase 2, 2026-11-30).
-- Optional: the API creates this table automatically on first use. Safe to run more than once; only adds a table.

USE surfsync_mail;

CREATE TABLE IF NOT EXISTS mail_labels (
  mailbox VARCHAR(160) NOT NULL,
  message_id VARCHAR(64) NOT NULL,
  label VARCHAR(40) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (mailbox, message_id, label),
  KEY mail_labels_box (mailbox, label)
);

SELECT COUNT(*) AS tables_now FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE();
