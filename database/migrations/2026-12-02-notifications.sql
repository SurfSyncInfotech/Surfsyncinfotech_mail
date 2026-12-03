-- SurfSync Mail: notifications for super admins and company admins (2026-12-02).
-- Creates the notifications table if it does not exist, and adds the data column (extra details for the panel) if missing.
-- Optional: the API does this automatically on first use. Safe to run more than once; only adds, never removes.

USE surfsync_mail;

CREATE TABLE IF NOT EXISTS notifications (
  id VARCHAR(32) NOT NULL PRIMARY KEY,
  user_id VARCHAR(32) NULL,
  company_id VARCHAR(32) NULL,
  type VARCHAR(50) NOT NULL,
  title VARCHAR(200) NOT NULL,
  message TEXT NOT NULL,
  status ENUM('unread','read','archived') NOT NULL DEFAULT 'unread',
  priority ENUM('low','normal','high','urgent') NOT NULL DEFAULT 'normal',
  action_url VARCHAR(500) NULL,
  created_at DATETIME(3) NOT NULL,
  read_at DATETIME(3) NULL,
  KEY notifications_user (user_id),
  KEY notifications_company (company_id),
  KEY notifications_status (status),
  KEY notifications_date (created_at)
);

SET @sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'notifications' AND COLUMN_NAME = 'data') = 0,
  'ALTER TABLE notifications ADD COLUMN data JSON NULL',
  'SELECT ''notifications.data already exists'' AS note'
);
PREPARE step FROM @sql; EXECUTE step; DEALLOCATE PREPARE step;

SELECT COUNT(*) AS notifications_now FROM notifications;
