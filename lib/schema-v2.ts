import { prepareAuth } from "@/lib/auth";
import { prepareCompanies } from "@/lib/companies";
import { getPool } from "@/lib/db";
import { addColumnIfMissing, once } from "@/lib/schema-helpers";

/**
 * Tables for the panel APIs (webmail contacts, calendar, settings, platform settings, aliases).
 * Same definitions as database/schema.sql. CREATE TABLE IF NOT EXISTS leaves existing tables and rows alone.
 */
export const preparePanelTables = once(async () => {
  await prepareAuth();
  await prepareCompanies();
  const pool = getPool();
  // Columns that other modules add on first use; added here too so list queries never depend on call order.
  await addColumnIfMissing("domains", "verified_at", "DATETIME(3) NULL");
  await addColumnIfMissing("domains", "dns_json", "JSON NULL");
  await addColumnIfMissing("domains", "private_key", "TEXT NULL");
  await addColumnIfMissing("mailboxes", "storage_gb", "INT NULL");
  await pool.query(`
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
    )
  `);
  await pool.query(`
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
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_settings (
      user_id VARCHAR(32) NOT NULL PRIMARY KEY,
      signature TEXT NULL,
      preferences JSON NULL,
      updated_at DATETIME(3) NOT NULL
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS platform_settings (
      setting_key VARCHAR(80) NOT NULL PRIMARY KEY,
      setting_value JSON NOT NULL,
      updated_by VARCHAR(32) NULL,
      updated_at DATETIME(3) NOT NULL
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS mailbox_aliases (
      id VARCHAR(32) NOT NULL PRIMARY KEY,
      mailbox_id VARCHAR(32) NOT NULL,
      alias_email VARCHAR(160) NOT NULL,
      status ENUM('active','suspended') NOT NULL DEFAULT 'active',
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      UNIQUE KEY mailbox_aliases_email (alias_email),
      KEY mailbox_aliases_mailbox (mailbox_id)
    )
  `);
});
