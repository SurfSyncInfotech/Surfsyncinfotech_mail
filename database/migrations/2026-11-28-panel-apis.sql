-- SurfSync Mail: panel API additions (2026-11-28).
-- Optional: the API applies the same changes automatically on first use.
-- Running this by hand first lets you review it and see any error before the new build goes live.
-- Safe to run more than once. It only adds tables and columns; it does not drop or rewrite data,
-- except that messages that existed before the is_read column are marked read once.
-- Back up first:  mysqldump surfsync_mail > surfsync_mail_before_panel_apis.sql

USE surfsync_mail;

DROP PROCEDURE IF EXISTS surfsync_add_column;
DELIMITER //
CREATE PROCEDURE surfsync_add_column(IN tbl VARCHAR(64), IN col VARCHAR(64), IN def VARCHAR(255))
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = tbl AND COLUMN_NAME = col
  ) THEN
    SET @ddl = CONCAT('ALTER TABLE `', tbl, '` ADD COLUMN `', col, '` ', def);
    PREPARE stmt FROM @ddl;
    EXECUTE stmt;
    DEALLOCATE PREPARE stmt;
    IF tbl = 'messages' AND col = 'is_read' THEN
      UPDATE messages SET is_read = 1;
    END IF;
  END IF;
END //
DELIMITER ;

-- Sessions: logout, password change, login activity
CALL surfsync_add_column('users', 'company_id', 'VARCHAR(32) NULL');
CALL surfsync_add_column('users', 'token_version', 'INT NOT NULL DEFAULT 0');
CALL surfsync_add_column('users', 'last_login_at', 'DATETIME(3) NULL');
CALL surfsync_add_column('users', 'password_changed_at', 'DATETIME(3) NULL');
CALL surfsync_add_column('users', 'phone', 'VARCHAR(20) NULL');

CREATE TABLE IF NOT EXISTS revoked_tokens (
  token_hash CHAR(64) NOT NULL PRIMARY KEY,
  user_id VARCHAR(32) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  KEY revoked_user (user_id),
  KEY revoked_expiry (expires_at)
);

-- Webmail flags (only if the messages table exists already)
SET @has_messages = (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'messages');
DROP PROCEDURE IF EXISTS surfsync_message_flags;
DELIMITER //
CREATE PROCEDURE surfsync_message_flags()
BEGIN
  IF @has_messages > 0 THEN
    CALL surfsync_add_column('messages', 'is_read', 'TINYINT(1) NOT NULL DEFAULT 0');
    CALL surfsync_add_column('messages', 'is_starred', 'TINYINT(1) NOT NULL DEFAULT 0');
    CALL surfsync_add_column('messages', 'is_important', 'TINYINT(1) NOT NULL DEFAULT 0');
    CALL surfsync_add_column('messages', 'labels', 'JSON NULL');
    CALL surfsync_add_column('messages', 'updated_at', 'DATETIME(3) NULL');
  END IF;
END //
DELIMITER ;
CALL surfsync_message_flags();
DROP PROCEDURE surfsync_message_flags;

-- Columns other modules add on first use
CALL surfsync_add_column('domains', 'verified_at', 'DATETIME(3) NULL');
CALL surfsync_add_column('domains', 'dns_json', 'JSON NULL');
CALL surfsync_add_column('domains', 'private_key', 'TEXT NULL');
CALL surfsync_add_column('mailboxes', 'storage_gb', 'INT NULL');
CALL surfsync_add_column('mailboxes', 'used_bytes', 'BIGINT NULL');

CREATE TABLE IF NOT EXISTS contacts (
  id VARCHAR(32) NOT NULL PRIMARY KEY,
  user_id VARCHAR(32) NOT NULL,
  company_id VARCHAR(32) NULL,
  name VARCHAR(120) NOT NULL,
  email VARCHAR(160) NULL,
  phone VARCHAR(20) NULL,
  organization VARCHAR(120) NULL,
  notes TEXT NULL,
  favorite TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  KEY contacts_user (user_id, name),
  KEY contacts_email (user_id, email)
);

CREATE TABLE IF NOT EXISTS calendar_events (
  id VARCHAR(32) NOT NULL PRIMARY KEY,
  user_id VARCHAR(32) NOT NULL,
  company_id VARCHAR(32) NULL,
  title VARCHAR(200) NOT NULL,
  description TEXT NULL,
  location VARCHAR(200) NULL,
  start_at DATETIME(3) NOT NULL,
  end_at DATETIME(3) NOT NULL,
  all_day TINYINT(1) NOT NULL DEFAULT 0,
  color VARCHAR(20) NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  KEY events_user_time (user_id, start_at)
);

CREATE TABLE IF NOT EXISTS user_settings (
  user_id VARCHAR(32) NOT NULL PRIMARY KEY,
  signature TEXT NULL,
  preferences JSON NULL,
  updated_at DATETIME(3) NOT NULL
);

CREATE TABLE IF NOT EXISTS platform_settings (
  setting_key VARCHAR(80) NOT NULL PRIMARY KEY,
  setting_value JSON NOT NULL,
  updated_by VARCHAR(32) NULL,
  updated_at DATETIME(3) NOT NULL
);

-- Already in schema.sql (with foreign keys). Created here without them only if missing.
CREATE TABLE IF NOT EXISTS mailbox_aliases (
  id VARCHAR(32) NOT NULL PRIMARY KEY,
  mailbox_id VARCHAR(32) NOT NULL,
  alias_email VARCHAR(160) NOT NULL,
  status ENUM('active','suspended') NOT NULL DEFAULT 'active',
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  UNIQUE KEY mailbox_aliases_email (alias_email),
  KEY mailbox_aliases_mailbox (mailbox_id)
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id VARCHAR(32) NOT NULL PRIMARY KEY,
  user_id VARCHAR(32) NULL,
  company_id VARCHAR(32) NULL,
  action VARCHAR(100) NOT NULL,
  entity_type VARCHAR(50) NOT NULL,
  entity_id VARCHAR(32) NULL,
  old_values JSON NULL,
  new_values JSON NULL,
  ip_address VARCHAR(45) NULL,
  user_agent VARCHAR(500) NULL,
  created_at DATETIME(3) NOT NULL,
  KEY audit_user (user_id),
  KEY audit_company (company_id),
  KEY audit_date (created_at)
);

DROP PROCEDURE surfsync_add_column;
