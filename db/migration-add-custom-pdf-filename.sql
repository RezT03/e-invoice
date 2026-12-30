-- ============================================================
-- Migration: Nama file PDF custom (admin) & opsi nama file untuk klien
-- Jalankan sekali pada database e-invoice. Aman dijalankan ulang.
-- ============================================================

-- 1. Nama file custom yang disimpan admin (tanpa ekstensi .pdf).
--    NULL berarti memakai nama otomatis (inv-(N)..., qt-(N)..., dst.).
SET @db_name := DATABASE();
SET @sql := (
  SELECT IF(COUNT(*) = 0,
    'ALTER TABLE invoices ADD COLUMN custom_pdf_filename VARCHAR(255) NULL',
    'SELECT 1')
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db_name
    AND TABLE_NAME = 'invoices'
    AND COLUMN_NAME = 'custom_pdf_filename'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 2. Opsi apakah download klien (share link & cek invoice) memakai nama file
--    custom tersimpan (1) atau nama file otomatis/asli (0, default).
SET @sql := (
  SELECT IF(COUNT(*) = 0,
    'ALTER TABLE invoices ADD COLUMN pdf_client_use_custom_filename TINYINT(1) NOT NULL DEFAULT 0',
    'SELECT 1')
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db_name
    AND TABLE_NAME = 'invoices'
    AND COLUMN_NAME = 'pdf_client_use_custom_filename'
);
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- ============================================================
-- Catatan pemulihan opsional (tidak dijalankan otomatis):
-- Bila ada penawaran yang sudah terlanjur di-edit sebelum perbaikan ini sehingga
-- document_type-nya menjadi NULL, kembalikan secara manual dengan query:
--
-- UPDATE invoices SET document_type = 'quotation'
-- WHERE document_type IS NULL
--   AND invoice_number IN ('NOMOR-PENAWARAN-1', 'NOMOR-PENAWARAN-2');
-- ============================================================
