const crypto = require("crypto")
const db = require("../db/connection")

const REMEMBER_COOKIE_NAME = "admin_remember_token"
const REMEMBER_DURATION_DAYS = 30
const REMEMBER_MAX_AGE_MS = REMEMBER_DURATION_DAYS * 24 * 60 * 60 * 1000
const REMEMBER_MAX_AGE_SEC = REMEMBER_DURATION_DAYS * 24 * 60 * 60

function hashToken(token) {
	return crypto.createHash("sha256").update(String(token)).digest("hex")
}

function parseCookies(req) {
	const header = req && req.headers ? req.headers.cookie : ""
	if (!header || typeof header !== "string") return {}

	const cookies = {}
	header.split(";").forEach((part) => {
		const eqIndex = part.indexOf("=")
		if (eqIndex === -1) return
		const key = part.slice(0, eqIndex).trim()
		const rawValue = part.slice(eqIndex + 1).trim()
		if (!key) return
		try {
			cookies[key] = decodeURIComponent(rawValue)
		} catch (error) {
			cookies[key] = rawValue
		}
	})
	return cookies
}

function isSecureRequest(req) {
	if (req.secure) return true
	const forwardedProto = req.headers["x-forwarded-proto"]
	if (typeof forwardedProto === "string") {
		return forwardedProto.split(",")[0].trim().toLowerCase() === "https"
	}
	return false
}

function buildRememberCookie(value, maxAgeSec, secure) {
	const parts = [
		`${REMEMBER_COOKIE_NAME}=${encodeURIComponent(value)}`,
		"Path=/",
		"HttpOnly",
		"SameSite=Lax",
		`Max-Age=${maxAgeSec}`,
	]
	if (maxAgeSec > 0) {
		parts.push(
			`Expires=${new Date(Date.now() + maxAgeSec * 1000).toUTCString()}`,
		)
	} else {
		parts.push("Expires=Thu, 01 Jan 1970 00:00:00 GMT")
	}
	if (secure) parts.push("Secure")
	return parts.join("; ")
}

function setRememberCookie(req, res, token) {
	res.append(
		"Set-Cookie",
		buildRememberCookie(token, REMEMBER_MAX_AGE_SEC, isSecureRequest(req)),
	)
}

function clearRememberCookie(req, res) {
	res.append(
		"Set-Cookie",
		buildRememberCookie("", 0, isSecureRequest(req)),
	)
}

// Simpan token baru saat admin login dengan opsi "Ingat saya" dicentang.
// Kegagalan (misalnya tabel belum dimigrasikan) tidak menggagalkan login biasa.
async function issueRememberToken(adminId, req, res) {
	try {
		const token = crypto.randomBytes(32).toString("hex")
		await db.execute(
			`INSERT INTO admin_remember_tokens (admin_id, token_hash, expires_at)
			 VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ${REMEMBER_DURATION_DAYS} DAY))`,
			[adminId, hashToken(token)],
		)
		setRememberCookie(req, res, token)

		// Bersihkan token kedaluwarsa secara best-effort.
		db.execute("DELETE FROM admin_remember_tokens WHERE expires_at < NOW()").catch(
			() => {},
		)
		return true
	} catch (error) {
		console.error(
			"Gagal membuat remember token (pastikan migrasi admin_remember_tokens sudah dijalankan):",
			error.message,
		)
		return false
	}
}

// Pulihkan req.session.admin dari cookie "Ingat saya" bila sesi server sudah hilang
// (misalnya browser ditutup atau aplikasi Node di-restart). Token tidak dirotasi
// saat pemulihan supaya request paralel dari browser yang sama tidak saling
// meniadakan, dan logout selalu dapat menghapus token ini dari database.
async function restoreFromRememberToken(req, res) {
	if (!req || !req.session) return false
	if (req.session.admin) return true

	const cookies = parseCookies(req)
	const token = cookies[REMEMBER_COOKIE_NAME]
	if (!token) return false

	if (token.length > 128 || !/^[a-f0-9]+$/i.test(token)) {
		if (res && typeof res.append === "function") clearRememberCookie(req, res)
		return false
	}

	try {
		const [rows] = await db.execute(
			`SELECT t.id AS token_id, t.admin_id
			 FROM admin_remember_tokens t
			 INNER JOIN admins a ON a.id = t.admin_id
			 WHERE t.token_hash = ? AND t.expires_at > NOW()
			 LIMIT 1`,
			[hashToken(token)],
		)

		if (!rows.length) {
			if (res && typeof res.append === "function") clearRememberCookie(req, res)
			return false
		}

		req.session.admin = true
		req.session.adminId = rows[0].admin_id
		req.session.cookie.maxAge = REMEMBER_MAX_AGE_MS
		return true
	} catch (error) {
		console.error(
			"Gagal memeriksa remember token (pastikan tabel admin_remember_tokens tersedia):",
			error.message,
		)
		return false
	}
}

// Hapus token di database dan bersihkan cookie saat logout.
async function revokeRememberToken(req, res) {
	try {
		const token = parseCookies(req)[REMEMBER_COOKIE_NAME]
		if (token) {
			await db.execute(
				"DELETE FROM admin_remember_tokens WHERE token_hash = ?",
				[hashToken(token)],
			)
		}
	} catch (error) {
		console.error("Gagal menghapus remember token:", error.message)
	}
	if (res && typeof res.append === "function") {
		clearRememberCookie(req, res)
	}
}

module.exports = {
	REMEMBER_COOKIE_NAME,
	REMEMBER_MAX_AGE_MS,
	issueRememberToken,
	restoreFromRememberToken,
	revokeRememberToken,
}
