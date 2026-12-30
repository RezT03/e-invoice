const db = require("../db/connection")
const { v4: uuidv4 } = require("uuid")
const generatePDF = require("../utils/pdfGenerator")
const { getBaseUrl } = require("../utils/appUrl")
const {
	getInvoicePayments,
	syncInvoicePaymentStatus,
} = require("./paymentController")
const { generateShareToken } = require("../utils/shareToken")
const {
	getDocumentFilename,
	sanitizeCustomFilename,
	getAdminDownloadFilename,
	buildContentDisposition,
} = require("../utils/documentFilename")
const {
	getAccountsByCompany,
	getAccountsByIds,
	parseSelectedIds,
	attachPdfOptions,
} = require("../utils/companyBankAccounts")

// Token 16 hex karakter. Loop kecil ini hanya pengaman terhadap UNIQUE constraint.
async function generateUniqueShareToken() {
	for (let attempt = 0; attempt < 5; attempt++) {
		const token = generateShareToken()
		const [rows] = await db.execute(
			"SELECT 1 FROM invoice_shares WHERE share_token = ? LIMIT 1",
			[token],
		)
		if (rows.length === 0) return token
	}
	throw new Error("Gagal membuat share token yang unik")
}

async function getInvoiceWithCompany(uuid) {
	const [rows] = await db.execute(
		`SELECT i.id, i.company_id, c.name AS company_name
		 FROM invoices i JOIN companies c ON i.company_id = c.id
		 WHERE i.id = ?`,
		[uuid],
	)
	return rows[0] || null
}

function normalizeAccountBody(body) {
	return {
		bank_name: String(body.bank_name || "").trim().slice(0, 100),
		account_number: String(body.account_number || "").trim().slice(0, 50),
		account_name: String(body.account_name || "").trim().slice(0, 255),
		is_default:
			body.is_default === true ||
			body.is_default === "true" ||
			Number(body.is_default) === 1
				? 1
				: 0,
	}
}

// Helper: hitung subtotal dari flat/group/add-on array (backward compatible)
function calculateSubtotal(items) {
  let total = 0
  for (const item of items || []) {
    if (item?.is_group || item?.is_addon) {
      for (const sub of item.items || []) {
        total += (Number(sub.quantity) || 0) * (Number(sub.price) || 0)
      }
    } else {
      total += (Number(item?.quantity) || 0) * (Number(item?.price) || 0)
    }
  }
  return total
}

// Helper: hitung nominal diskon (rupiah) dari tipe & input admin.
// discount_value di kolom DB selalu disimpan sebagai nominal rupiah hasil hitung ini.
function computeDiscountAmount(subtotal, discountType, discountValue) {
  const safeSubtotal = Math.max(0, Number(subtotal) || 0)
  const type =
    discountType === "percentage" || discountType === "nominal"
      ? discountType
      : "none"
  const inputVal = Math.max(0, Number(discountValue) || 0)
  let amount = 0
  if (type === "percentage") {
    amount = (safeSubtotal * Math.min(inputVal, 100)) / 100
  } else if (type === "nominal") {
    amount = inputVal
  }
  return {
    discountType: type,
    discountAmount: Math.min(safeSubtotal, amount),
  }
}

// Opsi urutan daftar dokumen (whitelist agar aman dari SQL injection).
// Default: berdasarkan tanggal invoice, bukan created_at.
const DOCUMENT_SORT_OPTIONS = {
	invoice_date_desc: "i.invoice_date DESC, i.created_at DESC",
	invoice_date_asc: "i.invoice_date ASC, i.created_at ASC",
	invoice_number_asc: "i.invoice_number ASC",
	invoice_number_desc: "i.invoice_number DESC",
	recipient_asc: "i.recipient_name ASC",
	total_amount_desc: "i.total_amount DESC",
	total_amount_asc: "i.total_amount ASC",
	created_at_desc: "i.created_at DESC",
	created_at_asc: "i.created_at ASC",
}

const DEFAULT_SORT = "invoice_date_desc"

// Validasi parameter ?sort= dan kembalikan klausa ORDER BY yang aman
function resolveSort(sortParam) {
	const sort = Object.prototype.hasOwnProperty.call(
		DOCUMENT_SORT_OPTIONS,
		sortParam,
	)
		? sortParam
		: DEFAULT_SORT
	return { sort, orderBy: DOCUMENT_SORT_OPTIONS[sort] }
}

// ADMIN DASHBOARD
exports.getDashboard = async (req, res) => {
	try {
		// Urutan dokumen - default: berdasarkan tanggal invoice (bukan created_at)
		const { sort, orderBy } = resolveSort(req.query.sort)

		// Statistik invoice (invoice arsip/hasil merge tidak dihitung)
		const [stats] = await db.execute(`
      SELECT 
        COUNT(*) as total_invoices,
        SUM(CASE WHEN status = 'paid' THEN 1 ELSE 0 END) as paid,
        SUM(CASE WHEN status = 'issued' THEN 1 ELSE 0 END) as issued,
        SUM(CASE WHEN status = 'overdue' THEN 1 ELSE 0 END) as overdue,
        SUM(CASE WHEN COALESCE(document_type, 'invoice') = 'invoice' THEN COALESCE(total_amount, 0) ELSE 0 END) as total_value_invoice,
        SUM(CASE WHEN document_type = 'quotation' THEN COALESCE(total_amount, 0) ELSE 0 END) as total_value_quotation,
        SUM(COALESCE(total_amount, 0)) as total_value
      FROM invoices
      WHERE merged_into_id IS NULL
    `)

		// Recent invoices (tanpa arsip)
		const [recentInvoices] = await db.execute(`
      SELECT i.id, i.invoice_number, i.recipient_name, i.status, i.document_type, i.total_amount, i.invoice_date, c.name as company_name
      FROM invoices i
      JOIN companies c ON i.company_id = c.id
      WHERE i.merged_into_id IS NULL
      ORDER BY ${orderBy}
      LIMIT 10
    `)

		res.render("pages/admin/dashboard", {
			stats: stats[0] || {},
			recentInvoices,
			sort,
		})
	} catch (error) {
		console.error("Dashboard error:", error)
		res.status(500).render("pages/admin/dashboard", {
			stats: {},
			recentInvoices: [],
			sort: DEFAULT_SORT,
			error: "Terjadi kesalahan saat memuat dashboard",
		})
	}
}

// FORM UNTUK BUAT INVOICE
exports.showCreateForm = async (req, res) => {
	try {
		const [companies] = await db.execute(
			"SELECT id, name FROM companies WHERE 1",
		)

		// Get all templates for selected company or first company
		const selectedCompanyId = companies[0]?.id || 1
		const [templates] = await db.execute(
			"SELECT id, name, logo_path, template_type FROM invoice_templates WHERE company_id = ?",
			[selectedCompanyId],
		)

		// Pelanggan aktif untuk dropdown integrasi Master Pelanggan
		const [customers] = await db.execute(
			"SELECT id, name, company, phone, email, npwp, address FROM customers WHERE is_active = 1 ORDER BY name ASC",
		)

		res.render("pages/admin/create-invoice", {
			companies,
			templates,
			selectedCompanyId,
			customers,
		})
	} catch (error) {
		console.error("Create form error:", error)
		res.status(500).send("Terjadi kesalahan: " + error.message)
	}
}

// GET TEMPLATES BERDASARKAN COMPANY (AJAX)
exports.getTemplatesByCompany = async (req, res) => {
	try {
		const { companyId } = req.params
		const [templates] = await db.execute(
			"SELECT id, name, logo_path, template_type FROM invoice_templates WHERE company_id = ? AND is_active = TRUE",
			[companyId],
		)
		res.json(templates)
	} catch (error) {
		res.status(500).json({ error: error.message })
	}
}

// BUAT INVOICE BARU
exports.createInvoice = async (req, res) => {
	try {
		const id = uuidv4()
		const {
			invoice_number,
			recipient_name,
			recipient_phone,
			recipient_npwp,
			recipient_address,
			customer_id,
			invoice_date,
			due_date,
			company_id,
			template_id,
			items,
			taxes,
			discount_type = "none",
			discount_value = 0,
			status = "draft",
			document_type = "invoice",
		} = req.body

		// Parse items dan taxes
		let parsedItems = []
		let parsedTaxes = []
		let totalAmount = 0

		if (typeof items === "string") {
			parsedItems = JSON.parse(items)
		} else {
			parsedItems = items || []
		}

		if (typeof taxes === "string") {
			parsedTaxes = JSON.parse(taxes)
		} else {
			parsedTaxes = taxes || []
		}

		// Hitung subtotal dari items (mendukung flat array dan grouped array)
		let subtotal = calculateSubtotal(parsedItems)

		// Hitung discount (dalam rupiah)
		const { discountType: normalizedDiscountType, discountAmount } =
			computeDiscountAmount(subtotal, discount_type, discount_value)

		// Subtotal setelah diskon
		const subtotalAfterDiscount = subtotal - discountAmount

		// Hitung tax amount dari percentage (berdasarkan subtotal setelah diskon)
		const calculatedTaxes = parsedTaxes.map((tax) => ({
			...tax,
			amount: (subtotalAfterDiscount * (tax.percentage || 0)) / 100,
		}))

		// Hitung total amount
		totalAmount = subtotalAfterDiscount
		calculatedTaxes.forEach((tax) => {
			totalAmount += tax.amount || 0
		})

		await db.execute(
			`
      INSERT INTO invoices 
      (id, invoice_number, company_id, customer_id, template_id, recipient_name, recipient_phone, recipient_npwp, 
       recipient_address, invoice_date, due_date, items, taxes, discount_type, discount_value, total_amount, status, document_type)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `,
			[
				id,
				invoice_number,
				company_id,
				customer_id || null,
				null,
				recipient_name,
				recipient_phone,
				recipient_npwp || null,
				recipient_address || null,
				invoice_date,
				due_date || null,
				JSON.stringify(parsedItems),
				JSON.stringify(calculatedTaxes),
				normalizedDiscountType,
				discountAmount,
				totalAmount,
				status,
				document_type === "quotation" ? "quotation" : "invoice",
			],
		)

		res.json({ success: true, id, message: "Invoice berhasil dibuat" })
	} catch (error) {
		console.error("Create invoice error:", error)
		res.status(500).json({ success: false, error: error.message })
	}
}

// LIHAT DETAIL INVOICE (ADMIN)
exports.viewInvoiceAdmin = async (req, res) => {
	try {
		const { uuid } = req.params
		const [invoices] = await db.execute(
			`
      SELECT i.*, 
             c.name AS company_name, 
             c.address AS company_address, 
             c.phone AS company_phone,
             c.logo_path,
             c.bank_account_name, 
             c.bank_account_number, 
             c.bank_name,
             t.name as template_name,
             t.template_type,
             s.share_token
      FROM invoices i 
      JOIN companies c ON i.company_id = c.id
      LEFT JOIN invoice_templates t ON i.template_id = t.id
      LEFT JOIN invoice_shares s ON i.id = s.invoice_id
      WHERE i.id = ?
    `,
			[uuid],
		)

		if (invoices.length === 0) {
			return res
				.status(404)
				.render("pages/error", { message: "Invoice tidak ditemukan" })
		}

		const invoice = invoices[0]
		try {
			invoice.items =
				typeof invoice.items === "string"
					? JSON.parse(invoice.items)
					: invoice.items || []
			invoice.taxes =
				typeof invoice.taxes === "string"
					? JSON.parse(invoice.taxes)
					: invoice.taxes || []
		} catch (err) {
			invoice.items = []
			invoice.taxes = []
		}

		// Ringkasan & daftar pembayaran untuk invoice ini (aman bila tabel belum ada)
		let payments = []
		let totalPaid = 0
		try {
			const result = await getInvoicePayments(uuid)
			payments = result.payments
			totalPaid = result.totalPaid
		} catch (err) {
			console.error("Gagal memuat pembayaran invoice:", err.message)
		}
		const totalAmount = Number(invoice.total_amount) || 0
		// Status lunas adalah keputusan final: sisa tagihan selalu 0 meskipun
		// pembayaran tercatat kurang (misal invoice dilunasi manual).
		const remaining =
			invoice.status === "paid" ? 0 : Math.max(0, totalAmount - totalPaid)

		// Informasi merge: invoice sumber yang diarsipkan atau invoice gabungan.
		let mergedSources = []
		let mergedTarget = null
		try {
			if (invoice.merged_into_id) {
				const [targetRows] = await db.execute(
					"SELECT id, invoice_number FROM invoices WHERE id = ?",
					[invoice.merged_into_id],
				)
				mergedTarget = targetRows[0] || null
			} else {
				const [sourceRows] = await db.execute(
					`SELECT id, invoice_number, total_amount
					 FROM invoices WHERE merged_into_id = ?
					 ORDER BY invoice_date ASC, invoice_number ASC`,
					[uuid],
				)
				mergedSources = sourceRows
			}
		} catch (err) {
			console.error("Gagal memuat informasi merge:", err.message)
		}

		res.render("pages/admin/invoice-detail", {
			invoice,
			isAdmin: true,
			autoFilenameNormal: getDocumentFilename(invoice, "normal"),
			autoFilenameDotmatrix: getDocumentFilename(invoice, "dotmatrix"),
			payments,
			totalPaid,
			remaining,
			mergedSources,
			mergedTarget,
			bankAccounts: await getAccountsByCompany(invoice.company_id),
			selectedAccountIds:
				Number(invoice.pdf_show_bank) === 1
					? parseSelectedIds(invoice.pdf_bank_account_ids)
					: [],
		})
	} catch (error) {
		console.error("View invoice error:", error)
		res.status(500).send("Terjadi kesalahan: " + error.message)
	}
}

// GET INVOICE DATA (untuk edit modal) - ENDPOINT BARU
exports.getInvoiceData = async (req, res) => {
	try {
		const { uuid } = req.params
		console.log("Fetching invoice data for UUID:", uuid) // Debug log

		const [invoices] = await db.execute(
			`
      SELECT i.*, 
             c.name AS company_name
      FROM invoices i 
      JOIN companies c ON i.company_id = c.id
      WHERE i.id = ?
    `,
			[uuid],
		)

		console.log("Query result:", invoices.length, "rows") // Debug log

		if (invoices.length === 0) {
			return res
				.status(404)
				.json({ success: false, error: "Invoice tidak ditemukan" })
		}

		const invoice = invoices[0]
		try {
			invoice.items =
				typeof invoice.items === "string"
					? JSON.parse(invoice.items)
					: invoice.items || []
			invoice.taxes =
				typeof invoice.taxes === "string"
					? JSON.parse(invoice.taxes)
					: invoice.taxes || []
		} catch (err) {
			console.error("Error parsing items/taxes:", err) // Debug log
			invoice.items = []
			invoice.taxes = []
		}

		console.log("Sending invoice data:", invoice.invoice_number) // Debug log
		res.json(invoice)
	} catch (error) {
		console.error("Get invoice data error:", error)
		res.status(500).json({ success: false, error: error.message })
	}
}

// HISTORY/LIST INVOICE
exports.getInvoiceHistory = async (req, res) => {
	try {
		const page = parseInt(req.query.page) || 1
		const limit = 20
		const offset = (page - 1) * limit

		// Get filter parameters
		const search = req.query.search || ""
		const date = req.query.date || ""
		const status = req.query.status || ""
		const document_type = req.query.document_type || ""
		// Arsip: "" = dokumen aktif, "1" = hanya arsip, "all" = keduanya
		const archived = req.query.archived || ""

		// Urutan dokumen - default: berdasarkan tanggal invoice (bukan created_at)
		const { sort, orderBy } = resolveSort(req.query.sort)

		// Build WHERE clause dynamically
		let whereClause = "WHERE 1=1"
		const params = []

		if (archived === "1") {
			whereClause += " AND i.merged_into_id IS NOT NULL"
		} else if (archived !== "all") {
			whereClause += " AND i.merged_into_id IS NULL"
		}

		if (search) {
			whereClause += " AND (i.invoice_number LIKE ? OR i.recipient_name LIKE ?)"
			params.push(`%${search}%`, `%${search}%`)
		}

		if (date) {
			whereClause += " AND DATE(i.invoice_date) = ?"
			params.push(date)
		}

		if (status) {
			whereClause += " AND i.status = ?"
			params.push(status)
		}

		if (document_type) {
			whereClause += " AND i.document_type = ?"
			params.push(document_type)
		}

		// Get filtered invoices with pagination
		const [rows] = await db.query(
			`
      SELECT i.id, i.invoice_number, i.recipient_name, i.invoice_date, i.status, i.document_type, i.total_amount,
             i.merged_into_id, i.archived_at, c.name AS company_name,
             m.invoice_number AS merged_into_number,
             (SELECT COUNT(*) FROM invoices cm WHERE cm.merged_into_id = i.id) AS merged_count
      FROM invoices i 
      JOIN companies c ON i.company_id = c.id 
      LEFT JOIN invoices m ON m.id = i.merged_into_id
      ${whereClause}
      ORDER BY ${orderBy}
      LIMIT ? OFFSET ?
    `,
			[...params, limit, offset],
		)

		// Get total count with filters
		const [countResult] = await db.execute(
			`SELECT COUNT(*) as total FROM invoices i JOIN companies c ON i.company_id = c.id ${whereClause}`,
			params,
		)
		const totalInvoices = countResult[0].total
		const totalPages = Math.ceil(totalInvoices / limit)

		res.render("pages/admin/invoice-history", {
			invoices: rows,
			currentPage: parseInt(page),
			totalPages,
			totalInvoices,
			search,
			date,
			status,
			document_type,
			sort,
			archived,
		})
	} catch (error) {
		console.error("History error:", error)
		res.status(500).send("Terjadi kesalahan: " + error.message)
	}
}

// ===================== MERGE INVOICE =====================

// Ubah input ids (array atau string dipisah koma) menjadi daftar unik.
function parseIdList(value) {
	const raw = Array.isArray(value) ? value.join(",") : String(value || "")
	return [
		...new Set(
			raw
				.split(",")
				.map((id) => id.trim())
				.filter(Boolean),
		),
	].slice(0, 50)
}

function parseInvoiceItems(raw) {
	if (Array.isArray(raw)) return raw
	if (typeof raw === "string") {
		try {
			const parsed = JSON.parse(raw)
			return Array.isArray(parsed) ? parsed : []
		} catch (err) {
			return []
		}
	}
	return []
}

// Ratakan item (termasuk group) menjadi baris item biasa untuk invoice gabungan.
function flattenItemsForMerge(items) {
	const rows = []
	for (const item of items || []) {
		if (!item) continue
		if (item.is_group) {
			for (const sub of item.items || []) {
				if (!sub) continue
				rows.push({
					description: sub.description || sub.name || "",
					unit: sub.unit || "",
					quantity: Number(sub.quantity || sub.qty || 0) || 0,
					price: Number(sub.price || sub.unit_price || 0) || 0,
				})
			}
		} else {
			rows.push({
				description: item.description || item.name || "",
				unit: item.unit || "",
				quantity: Number(item.quantity || item.qty || 0) || 0,
				price: Number(item.price || item.unit_price || 0) || 0,
			})
		}
	}
	return rows
}

function normalizeLineItem(item) {
	return {
		description: item?.description || item?.name || "",
		unit: item?.unit || "",
		quantity: Number(item?.quantity || item?.qty || 0) || 0,
		price: Number(item?.price || item?.unit_price || 0) || 0,
	}
}

function normalizeGroupBlock(item, source) {
	return {
		is_group: true,
		group_name: item?.group_name || source?.recipient_name || "Tanpa Nama",
		source_invoice_id: source?.id || item?.source_invoice_id || null,
		source_invoice_number:
			source?.invoice_number || item?.source_invoice_number || null,
		items: Array.isArray(item?.items)
			? item.items.filter(Boolean).map(normalizeLineItem)
			: [],
	}
}

function normalizeAddonBlock(item, source) {
	return {
		is_addon: true,
		addon_name: item?.addon_name || item?.group_name || "Add-on",
		source_invoice_id: source?.id || item?.source_invoice_id || null,
		source_invoice_number:
			source?.invoice_number || item?.source_invoice_number || null,
		items: Array.isArray(item?.items)
			? item.items.filter(Boolean).map(normalizeLineItem)
			: [],
	}
}

function lineItemsTotal(items) {
	return (items || []).reduce(
		(sum, item) => sum + (Number(item.quantity) || 0) * (Number(item.price) || 0),
		0,
	)
}

function blockTotal(block) {
	return lineItemsTotal(block?.items || [])
}

function normalizeMergedBlocks(items) {
	return parseInvoiceItems(items).map((item) => {
		if (item?.is_addon) return normalizeAddonBlock(item, item)
		if (item?.is_group) return normalizeGroupBlock(item, item)
		return normalizeLineItem(item)
	})
}

function mergedItemsTotal(items) {
	let total = 0
	for (const item of normalizeMergedBlocks(items)) {
		if (item?.is_group || item?.is_addon) total += blockTotal(item)
		else total += (Number(item.quantity) || 0) * (Number(item.price) || 0)
	}
	return Math.round(total * 100) / 100
}

// Bentuk blok-blok sumber untuk invoice gabungan.
// - Item/group biasa digabung ke grup bernama penerima sumber (kompatibel lama).
// - Add-on dipertahankan sebagai blok add-on sendiri agar tidak melebur ke grup.
// Selisih diskon/pajak sumber dimasukkan sebagai baris penyesuaian agar total
// invoice gabungan tetap akurat.
function buildMergeBlocks(source) {
	const sourceTotal = Number(source.total_amount) || 0
	const rawItems = parseInvoiceItems(source.items || source.items_json)
	const mainItems = []
	const addonBlocks = []

	for (const item of rawItems) {
		if (!item) continue
		if (item.is_addon) {
			addonBlocks.push(normalizeAddonBlock(item, source))
			continue
		}
		if (item.is_group) {
			for (const sub of item.items || []) {
				if (sub) mainItems.push(normalizeLineItem(sub))
			}
			continue
		}
		mainItems.push(normalizeLineItem(item))
	}

	const rowsSubtotal =
		lineItemsTotal(mainItems) +
		addonBlocks.reduce((sum, block) => sum + lineItemsTotal(block.items), 0)
	const adjustment = Math.round((sourceTotal - rowsSubtotal) * 100) / 100
	if (Math.abs(adjustment) >= 0.01) {
		mainItems.push({
			description: `Penyesuaian diskon/pajak (${source.invoice_number})`,
			unit: "",
			quantity: 1,
			price: adjustment,
		})
	}

	const blocks = []
	// Selalu buat grup utama penerima agar item sumber tetap punya identitas.
	// Jika sumber hanya add-on, grup utama tetap dibuat saat ada penyesuaian.
	if (mainItems.length > 0 || addonBlocks.length === 0) {
		blocks.push({
			is_group: true,
			group_name: source.recipient_name || "Tanpa Nama",
			source_invoice_id: source.id,
			items: mainItems,
		})
	}
	blocks.push(...addonBlocks)

	return { blocks, total: sourceTotal }
}

async function generateMergedInvoiceNumber() {
	const now = new Date()
	const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(
		now.getDate(),
	).padStart(2, "0")}`
	for (let attempt = 0; attempt < 10; attempt++) {
		const suffix = Math.floor(1000 + Math.random() * 9000)
		const number = `INV-GAB-${stamp}-${suffix}`
		const [rows] = await db.execute(
			"SELECT 1 FROM invoices WHERE invoice_number = ? LIMIT 1",
			[number],
		)
		if (!rows.length) return number
	}
	return `INV-GAB-${stamp}-${Date.now()}`
}

async function loadMergeCandidates(ids) {
	if (ids.length < 2) return []
	const placeholders = ids.map(() => "?").join(",")
	const [rows] = await db.execute(
		`SELECT i.id, i.invoice_number, i.recipient_name, i.recipient_phone,
		        i.recipient_npwp, i.recipient_address, i.company_id, i.customer_id,
		        i.total_amount, i.invoice_date, i.due_date, i.document_type,
		        i.items, i.merged_into_id, c.name AS company_name
		 FROM invoices i
		 JOIN companies c ON i.company_id = c.id
		 WHERE i.id IN (${placeholders})
		 ORDER BY i.invoice_date ASC, i.invoice_number ASC`,
		ids,
	)
	return rows
}

function validateMergeCandidates(rows, ids) {
	if (ids.length < 2) {
		return "Pilih minimal 2 invoice untuk digabungkan."
	}
	if (rows.length !== ids.length) {
		return "Ada invoice yang tidak ditemukan."
	}
	if (rows.some((row) => (row.document_type || "invoice") !== "invoice")) {
		return "Hanya invoice yang bisa digabungkan (penawaran tidak termasuk)."
	}
	if (rows.some((row) => row.merged_into_id)) {
		return "Sebagian invoice sudah menjadi arsip hasil merge."
	}
	if (new Set(rows.map((row) => String(row.company_id))).size > 1) {
		return "Invoice yang digabungkan harus berasal dari perusahaan yang sama."
	}
	return null
}

// FORM MERGE: pilih beberapa invoice lalu tentukan nomor invoice gabungan.
exports.showMergeForm = async (req, res) => {
	try {
		const ids = parseIdList(req.query.ids)
		const rows = await loadMergeCandidates(ids)
		const error = validateMergeCandidates(rows, ids)
		if (error) {
			return res.status(400).render("pages/error", { message: error })
		}

		const total = rows.reduce((sum, row) => sum + (Number(row.total_amount) || 0), 0)
		res.render("pages/admin/invoice-merge", {
			invoices: rows,
			total,
			suggestedNumber: await generateMergedInvoiceNumber(),
			today: new Date().toISOString().slice(0, 10),
			recipientName: "",
			error: null,
		})
	} catch (error) {
		console.error("Show merge form error:", error)
		res.status(500).send("Terjadi kesalahan: " + error.message)
	}
}

// PROSES MERGE: buat invoice gabungan, arsipkan invoice sumber, pindahkan pembayaran.
exports.mergeInvoices = async (req, res) => {
	let connection
	try {
		const ids = parseIdList(req.body.invoice_ids)
		const rows = await loadMergeCandidates(ids)
		const validationError = validateMergeCandidates(rows, ids)

		const requestedNumber = String(req.body.invoice_number || "").trim().slice(0, 100)
		const requestedRecipientName = String(req.body.recipient_name || "")
			.trim()
			.slice(0, 255)
		const invoiceDate = String(req.body.invoice_date || "").trim() || new Date().toISOString().slice(0, 10)
		const requestedDueDate = String(req.body.due_date || "").trim()
		const dueDate = requestedDueDate || null

		async function renderWithError(message) {
			const total = rows.reduce(
				(sum, row) => sum + (Number(row.total_amount) || 0),
				0,
			)
			return res.status(400).render("pages/admin/invoice-merge", {
				invoices: rows,
				total,
				suggestedNumber: requestedNumber || (await generateMergedInvoiceNumber()),
				today: invoiceDate,
				recipientName: requestedRecipientName,
				error: message,
			})
		}

		if (validationError) return renderWithError(validationError)
		if (!requestedNumber) return renderWithError("Nomor invoice gabungan wajib diisi.")

		const [duplicate] = await db.execute(
			"SELECT 1 FROM invoices WHERE invoice_number = ? LIMIT 1",
			[requestedNumber],
		)
		if (duplicate.length) {
			return renderWithError("Nomor invoice gabungan sudah dipakai.")
		}

		const base = rows[0]
		const mergedItems = []
		let totalAmount = 0

		for (const source of rows) {
			const merged = buildMergeBlocks(source)
			totalAmount = Math.round((totalAmount + merged.total) * 100) / 100
			mergedItems.push(...merged.blocks)
		}

		connection = await db.getConnection()
		await connection.beginTransaction()

		const mergedId = uuidv4()
		await connection.execute(
			`INSERT INTO invoices
			 (id, invoice_number, company_id, customer_id, recipient_name,
			  recipient_phone, recipient_npwp, recipient_address, invoice_date,
			  due_date, items, taxes, discount_type, discount_value,
			  total_amount, status, document_type)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', 'none', 0, ?, 'issued', 'invoice')`,
			[
				mergedId,
				requestedNumber,
				base.company_id,
				base.customer_id || null,
				requestedRecipientName,
				base.recipient_phone,
				base.recipient_npwp || null,
				base.recipient_address || null,
				invoiceDate,
				dueDate,
				JSON.stringify(mergedItems),
				totalAmount,
			],
		)

		const placeholders = ids.map(() => "?").join(",")
		const [archiveResult] = await connection.execute(
			`UPDATE invoices
			 SET merged_into_id = ?, archived_at = NOW()
			 WHERE id IN (${placeholders}) AND merged_into_id IS NULL`,
			[mergedId, ...ids],
		)
		if (archiveResult.affectedRows !== ids.length) {
			throw new Error("Sebagian invoice sudah berubah. Silakan ulangi proses merge.")
		}

		// Pembayaran ikut pindah ke invoice gabungan agar tracking tetap utuh.
		try {
			await connection.execute(
				`UPDATE payments SET invoice_id = ?
				 WHERE invoice_id IN (${placeholders})`,
				[mergedId, ...ids],
			)
		} catch (err) {
			if (err.code !== "ER_NO_SUCH_TABLE") throw err
		}

		await connection.commit()
		connection.release()
		connection = null

		await syncInvoicePaymentStatus(mergedId)
		res.redirect(`/admin/invoice/${mergedId}`)
	} catch (error) {
		if (connection) {
			try {
				await connection.rollback()
			} catch (rollbackError) {
				console.error("Merge rollback error:", rollbackError.message)
			}
			connection.release()
		}
		console.error("Merge invoices error:", error)
		res.status(500).send("Terjadi kesalahan: " + error.message)
	}
}

// ===================== TAMBAH INVOICE KE GABUNGAN =====================

async function getMergeTarget(uuid) {
	const [rows] = await db.execute(
		`SELECT i.id, i.invoice_number, i.recipient_name, i.company_id,
		        i.total_amount, i.invoice_date, i.due_date, i.items,
		        i.document_type, i.merged_into_id, i.status,
		        c.name AS company_name
		 FROM invoices i
		 JOIN companies c ON i.company_id = c.id
		 WHERE i.id = ?`,
		[uuid],
	)
	if (!rows.length) return null
	return { ...rows[0], items: parseInvoiceItems(rows[0].items) }
}

async function countMergedSources(targetId) {
	const [rows] = await db.execute(
		"SELECT COUNT(*) AS total FROM invoices WHERE merged_into_id = ?",
		[targetId],
	)
	return Number(rows[0] && rows[0].total) || 0
}

// Invoice yang masih bisa ditambahkan ke sebuah invoice gabungan: masih aktif,
// bertipe invoice, dari perusahaan yang sama, dan bukan invoice gabungan lain.
async function loadAddableSourceInvoices(companyId, targetId, ids) {
	const conditions = [
		"i.company_id = ?",
		"i.id <> ?",
		"i.document_type = 'invoice'",
		"i.merged_into_id IS NULL",
		"NOT EXISTS (SELECT 1 FROM invoices child WHERE child.merged_into_id = i.id)",
	]
	const params = [companyId, targetId]
	if (Array.isArray(ids) && ids.length) {
		conditions.push(`i.id IN (${ids.map(() => "?").join(",")})`)
		params.push(...ids)
	}
	const [rows] = await db.execute(
		`SELECT i.id, i.invoice_number, i.recipient_name, i.invoice_date,
		        i.total_amount, i.status, i.items
		 FROM invoices i
		 WHERE ${conditions.join(" AND ")}
		 ORDER BY i.invoice_date ASC, i.invoice_number ASC
		 LIMIT 300`,
		params,
	)
	return rows
}

function reorderBlocksBySourceIds(blocks, orderedIds) {
	const order = new Map(orderedIds.map((id, index) => [String(id), index]))
	return [...blocks].sort((a, b) => {
		const aId = String(a?.source_invoice_id || "")
		const bId = String(b?.source_invoice_id || "")
		const aPos = order.has(aId) ? order.get(aId) : Number.MAX_SAFE_INTEGER
		const bPos = order.has(bId) ? order.get(bId) : Number.MAX_SAFE_INTEGER
		if (aPos !== bPos) return aPos - bPos
		return 0
	})
}

async function refreshMergedInvoiceState(connection, targetId, forcedStatus) {
	const [sourceRows] = await connection.execute(
		`SELECT id, invoice_number, recipient_name, total_amount, items, invoice_date
		 FROM invoices
		 WHERE merged_into_id = ?
		 ORDER BY invoice_date ASC, invoice_number ASC, created_at ASC`,
		[targetId],
	)

	const blocks = []
	let totalAmount = 0
	for (const source of sourceRows) {
		const merged = buildMergeBlocks(source)
		blocks.push(...merged.blocks)
		totalAmount = Math.round((totalAmount + merged.total) * 100) / 100
	}

	const [paidRows] = await connection.execute(
		"SELECT COALESCE(SUM(amount), 0) AS paid FROM payments WHERE invoice_id = ?",
		[targetId],
	)
	const totalPaid = Number(paidRows[0] && paidRows[0].paid) || 0
	const fullyPaid =
		Math.round(totalAmount * 100) > 0 &&
		Math.round(totalPaid * 100) >= Math.round(totalAmount * 100)

	let statusSql = ""
	const params = [JSON.stringify(blocks), totalAmount]
	if (forcedStatus === "cancelled") {
		statusSql = ", status = 'cancelled'"
	} else if (fullyPaid) {
		statusSql = ", status = 'paid', paid_date = COALESCE(paid_date, CURDATE())"
	} else {
		statusSql =
			", status = CASE WHEN status = 'paid' THEN 'issued' ELSE status END, paid_date = CASE WHEN status = 'paid' THEN NULL ELSE paid_date END"
	}

	await connection.execute(
		`UPDATE invoices
		 SET items = ?, total_amount = ?${statusSql}, updated_at = NOW()
		 WHERE id = ?`,
		[...params, targetId],
	)

	return { sourceCount: sourceRows.length, totalAmount, totalPaid, fullyPaid }
}

async function renderAddSourcesPage(
	res,
	target,
	{ selectedIds = [], error = null, status = 200 } = {},
) {
	const [candidates, sourceCount] = await Promise.all([
		loadAddableSourceInvoices(target.company_id, target.id),
		countMergedSources(target.id),
	])
	return res.status(status).render("pages/admin/invoice-add-sources", {
		target: { ...target, source_count: sourceCount },
		candidates,
		selectedIds,
		error,
	})
}

// FORM: tambahkan invoice satuan ke invoice gabungan yang sudah ada.
exports.showAddSourcesForm = async (req, res) => {
	try {
		const target = await getMergeTarget(req.params.uuid)
		if (!target) {
			return res
				.status(404)
				.render("pages/error", { message: "Invoice tidak ditemukan" })
		}

		const fail = (message, status = 400) =>
			renderAddSourcesPage(res, target, {
				selectedIds: parseIdList(req.query.ids),
				error: message,
				status,
			})

		if (target.merged_into_id) {
			return fail("Invoice ini adalah arsip hasil penggabungan dan tidak bisa ditambahi invoice.")
		}
		if ((target.document_type || "invoice") !== "invoice") {
			return fail("Hanya invoice yang bisa digabungkan.")
		}
		if (!(await countMergedSources(target.id))) {
			return fail("Invoice ini belum memiliki invoice sumber gabungan.")
		}

		return renderAddSourcesPage(res, target, {
			selectedIds: parseIdList(req.query.ids),
		})
	} catch (error) {
		console.error("Show add sources form error:", error)
		res.status(500).send("Terjadi kesalahan: " + error.message)
	}
}

// PROSES: tambahkan sumber baru tanpa mengubah data utama invoice gabungan
// (nomor, penerima, tanggal, share link, dan opsi PDF tetap).
exports.addSourcesToMerged = async (req, res) => {
	let connection
	let target = null
	try {
		const { uuid } = req.params
		const ids = parseIdList(req.body.invoice_ids)
		target = await getMergeTarget(uuid)

		if (!target) {
			return res
				.status(404)
				.render("pages/error", { message: "Invoice tidak ditemukan" })
		}

		const fail = (message, status = 400) =>
			renderAddSourcesPage(res, target, {
				selectedIds: ids,
				error: message,
				status,
			})

		if (target.merged_into_id) {
			return fail("Invoice ini adalah arsip hasil penggabungan dan tidak bisa ditambahi invoice.")
		}
		if ((target.document_type || "invoice") !== "invoice") {
			return fail("Hanya invoice yang bisa digabungkan.")
		}
		if (!(await countMergedSources(target.id))) {
			return fail("Invoice ini belum memiliki invoice sumber gabungan.")
		}
		if (!ids.length) {
			return fail("Pilih minimal 1 invoice untuk ditambahkan.")
		}
		if (ids.includes(uuid)) {
			return fail("Invoice gabungan tidak bisa ditambahkan ke dirinya sendiri.")
		}

		const candidates = await loadAddableSourceInvoices(
			target.company_id,
			target.id,
			ids,
		)
		if (candidates.length !== ids.length) {
			return fail(
				"Ada invoice yang tidak bisa ditambahkan. Pastikan invoice masih aktif, bertipe invoice, dan berasal dari perusahaan yang sama.",
			)
		}

		connection = await db.getConnection()
		await connection.beginTransaction()

		const [targetRows] = await connection.execute(
			`SELECT id, company_id, items, total_amount, status, document_type, merged_into_id
			 FROM invoices WHERE id = ? FOR UPDATE`,
			[uuid],
		)
		const lockedTarget = targetRows[0]
		if (!lockedTarget) {
			throw new Error("Invoice gabungan tidak ditemukan.")
		}
		if (lockedTarget.merged_into_id) {
			throw new Error("Invoice ini sudah menjadi arsip hasil penggabungan.")
		}
		if ((lockedTarget.document_type || "invoice") !== "invoice") {
			throw new Error("Hanya invoice yang bisa digabungkan.")
		}

		const placeholders = ids.map(() => "?").join(",")

		// Invoice gabungan lain tidak boleh ditambahkan ke gabungan ini.
		const [parentRows] = await connection.execute(
			`SELECT DISTINCT merged_into_id FROM invoices
			 WHERE merged_into_id IN (${placeholders})`,
			ids,
		)
		if (parentRows.length) {
			throw new Error(
				"Invoice gabungan lain tidak bisa ditambahkan. Pilih invoice satuan.",
			)
		}

		const [sourceRows] = await connection.execute(
			`SELECT id, invoice_number, recipient_name, total_amount, items
			 FROM invoices
			 WHERE id IN (${placeholders})
			   AND company_id = ?
			   AND document_type = 'invoice'
			   AND merged_into_id IS NULL
			 FOR UPDATE`,
			[...ids, lockedTarget.company_id],
		)
		if (sourceRows.length !== ids.length) {
			throw new Error(
				"Sebagian invoice sudah berubah. Silakan muat ulang halaman dan coba lagi.",
			)
		}

		// Tambahkan sumber baru tanpa mengubah struktur blok yang sudah ada.
		// (blok lama tetap, blok sumber baru di-append di akhir)
		const mergedItems = parseInvoiceItems(lockedTarget.items)
		let totalAmount = Number(lockedTarget.total_amount) || 0
		// totalAmount akan dihitung ulang dari blok final agar konsisten.
		for (const source of sourceRows) {
			const merged = buildMergeBlocks(source)
			mergedItems.push(...merged.blocks)
		}

		const [archiveResult] = await connection.execute(
			`UPDATE invoices
			 SET merged_into_id = ?, archived_at = NOW()
			 WHERE id IN (${placeholders}) AND merged_into_id IS NULL`,
			[uuid, ...ids],
		)
		if (archiveResult.affectedRows !== ids.length) {
			throw new Error("Sebagian invoice sudah berubah. Silakan ulangi proses.")
		}

		// Pembayaran sumber ikut pindah ke invoice gabungan.
		try {
			await connection.execute(
				`UPDATE payments SET invoice_id = ?
				 WHERE invoice_id IN (${placeholders})`,
				[uuid, ...ids],
			)
		} catch (err) {
			if (err.code !== "ER_NO_SUCH_TABLE") throw err
		}

		totalAmount = mergedItemsTotal(mergedItems)
		await connection.execute(
			`UPDATE invoices
			 SET items = ?, total_amount = ?, updated_at = NOW()
			 WHERE id = ?`,
			[JSON.stringify(mergedItems), totalAmount, uuid],
		)

		// Sinkronkan status setelah total berubah / pembayaran pindah.
		const [paidRows] = await connection.execute(
			"SELECT COALESCE(SUM(amount), 0) AS paid FROM payments WHERE invoice_id = ?",
			[uuid],
		)
		const totalPaid = Number(paidRows[0] && paidRows[0].paid) || 0
		if (lockedTarget.status !== "cancelled") {
			const fullyPaid = Math.round(totalPaid * 100) >= Math.round(totalAmount * 100) && Math.round(totalAmount * 100) > 0
			if (fullyPaid) {
				await connection.execute(
					"UPDATE invoices SET status = 'paid', paid_date = COALESCE(paid_date, CURDATE()) WHERE id = ?",
					[uuid],
				)
			} else if (lockedTarget.status === "paid") {
				await connection.execute(
					"UPDATE invoices SET status = 'issued', paid_date = NULL WHERE id = ?",
					[uuid],
				)
			}
		}

		await connection.commit()
		connection.release()
		connection = null

		await syncInvoicePaymentStatus(uuid)
		res.redirect(`/admin/invoice/${uuid}`)
	} catch (error) {
		if (connection) {
			try {
				await connection.rollback()
			} catch (rollbackError) {
				console.error("Add sources rollback error:", rollbackError.message)
			}
			connection.release()
		}
		console.error("Add sources to merged invoice error:", error)
		if (target) {
			return renderAddSourcesPage(res, target, {
				selectedIds: parseIdList(req.body && req.body.invoice_ids),
				error: error.message,
				status: 500,
			})
		}
		res.status(500).send("Terjadi kesalahan: " + error.message)
	}
}

// UPDATE INVOICE - ENDPOINT YANG SUDAH ADA (DIPERBAIKI)
// Catatan: document_type sengaja TIDAK di-update di sini. Form edit tidak
// mengirim document_type, sehingga meng-update-nya membuat nilai menjadi NULL
// dan penawaran berubah dianggap invoice. Perubahan jenis dokumen hanya boleh
// lewat convertToInvoice.
exports.updateInvoice = async (req, res) => {
	try {
		const { uuid } = req.params
		const {
			invoice_number,
			invoice_date,
			recipient_name,
			recipient_phone,
			recipient_npwp,
			recipient_address,
			items,
			taxes,
			discount_type = "none",
			discount_value = 0,
		} = req.body

		// Parse items dan taxes jika masih string
		let parsedItems =
			typeof items === "string" ? JSON.parse(items) : items || []
		let parsedTaxes =
			typeof taxes === "string" ? JSON.parse(taxes) : taxes || []

		// Hitung subtotal dari items (mendukung flat array dan grouped array)
		let subtotal = calculateSubtotal(parsedItems)

		// Hitung discount (dalam rupiah)
		const { discountType: normalizedDiscountType, discountAmount } =
			computeDiscountAmount(subtotal, discount_type, discount_value)

		// Subtotal setelah diskon
		const subtotalAfterDiscount = subtotal - discountAmount

		// Hitung tax amount dari percentage (berdasarkan subtotal setelah diskon)
		parsedTaxes = parsedTaxes.map((tax) => ({
			...tax,
			amount: (subtotalAfterDiscount * (tax.percentage || 0)) / 100,
		}))

		// Hitung total amount
		let totalAmount = subtotalAfterDiscount
		parsedTaxes.forEach((tax) => {
			totalAmount += tax.amount || 0
		})

		await db.execute(
			`
      UPDATE invoices 
      SET invoice_number=?, invoice_date=?, recipient_name=?, recipient_phone=?, recipient_npwp=?, recipient_address=?,
          items=?, taxes=?, discount_type=?, discount_value=?, total_amount=?, updated_at=NOW()
      WHERE id=?
    `,
			[
				invoice_number,
				invoice_date,
				recipient_name,
				recipient_phone,
				recipient_npwp || null,
				recipient_address || null,
				JSON.stringify(parsedItems),
				JSON.stringify(parsedTaxes),
				normalizedDiscountType,
				discountAmount,
				totalAmount,
				uuid,
			],
		)

		res.json({ success: true, message: "Invoice berhasil diupdate" })
	} catch (error) {
		console.error("Update invoice error:", error)
		res.status(500).json({ success: false, error: error.message })
	}
}

// UPDATE STATUS INVOICE
exports.updateStatus = async (req, res) => {
	try {
		const { uuid } = req.params
		const { status, paid_date } = req.body

		await db.execute("UPDATE invoices SET status=?, paid_date=? WHERE id=?", [
			status,
			paid_date || null,
			uuid,
		])

		res.json({ success: true })
	} catch (error) {
		res.status(500).json({ success: false, error: error.message })
	}
}

// DELETE INVOICE
exports.deleteInvoice = async (req, res) => {
	try {
		const { uuid } = req.params

		// Jika invoice gabungan dihapus, kembalikan invoice sumber dari arsip.
		// Pembayaran yang tadinya dipindahkan dikembalikan ke invoice sumber pertama
		// agar tidak menjadi data yatim.
		const [sources] = await db.execute(
			`SELECT id FROM invoices WHERE merged_into_id = ?
			 ORDER BY invoice_date ASC, invoice_number ASC`,
			[uuid],
		)
		if (sources.length) {
			try {
				await db.execute("UPDATE payments SET invoice_id = ? WHERE invoice_id = ?", [
					sources[0].id,
					uuid,
				])
			} catch (err) {
				if (err.code !== "ER_NO_SUCH_TABLE") throw err
			}
			await db.execute(
				`UPDATE invoices
				 SET merged_into_id = NULL, archived_at = NULL
				 WHERE merged_into_id = ?`,
				[uuid],
			)
		}
		await db.execute("DELETE FROM invoices WHERE id=?", [uuid])
		res.json({ success: true })
	} catch (error) {
		res.status(500).json({ success: false, error: error.message })
	}
}

// GENERATE SHARE LINK
exports.generateShareLink = async (req, res) => {
	try {
		const { uuid } = req.params
		const shareToken = await generateUniqueShareToken()

		// Set expiry ke 30 hari dari sekarang
		const expiresAt = new Date()
		expiresAt.setDate(expiresAt.getDate() + 30)

		// Cek apakah sudah ada share untuk invoice ini
		const [existing] = await db.execute(
			"SELECT id FROM invoice_shares WHERE invoice_id = ?",
			[uuid],
		)

		if (existing.length > 0) {
			// Update existing share
			await db.execute(
				`UPDATE invoice_shares 
				 SET share_token = ?, expires_at = ?, accessed_at = NULL, created_at = NOW() 
				 WHERE invoice_id = ?`,
				[shareToken, expiresAt, uuid],
			)
		} else {
			// Insert new share
			await db.execute(
				`INSERT INTO invoice_shares (invoice_id, share_token, expires_at, created_at) 
				 VALUES (?, ?, ?, NOW())`,
				[uuid, shareToken, expiresAt],
			)
		}

		const shareUrl = `${req.protocol}://${req.get(
			"host",
		)}/invoice/share/${shareToken}`
		res.json({ success: true, shareUrl, shareToken })
	} catch (error) {
		console.error("Generate share link error:", error)
		res.status(500).json({ success: false, error: error.message })
	}
}

// DOWNLOAD PDF
exports.downloadPDF = async (req, res) => {
	try {
		const { uuid, type } = req.params

		// Pastikan invoice punya share_token, jika tidak generate baru
		const [checkShare] = await db.execute(
			"SELECT share_token FROM invoice_shares WHERE invoice_id = ?",
			[uuid],
		)

		let shareToken = checkShare.length > 0 ? checkShare[0].share_token : null

		if (!shareToken) {
			// Generate share token jika tidak ada
			shareToken = await generateUniqueShareToken()
			const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) // 30 hari

			await db.execute(
				`INSERT INTO invoice_shares (invoice_id, share_token, expires_at, created_at) 
				 VALUES (?, ?, ?, NOW())`,
				[uuid, shareToken, expiresAt],
			)
			console.log(`[OK] Auto-generated share_token for invoice ${uuid}`)
		}

		const [rows] = await db.execute(
			`
      SELECT i.*, 
             c.name AS company_name, 
             c.address AS company_address, 
             c.phone AS company_phone,
             c.logo_path,
             c.bank_account_name, 
             c.bank_account_number, 
             c.bank_name,
             ? as share_token
      FROM invoices i 
      JOIN companies c ON i.company_id = c.id 
      WHERE i.id = ?
    `,
			[shareToken, uuid],
		)

		if (!rows.length) {
			return res.status(404).send("Invoice tidak ditemukan")
		}

		const invoice = rows[0]
		try {
			invoice.items =
				typeof invoice.items === "string"
					? JSON.parse(invoice.items)
					: invoice.items || []
			invoice.taxes =
				typeof invoice.taxes === "string"
					? JSON.parse(invoice.taxes)
					: invoice.taxes || []
		} catch (err) {
			invoice.items = []
			invoice.taxes = []
		}

		const templateType = type || "normal"
		const requestedName =
			typeof req.query.filename === "string" ? req.query.filename : ""
		const isTruthy = (value) =>
			value === true ||
			value === "true" ||
			value === "1" ||
			value === "on" ||
			Number(value) === 1

		// Dukungan simpan langsung lewat query (?save_filename=1&filename=...).
		if (isTruthy(req.query.save_filename)) {
			try {
				await db.execute(
					"UPDATE invoices SET custom_pdf_filename = ? WHERE id = ?",
					[sanitizeCustomFilename(requestedName) || null, uuid],
				)
				invoice.custom_pdf_filename = sanitizeCustomFilename(requestedName) || null
			} catch (saveErr) {
				console.error("Gagal menyimpan nama file custom:", saveErr.message)
				if (saveErr.code === "ER_BAD_FIELD_ERROR") {
					return res
						.status(500)
						.send(
							"Kolom nama file PDF belum ada di database. Jalankan db/migration-add-custom-pdf-filename.sql terlebih dahulu.",
						)
				}
			}
		}

		await attachPdfOptions(invoice)
		const pdfBuffer = await generatePDF(invoice, templateType, getBaseUrl(req))
		res.setHeader("Content-Type", "application/pdf")
		res.setHeader(
			"Content-Disposition",
			buildContentDisposition(
				"attachment",
				getAdminDownloadFilename(invoice, templateType, requestedName),
			),
		)
		res.send(pdfBuffer)
	} catch (error) {
		console.error("PDF error:", error)
		res.status(500).send("Terjadi kesalahan: " + error.message)
	}
}

// SIMPAN PENGATURAN NAMA FILE PDF (custom filename admin & mode nama file klien)
exports.savePdfFilename = async (req, res) => {
	try {
		const { uuid } = req.params
		const [rows] = await db.execute(
			`SELECT id, custom_pdf_filename, pdf_client_use_custom_filename
			 FROM invoices WHERE id = ?`,
			[uuid],
		)
		if (!rows.length) {
			return res
				.status(404)
				.json({ success: false, error: "Invoice tidak ditemukan" })
		}

		const current = rows[0]
		const body = req.body || {}
		const isTruthy = (value) =>
			value === true ||
			value === "true" ||
			value === "1" ||
			value === "on" ||
			Number(value) === 1

		const saveCustom = isTruthy(body.save_custom)
		const customBase = saveCustom
			? sanitizeCustomFilename(body.custom_filename) || null
			: current.custom_pdf_filename || null

		const clientUseCustom =
			body.client_use_custom === undefined
				? Number(current.pdf_client_use_custom_filename) === 1
					? 1
					: 0
				: isTruthy(body.client_use_custom)
					? 1
					: 0

		if (clientUseCustom === 1 && !customBase) {
			return res.status(400).json({
				success: false,
				error:
					"Nama file custom masih kosong. Isi nama file terlebih dahulu, atau matikan opsi nama custom untuk klien.",
			})
		}

		await db.execute(
			`UPDATE invoices
			 SET custom_pdf_filename = ?, pdf_client_use_custom_filename = ?
			 WHERE id = ?`,
			[customBase, clientUseCustom, uuid],
		)

		res.json({
			success: true,
			custom_filename: customBase,
			client_use_custom: clientUseCustom,
			message: "Pengaturan nama file berhasil disimpan",
		})
	} catch (error) {
		console.error("Save pdf filename error:", error)
		if (error.code === "ER_BAD_FIELD_ERROR") {
			return res.status(500).json({
				success: false,
				error:
					"Kolom nama file PDF belum ada di database. Jalankan db/migration-add-custom-pdf-filename.sql terlebih dahulu.",
			})
		}
		res.status(500).json({ success: false, error: error.message })
	}
}
// CONVERT PENAWARAN KE INVOICE
exports.convertToInvoice = async (req, res) => {
	try {
		const { uuid } = req.params
		await db.execute(
			"UPDATE invoices SET document_type='invoice', status='issued' WHERE id=? AND document_type='quotation'",
			[uuid]
		)
		res.json({ success: true, message: 'Penawaran berhasil dikonversi ke Invoice' })
	} catch (error) {
		console.error('Convert to invoice error:', error)
		res.status(500).json({ success: false, error: error.message })
	}
}

// REKENING PERUSAHAAN (multi rekening, dipakai bersama invoice dari company yang sama)
exports.getBankAccounts = async (req, res) => {
	try {
		const invoice = await getInvoiceWithCompany(req.params.uuid)
		if (!invoice) {
			return res.status(404).json({ success: false, error: "Invoice tidak ditemukan" })
		}
		res.json({
			success: true,
			companyName: invoice.company_name,
			accounts: await getAccountsByCompany(invoice.company_id),
		})
	} catch (error) {
		console.error("Get bank accounts error:", error)
		res.status(500).json({ success: false, error: error.message })
	}
}

exports.createBankAccount = async (req, res) => {
	try {
		const invoice = await getInvoiceWithCompany(req.params.uuid)
		if (!invoice) {
			return res.status(404).json({ success: false, error: "Invoice tidak ditemukan" })
		}
		const account = normalizeAccountBody(req.body)
		if (!account.bank_name || !account.account_number) {
			return res.status(400).json({
				success: false,
				error: "Nama bank dan nomor rekening wajib diisi",
			})
		}

		const [existing] = await db.execute(
			"SELECT COUNT(*) AS n FROM company_bank_accounts WHERE company_id = ?",
			[invoice.company_id],
		)
		const isDefault = account.is_default || Number(existing[0].n) === 0
		if (isDefault) {
			await db.execute(
				"UPDATE company_bank_accounts SET is_default = 0 WHERE company_id = ?",
				[invoice.company_id],
			)
		}

		const [result] = await db.execute(
			`INSERT INTO company_bank_accounts
			 (company_id, bank_name, account_number, account_name, is_default)
			 VALUES (?, ?, ?, ?, ?)`,
			[
				invoice.company_id,
				account.bank_name,
				account.account_number,
				account.account_name,
				isDefault ? 1 : 0,
			],
		)
		res.json({ success: true, id: result.insertId, isDefault: Boolean(isDefault) })
	} catch (error) {
		console.error("Create bank account error:", error)
		res.status(500).json({ success: false, error: error.message })
	}
}

exports.updateBankAccount = async (req, res) => {
	try {
		const invoice = await getInvoiceWithCompany(req.params.uuid)
		if (!invoice) {
			return res.status(404).json({ success: false, error: "Invoice tidak ditemukan" })
		}
		const account = normalizeAccountBody(req.body)
		if (!account.bank_name || !account.account_number) {
			return res.status(400).json({
				success: false,
				error: "Nama bank dan nomor rekening wajib diisi",
			})
		}

		const [owned] = await db.execute(
			"SELECT id FROM company_bank_accounts WHERE id = ? AND company_id = ?",
			[req.params.accountId, invoice.company_id],
		)
		if (!owned.length) {
			return res.status(404).json({ success: false, error: "Rekening tidak ditemukan" })
		}

		if (account.is_default) {
			await db.execute(
				"UPDATE company_bank_accounts SET is_default = 0 WHERE company_id = ?",
				[invoice.company_id],
			)
		}

		await db.execute(
			`UPDATE company_bank_accounts
			 SET bank_name = ?, account_number = ?, account_name = ?, is_default = ?
			 WHERE id = ?`,
			[
				account.bank_name,
				account.account_number,
				account.account_name,
				account.is_default,
				req.params.accountId,
			],
		)
		res.json({ success: true })
	} catch (error) {
		console.error("Update bank account error:", error)
		res.status(500).json({ success: false, error: error.message })
	}
}

exports.deleteBankAccount = async (req, res) => {
	try {
		const invoice = await getInvoiceWithCompany(req.params.uuid)
		if (!invoice) {
			return res.status(404).json({ success: false, error: "Invoice tidak ditemukan" })
		}
		const [result] = await db.execute(
			"DELETE FROM company_bank_accounts WHERE id = ? AND company_id = ?",
			[req.params.accountId, invoice.company_id],
		)
		if (!result.affectedRows) {
			return res.status(404).json({ success: false, error: "Rekening tidak ditemukan" })
		}
		res.json({ success: true })
	} catch (error) {
		console.error("Delete bank account error:", error)
		res.status(500).json({ success: false, error: error.message })
	}
}

// Opsi tampilan PDF NORMAL (dotmatrix sengaja tidak terpengaruh)
exports.savePdfOptions = async (req, res) => {
	try {
		const invoice = await getInvoiceWithCompany(req.params.uuid)
		if (!invoice) {
			return res.status(404).json({ success: false, error: "Invoice tidak ditemukan" })
		}

		const isTrue = (value) =>
			value === true || value === "true" || Number(value) === 1
		const showBank = isTrue(req.body.show_bank)
		const showPaidNotice = isTrue(req.body.show_paid_notice)
		const showPaymentTracking = isTrue(req.body.show_payment_tracking)
		const requestedIds = parseSelectedIds(req.body.account_ids)
		const selected = await getAccountsByIds(invoice.company_id, requestedIds)
		const safeIds = showBank ? selected.map((account) => account.id) : []

		await db.execute(
			`UPDATE invoices
			 SET pdf_show_bank = ?, pdf_bank_account_ids = ?, pdf_show_paid_notice = ?,
			     show_payment_tracking = ?
			 WHERE id = ?`,
			[
				showBank ? 1 : 0,
				JSON.stringify(safeIds),
				showPaidNotice ? 1 : 0,
				showPaymentTracking ? 1 : 0,
				req.params.uuid,
			],
		)

		res.json({ success: true, selectedAccountIds: safeIds })
	} catch (error) {
		console.error("Save PDF options error:", error)
		res.status(500).json({ success: false, error: error.message })
	}
}
// Lepas satu invoice sumber dari invoice gabungan (restore arsip).
// Struktur blok gabungan yang sudah ada dipertahankan; blok milik sumber yang
// dilepas dihapus saja, lalu total/status dihitung ulang.
exports.detachSourceFromMerged = async (req, res) => {
	let connection
	try {
		const { uuid } = req.params
		const sourceId = String(req.body.source_id || "").trim()
		if (!sourceId) return res.status(400).json({ success: false, error: "source_id wajib diisi." })

		connection = await db.getConnection()
		await connection.beginTransaction()

		const [targetRows] = await connection.execute(
			`SELECT id, status, merged_into_id, document_type, items
			 FROM invoices WHERE id = ? FOR UPDATE`,
			[uuid],
		)
		const target = targetRows[0]
		if (!target) throw new Error("Invoice gabungan tidak ditemukan.")
		if (target.merged_into_id) throw new Error("Invoice ini adalah arsip, bukan invoice gabungan.")
		if ((target.document_type || "invoice") !== "invoice") throw new Error("Bukan invoice.")

		const [sourceRows] = await connection.execute(
			`SELECT id, merged_into_id FROM invoices WHERE id = ? FOR UPDATE`,
			[sourceId],
		)
		const source = sourceRows[0]
		if (!source || String(source.merged_into_id) !== String(uuid)) {
			throw new Error("Invoice sumber tidak ditemukan di gabungan ini.")
		}

		// Lepas sumber. Pembayaran tetap di invoice gabungan (riwayat pembayaran merge
		// tidak dipetakan per-sumber); admin bisa sesuaikan manual bila perlu.
		await connection.execute(
			`UPDATE invoices
			 SET merged_into_id = NULL, archived_at = NULL, updated_at = NOW()
			 WHERE id = ? AND merged_into_id = ?`,
			[sourceId, uuid],
		)

		const currentItems = parseInvoiceItems(target.items)
		const remainingBlocks = currentItems.filter(
			(b) => String(b?.source_invoice_id || "") !== String(sourceId),
		)
		const totalAmount = mergedItemsTotal(remainingBlocks)

		const [paidRows] = await connection.execute(
			"SELECT COALESCE(SUM(amount), 0) AS paid FROM payments WHERE invoice_id = ?",
			[uuid],
		)
		const totalPaid = Number(paidRows[0] && paidRows[0].paid) || 0
		const fullyPaid =
			Math.round(totalPaid * 100) >= Math.round(totalAmount * 100) &&
			Math.round(totalAmount * 100) > 0

		let statusSql = ""
		const params = [JSON.stringify(remainingBlocks), totalAmount]
		if (target.status === "cancelled") {
			statusSql = ", status = 'cancelled'"
		} else if (fullyPaid) {
			statusSql = ", status = 'paid', paid_date = COALESCE(paid_date, CURDATE())"
		} else {
			statusSql =
				", status = CASE WHEN status = 'paid' THEN 'issued' ELSE status END, paid_date = CASE WHEN status = 'paid' THEN NULL ELSE paid_date END"
		}
		await connection.execute(
			`UPDATE invoices
			 SET items = ?, total_amount = ?${statusSql}, updated_at = NOW()
			 WHERE id = ?`,
			[...params, uuid],
		)

		const [countRows] = await connection.execute(
			"SELECT COUNT(*) AS total FROM invoices WHERE merged_into_id = ?",
			[uuid],
		)

		await connection.commit()
		connection.release()
		connection = null

		res.json({
			success: true,
			sourceCount: Number(countRows[0]?.total || 0),
			totalAmount,
			totalPaid,
			fullyPaid,
		})
	} catch (error) {
		if (connection) {
			try { await connection.rollback() } catch (_) {}
			connection.release()
		}
		console.error("Detach source from merged error:", error)
		res.status(500).json({ success: false, error: error.message })
	}
}

// Ubah urutan blok (group/add-on) di invoice gabungan berdasarkan urutan source_invoice_id.
exports.reorderMergedBlocks = async (req, res) => {
	let connection
	try {
		const { uuid } = req.params
		const order = parseIdList(req.body.order || req.body.source_ids || [])
		if (!order.length) return res.status(400).json({ success: false, error: "Urutan kosong." })

		connection = await db.getConnection()
		await connection.beginTransaction()

		const [targetRows] = await connection.execute(
			`SELECT id, status, merged_into_id, items, document_type
			 FROM invoices WHERE id = ? FOR UPDATE`,
			[uuid],
		)
		const target = targetRows[0]
		if (!target) throw new Error("Invoice gabungan tidak ditemukan.")
		if (target.merged_into_id) throw new Error("Invoice ini adalah arsip, bukan invoice gabungan.")

		const [sourceRows] = await connection.execute(
			`SELECT id FROM invoices WHERE merged_into_id = ?
			 ORDER BY invoice_date ASC, invoice_number ASC`,
			[uuid],
		)
		const sourceIds = sourceRows.map((r) => String(r.id))
		const sameSet =
			sourceIds.length === order.length && sourceIds.every((id) => order.includes(String(id)))
		if (!sameSet) throw new Error("Urutan tidak cocok dengan daftar sumber invoice gabungan.")

		const blocks = normalizeMergedBlocks(target.items)
		const ordered = reorderBlocksBySourceIds(blocks, order.map(String))
		const totalAmount = mergedItemsTotal(ordered)

		await connection.execute(
			`UPDATE invoices SET items = ?, total_amount = ?, updated_at = NOW() WHERE id = ?`,
			[JSON.stringify(ordered), totalAmount, uuid],
		)

		// Sync status berdasarkan total/pembayaran (konservatif).
		const [paidRows] = await connection.execute(
			"SELECT COALESCE(SUM(amount), 0) AS paid FROM payments WHERE invoice_id = ?",
			[uuid],
		)
		const totalPaid = Number(paidRows[0] && paidRows[0].paid) || 0
		if (target.status !== "cancelled") {
			const fullyPaid =
				Math.round(totalPaid * 100) >= Math.round(totalAmount * 100) &&
				Math.round(totalAmount * 100) > 0
			if (fullyPaid) {
				await connection.execute(
					"UPDATE invoices SET status='paid', paid_date=COALESCE(paid_date,CURDATE()) WHERE id=?",
					[uuid],
				)
			} else if (target.status === "paid") {
				await connection.execute(
					"UPDATE invoices SET status='issued', paid_date=NULL WHERE id=?",
					[uuid],
				)
			}
		}

		await connection.commit()
		connection.release()
		connection = null
		res.json({ success: true, totalAmount })
	} catch (error) {
		if (connection) {
			try { await connection.rollback() } catch (_) {}
			connection.release()
		}
		console.error("Reorder merged blocks error:", error)
		res.status(500).json({ success: false, error: error.message })
	}
}
