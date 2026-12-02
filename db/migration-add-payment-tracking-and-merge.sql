-- ============================================================
-- Migration: Tracking pembayaran (share link + PDF normal) & merge invoice
-- Jalankan sekali pada database e-invoice. Aman dijalankan ulang.
-- ============================================================

SET @db_name := DATABASE();

-- 1. Opsi tampilkan tracking pembayaran pada share link dan PDF normal
SET @sql := (
  SELECT IF(COUNT(*) = 0,
    'ALTER TABLE invoices ADD COLUMN show_payment_tracking TINYINT(1) NOT NULL DEFAULT 0 AFTER pdf_show_paid_notice',
    'SELECT 1')
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db_name
    AND TABLE_NAME = 'invoices'
    AND COLUMN_NAME = 'show_payment_tracking'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 2. Invoice sumber yang sudah digabung menunjuk ke invoice gabungan.
--    Selama merged_into_id terisi, invoice dianggap arsip dan tidak dihitung.
SET @sql := (
  SELECT IF(COUNT(*) = 0,
    'ALTER TABLE invoices ADD COLUMN merged_into_id VARCHAR(36) NULL AFTER show_payment_tracking',
    'SELECT 1')
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db_name
    AND TABLE_NAME = 'invoices'
    AND COLUMN_NAME = 'merged_into_id'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := (
  SELECT IF(COUNT(*) = 0,
    'ALTER TABLE invoices ADD COLUMN archived_at DATETIME NULL AFTER merged_into_id',
    'SELECT 1')
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db_name
    AND TABLE_NAME = 'invoices'
    AND COLUMN_NAME = 'archived_at'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 3. Index untuk filter arsip dan pencarian invoice sumber
SET @sql := (
  SELECT IF(COUNT(*) = 0,
    'ALTER TABLE invoices ADD INDEX idx_merged_into_id (merged_into_id)',
    'SELECT 1')
  FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = @db_name
    AND TABLE_NAME = 'invoices'
    AND INDEX_NAME = 'idx_merged_into_id'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := (
  SELECT IF(COUNT(*) = 0,
    'ALTER TABLE invoices ADD INDEX idx_archived_at (archived_at)',
    'SELECT 1')
  FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = @db_name
    AND TABLE_NAME = 'invoices'
    AND INDEX_NAME = 'idx_archived_at'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
