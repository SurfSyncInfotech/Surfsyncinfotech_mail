-- SurfSync Mail: plans managed by the Super Admin appear on the public website and can be bought (2026-11-30).
-- Optional: the API applies the same changes automatically on first use.
-- Safe to run more than once. It only widens columns and adds columns; it does not delete or rewrite data.
-- Back up first:  mysqldump surfsync_mail > surfsync_mail_before_dynamic_plans.sql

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
  END IF;
END //
DELIMITER ;

-- Plans: display order on the public website (lower first; equal values sort by price).
CALL surfsync_add_column('plans', 'sort_order', 'INT NOT NULL DEFAULT 0');

-- Orders: room for Super Admin plans (longer ids and names, prices with paise)
-- and a copy of the plan limits taken when the order is created.
ALTER TABLE orders MODIFY plan_id VARCHAR(32) NOT NULL;
ALTER TABLE orders MODIFY plan_name VARCHAR(120) NOT NULL;
ALTER TABLE orders MODIFY amount_inr DECIMAL(12,2) NOT NULL;
CALL surfsync_add_column('orders', 'mailbox_limit', 'INT NULL');
CALL surfsync_add_column('orders', 'storage_gb', 'INT NULL');

DROP PROCEDURE surfsync_add_column;

-- Check: plans.sort_order, orders.mailbox_limit and orders.storage_gb should be listed.
SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND ((TABLE_NAME = 'plans' AND COLUMN_NAME = 'sort_order')
    OR (TABLE_NAME = 'orders' AND COLUMN_NAME IN ('plan_id', 'plan_name', 'amount_inr', 'mailbox_limit', 'storage_gb')));
