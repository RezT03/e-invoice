// Konversi bukti pembayaran HEIC/HEIF -> JPEG di server.
// Alasan memilih konversi ke JPG di sisi server (dibanding merender HEIC di browser):
// 1. Browser non-Safari (Chrome, Edge, Firefox di Windows/Android) tidak bisa
//    menampilkan HEIC lewat <img> maupun tab preview — selalu memaksa download.
// 2. Dengan konversi ke JPG sekali di server, file tersimpan sebagai image/jpeg
//    sehingga thumbnail, preview tab baru, dan <img> bekerja di semua browser.
// 3. heic-convert memakai libheif WASM (murni JS/WASM, tanpa kompilasi native),
//    sehingga aman dipasang di shared hosting/cPanel tanpa build tools.
const fs = require("fs")
const path = require("path")
const { UPLOAD_DIR } = require("./paymentUpload")

// Kualitas JPEG 0.85: kualitas visual tetap tajam untuk bukti transfer,
// ukuran file jauh lebih kecil dari HEIC mentah/PNG, dan cepat (~0,3 dtk/file).
const JPEG_QUALITY = 0.85

function isHeicFilename(filename) {
	return /\.hei[cf]$/i.test(String(filename || ""))
}

function isHeicUpload(file) {
	if (!file) return false
	const mime = String(file.mimetype || "").toLowerCase()
	return (
		isHeicFilename(file.originalname) ||
		isHeicFilename(file.filename) ||
		mime.startsWith("image/heic") ||
		mime.startsWith("image/heif")
	)
}

// Mengembalikan nama file .jpg pendamping untuk file HEIC di UPLOAD_DIR.
// Bila input sudah berekstensi .jpg (mis. HEIC salah nama ekstensi), gunakan
// akhiran -converted.jpg agar tidak bentrok dengan file sumber.
function getJpegSiblingName(filename) {
	const base = path.basename(String(filename || ""))
	const ext = path.extname(base).toLowerCase()
	const stem = ext ? base.slice(0, -ext.length) : base
	if (ext === ".jpg" || ext === ".jpeg") {
		return stem + "-converted.jpg"
	}
	return stem + ".jpg"
}

// Validasi file cache JPEG benar-benar ada dan ber-header JPEG (FF D8).
function isValidJpegFile(filePath) {
	let fd = null
	try {
		if (!fs.existsSync(filePath)) return false
		const st = fs.statSync(filePath)
		if (!st.isFile() || st.size < 4) return false
		fd = fs.openSync(filePath, "r")
		const buf = Buffer.alloc(2)
		fs.readSync(fd, buf, 0, 2, 0)
		return buf[0] === 0xff && buf[1] === 0xd8
	} catch (_) {
		return false
	} finally {
		if (fd !== null) {
			try {
				fs.closeSync(fd)
			} catch (_) {}
		}
	}
}

// Menghapus satu path file di dalam UPLOAD_DIR secara aman (best-effort).
function unlinkUploadFile(filename) {
	if (!filename) return
	try {
		const target = path.join(UPLOAD_DIR, path.basename(filename))
		if (fs.existsSync(target)) fs.unlinkSync(target)
	} catch (err) {
		console.error("Gagal menghapus file unggahan:", err.message)
	}
}

// Mengonversi file HEIC di UPLOAD_DIR menjadi .jpg di folder yang sama.
// Bila .jpg hasil konversi sudah ada, langsung dipakai ulang (cache).
// Penulisan bersifat atomik (tulis ke file sementara lalu rename).
async function convertHeicToJpegFile(heicFilename) {
	const safeName = path.basename(String(heicFilename || ""))
	if (!safeName) throw new Error("Nama file HEIC kosong")

	const jpgName = getJpegSiblingName(safeName)
	const jpgPath = path.join(UPLOAD_DIR, jpgName)

	if (isValidJpegFile(jpgPath)) {
		return { filename: jpgName, mime: "image/jpeg", cached: true }
	}

	const heicPath = path.join(UPLOAD_DIR, safeName)
	if (!fs.existsSync(heicPath)) {
		throw new Error("File HEIC tidak ditemukan di server")
	}

	// Lazy require agar startup aplikasi tetap ringan (WASM hanya dimuat saat perlu).
	const convert = require("heic-convert")
	const buffer = fs.readFileSync(heicPath)
	const jpegData = await convert({
		buffer,
		format: "JPEG",
		quality: JPEG_QUALITY,
	})

	const tmpPath = path.join(
		UPLOAD_DIR,
		`.tmp-${process.pid}-${Date.now()}-${jpgName}`,
	)
	try {
		fs.writeFileSync(tmpPath, Buffer.from(jpegData))
		fs.renameSync(tmpPath, jpgPath)
	} finally {
		if (fs.existsSync(tmpPath)) {
			try {
				fs.unlinkSync(tmpPath)
			} catch (_) {}
		}
	}

	return { filename: jpgName, mime: "image/jpeg", cached: false }
}

module.exports = {
	JPEG_QUALITY,
	isHeicFilename,
	isHeicUpload,
	getJpegSiblingName,
	isValidJpegFile,
	unlinkUploadFile,
	convertHeicToJpegFile,
}
