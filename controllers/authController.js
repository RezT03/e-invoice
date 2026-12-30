const db = require("../db/connection")
const bcrypt = require("bcrypt")
const {
	REMEMBER_MAX_AGE_MS,
	issueRememberToken,
	revokeRememberToken,
} = require("../utils/rememberMe")

const DEFAULT_RETURN_URL = "/admin/invoice/dashboard"

// Pastikan return URL hanya mengarah ke path internal aplikasi (cegah open redirect).
function getSafeReturnUrl(value) {
	if (
		typeof value === "string" &&
		value.startsWith("/") &&
		!value.startsWith("//") &&
		!value.includes("\\") &&
		!value.startsWith("/auth/login")
	) {
		return value
	}
	return DEFAULT_RETURN_URL
}

function isRememberChecked(value) {
	return value === "1" || value === "on" || value === "true"
}

exports.showLogin = (req, res) => {
	const returnUrl = getSafeReturnUrl(req.query.return)
	// Sudah login (termasuk pulih dari cookie "Ingat saya"): langsung ke tujuan.
	if (req.session && req.session.admin) {
		return res.redirect(returnUrl)
	}
	res.render("pages/auth/login", {
		error: null,
		returnUrl,
		username: "",
		remember: false,
	})
}

exports.login = async (req, res) => {
	const { username, password } = req.body
	const returnUrl = getSafeReturnUrl(req.body.return)
	const remember = isRememberChecked(req.body.remember)
	const usernameValue = typeof username === "string" ? username : ""

	try {
		const [rows] =
			usernameValue && typeof password === "string" && password
				? await db.execute("SELECT * FROM admins WHERE username = ?", [
						usernameValue,
					])
				: [[]]

		if (rows.length && (await bcrypt.compare(password, rows[0].password))) {
			req.session.admin = true
			req.session.adminId = rows[0].id

			if (remember) {
				req.session.cookie.maxAge = REMEMBER_MAX_AGE_MS
				await issueRememberToken(rows[0].id, req, res)
			}

			return res.redirect(returnUrl)
		}

		res.render("pages/auth/login", {
			error: "Username atau password salah",
			returnUrl,
			username: usernameValue,
			remember,
		})
	} catch (error) {
		console.error("Login error:", error)
		res.render("pages/auth/login", {
			error: "Terjadi kesalahan saat login",
			returnUrl,
			username: usernameValue,
			remember,
		})
	}
}

exports.logout = async (req, res) => {
	await revokeRememberToken(req, res)
	req.session.destroy(() => {
		res.clearCookie("connect.sid", { path: "/" })
		res.redirect("/")
	})
}
