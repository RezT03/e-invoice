-- ============================================================
-- Migration: Hapus kolom expires_at dari tabel invoice_shares
-- Share link menjadi berlaku permanen (tanpa masa kedaluwarsa 30 hari).
-- Idempoten: aman dijalankan ulang walau kolom sudah tidak ada.
--
-- Catatan urutan deploy yang aman:
-- 1. Deploy kode terbaru & restart aplikasi Node.js terlebih dahulu
--    (kode baru tidak lagi membaca/menulis expires_at).
-- 2. Baru jalankan SQL ini (atau ALTER TABLE manual di phpMyAdmin).
-- ============================================================

SET @db_name := DATABASE();
SET @sql := (
  SELECT IF(COUNT(*) > 0,
    'ALTER TABLE `invoice_shares` DROP COLUMN `expires_at`',
    'SELECT 1')
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db_name
    AND TABLE_NAME = 'invoice_shares'
    AND COLUMN_NAME = 'expires_at'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
