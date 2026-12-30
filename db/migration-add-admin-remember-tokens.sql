-- ============================================================
-- Migration: Tabel token "Ingat saya" (Remember Me) untuk login admin
-- Token disimpan sebagai hash SHA-256 (bukan token asli), berlaku 30 hari.
-- Idempoten: aman dijalankan ulang walau tabel sudah ada.
--
-- Catatan deploy:
-- Urutan bebas. Kode baru tetap bisa login normal walau tabel ini belum ada
-- (fitur Ingat saya baru aktif setelah tabel dibuat).
-- ============================================================

CREATE TABLE IF NOT EXISTS `admin_remember_tokens` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `admin_id` INT NOT NULL,
  `token_hash` CHAR(64) NOT NULL,
  `expires_at` DATETIME NOT NULL,
  `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uniq_admin_remember_token_hash` (`token_hash`),
  KEY `idx_admin_remember_tokens_admin_id` (`admin_id`),
  KEY `idx_admin_remember_tokens_expires_at` (`expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
