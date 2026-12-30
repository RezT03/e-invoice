// Nama file PDF pendek dan konsisten untuk download.
//   inv-(N)NOMOR.pdf   invoice, template normal
//   inv-(DX)NOMOR.pdf  invoice, template dotmatrix
//   qt-(N)NOMOR.pdf    penawaran/quotation, template normal
//   qt-(DX)NOMOR.pdf   penawaran/quotation, template dotmatrix
//
// Bila admin mengatur nama file custom, nama tersebut dipakai apa adanya
// (ditambah .pdf) sesuai aturan admin/klien di bawah.

const MAX_NUMBER_LENGTH = 80
const MAX_CUSTOM_BASE_LENGTH = 150

function sanitizeNumber(value) {
	const clean = String(value == null ? "" : value)
		.trim()
		// Karakter yang bermasalah di nama file diganti "-".
		.replace(/[\\/:*?"<>|]+/g, "-")
		.replace(/\s+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, MAX_NUMBER_LENGTH)
		.replace(/-+$/g, "")

	return clean || "document"
}

function getDocumentFilename(document, templateType) {
	const isQuotation = document && document.document_type === "quotation"
	const prefix = isQuotation ? "qt" : "inv"
	const marker = templateType === "dotmatrix" ? "DX" : "N"
	const number = sanitizeNumber(document && document.invoice_number)

	return `${prefix}-(${marker})${number}.pdf`
}

// Membersihkan nama file custom dari input admin. Spasi tetap dipertahankan
// (mis. "Invoice Kepada Test"), ekstensi .pdf opsional di input dan diseragamkan.
// Mengembalikan nama TANPA ekstensi .pdf (string kosong bila tidak valid).
function sanitizeCustomFilename(value) {
	let clean = String(value == null ? "" : value)
		.trim()
		.replace(/(\.pdf)+$/i, "")
		// Karakter ilegal di nama file Windows / path / kontrol -> spasi
		.replace(/[\\/:*?"<>|\x00-\x1f\x7f]+/g, " ")
		.replace(/\s+/g, " ")
		.replace(/^[\s.]+|[\s.]+$/g, "")
		.slice(0, MAX_CUSTOM_BASE_LENGTH)
		.replace(/[\s.]+$/g, "")

	// Hindari nama reserved Windows (CON, NUL, COM1, dst.)
	if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(clean)) {
		clean = "File-" + clean
	}

	return clean
}

// Mengembalikan "<nama>.pdf" atau null bila nama custom kosong.
function buildCustomPdfFilename(value) {
	const base = sanitizeCustomFilename(value)
	return base ? `${base}.pdf` : null
}

// Nama file untuk download ADMIN:
// 1. Nama yang diketik di modal download saat ini (sekali pakai / akan disimpan)
// 2. Nama custom yang sudah tersimpan di invoice
// 3. Nama otomatis bawaan (inv-(N)... / qt-(DX)..., dst.)
function getAdminDownloadFilename(invoice, templateType, requestedName) {
	return (
		buildCustomPdfFilename(requestedName) ||
		buildCustomPdfFilename(invoice && invoice.custom_pdf_filename) ||
		getDocumentFilename(invoice, templateType)
	)
}

// Nama file untuk download KLIEN (share link publik & cek invoice):
// Hanya memakai nama custom bila admin mengaktifkan opsi tersebut DAN nama
// custom sudah tersimpan. Selain itu selalu nama otomatis (asli).
function getClientDownloadFilename(invoice, templateType) {
	if (invoice && Number(invoice.pdf_client_use_custom_filename) === 1) {
		const custom = buildCustomPdfFilename(invoice.custom_pdf_filename)
		if (custom) return custom
	}
	return getDocumentFilename(invoice, templateType)
}

// Header Content-Disposition dengan fallback ASCII dan dukungan UTF-8 (RFC 5987).
function buildContentDisposition(disposition, filename) {
	const fallback = String(filename)
		.replace(/[^\x20-\x7E]/g, "_")
		.replace(/["\\]/g, "_")

	return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`
}

module.exports = {
	getDocumentFilename,
	sanitizeNumber,
	sanitizeCustomFilename,
	buildCustomPdfFilename,
	getAdminDownloadFilename,
	getClientDownloadFilename,
	buildContentDisposition,
}
