// Invoice Detail Page Scripts

let editItems = []
let editTaxes = []
let editDiscountType = "none"
let editDiscountValue = 0

document.addEventListener("DOMContentLoaded", function () {
	const shareToken = document.querySelector("[data-share-token]")
	if (shareToken && shareToken.dataset.shareToken) {
		const token = shareToken.dataset.shareToken
		const protocol = window.location.protocol
		const host = window.location.host
		const shareLink = `${protocol}//${host}/invoice/share/${token}`

		const shareLinkInput = document.getElementById("shareLink")
		const shareLinkContainer = document.getElementById("shareLinkContainer")
		const noShareLinkMsg = document.getElementById("noShareLinkMsg")

		if (shareLinkInput) {
			shareLinkInput.value = shareLink
			if (shareLinkContainer) shareLinkContainer.style.display = "block"
			if (noShareLinkMsg) noShareLinkMsg.style.display = "none"
		}
	}

	// Status select listener to toggle paidDate
	const statusSelect = document.getElementById("statusSelect")
	if (statusSelect) {
		statusSelect.addEventListener("change", function () {
			const paidWrapper = document.getElementById("paidDateWrapper")
			if (paidWrapper) {
				paidWrapper.style.display = this.value === "paid" ? "block" : "none"
			}
		})
	}

	// Setup edit form submit handler
	const editForm = document.getElementById("editInvoiceForm")
	if (editForm) {
		editForm.addEventListener("submit", submitEditInvoice)
	}
})

// Helper function to format date for input[type="date"]
function formatDateForInput(dateString) {
	if (!dateString) return ""
	const date = new Date(dateString)
	if (isNaN(date.getTime())) return ""
	const year = date.getFullYear()
	const month = String(date.getMonth() + 1).padStart(2, "0")
	const day = String(date.getDate()).padStart(2, "0")
	return `${year}-${month}-${day}`
}

function convertToInvoice() {
	const invoiceId = document.querySelector("[data-invoice-id]").dataset.invoiceId

	if (confirm("Konversi Penawaran ini menjadi Invoice resmi? Nomor dan data akan tetap tersimpan, dan dokumen akan diubah menjadi Invoice.")) {
		fetch(`/admin/invoice/${invoiceId}/convert-to-invoice`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
		})
			.then((res) => res.json())
			.then((data) => {
				if (data.success) {
					alert("Dokumen berhasil dikonversi menjadi Invoice!")
					location.reload()
				} else {
					alert("Gagal: " + (data.error || "Terjadi kesalahan"))
				}
			})
			.catch((err) => {
				console.error("Error:", err)
				alert("Terjadi kesalahan jaringan")
			})
	}
}

function generateShareLink() {
	const invoiceId = document.querySelector("[data-invoice-id]").dataset.invoiceId

	if (confirm("Buat atau perbarui share link publik?")) {
		fetch(`/admin/invoice/${invoiceId}/generate-share`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
		})
			.then((res) => res.json())
			.then((data) => {
				if (data.success) {
					alert("Share link berhasil dibuat!")
					location.reload()
				} else {
					alert("Gagal membuat share link")
				}
			})
			.catch((err) => {
				console.error("Error:", err)
				alert("Terjadi kesalahan")
			})
	}
}

function copyShareLink() {
	const shareLink = document.getElementById("shareLink")
	if (shareLink) {
		shareLink.select()
		document.execCommand("copy")
		alert("Link publik telah disalin!")
	}
}

// ===================== EDIT MODAL =====================

function openEditM() {
	const invoiceId = document.querySelector("[data-invoice-id]").dataset.invoiceId

	fetch(`/admin/invoice/${invoiceId}/data`)
		.then((res) => {
			if (!res.ok) throw new Error(`HTTP error! status: ${res.status}`)
			return res.json()
		})
		.then((invoice) => {
			document.getElementById("invoice_no").value = invoice.invoice_number || ""
			document.getElementById("inv_date").value = formatDateForInput(invoice.invoice_date)
			document.getElementById("edit_recipient_name").value = invoice.recipient_name || ""
			document.getElementById("edit_recipient_phone").value = invoice.recipient_phone || ""
			document.getElementById("edit_recipient_npwp").value = invoice.recipient_npwp || ""
			document.getElementById("edit_recipient_address").value = invoice.recipient_address || ""

			editItems = typeof invoice.items === "string" ? JSON.parse(invoice.items) : invoice.items || []
			editTaxes = typeof invoice.taxes === "string" ? JSON.parse(invoice.taxes) : invoice.taxes || []

			// PENTING: di database discount_value selalu menyimpan NOMINAL RUPIAH diskon.
			// Untuk tipe percentage, konversi kembali ke angka persen agar input (%)
			// tidak terisi nominal rupiah (yang bisa merusak total saat disimpan ulang).
			const storedDiscountAmount = Number(invoice.discount_value) || 0
			const currentSubtotal = getEditSubtotal()
			if (invoice.discount_type === "percentage" && storedDiscountAmount > 0 && currentSubtotal > 0) {
				editDiscountType = "percentage"
				editDiscountValue = Number(((storedDiscountAmount / currentSubtotal) * 100).toFixed(2))
			} else if (invoice.discount_type === "nominal" && storedDiscountAmount > 0) {
				editDiscountType = "nominal"
				editDiscountValue = storedDiscountAmount
			} else {
				editDiscountType = "none"
				editDiscountValue = 0
			}

			const discountTypeSelect = document.getElementById("edit_discount_type")
			if (discountTypeSelect) {
				discountTypeSelect.value = editDiscountType
			}
			updateEditDiscountLabel(true)

			renderEditItems()
			renderEditTaxes()
			calculateEditTotal()

			document.getElementById("editInvoiceModal").style.display = "block"
		})
		.catch((err) => {
			console.error("Error loading invoice:", err)
			alert("Gagal memuat data: " + err.message)
		})
}

function closeEditModal() {
	document.getElementById("editInvoiceModal").style.display = "none"
}

function renderEditItems() {
	const container = document.getElementById("itemsListEdit")
	container.innerHTML = ""

	editItems.forEach((item, index) => {
		if (item.is_group || item.is_addon) {
			const isAddon = !!item.is_addon
			const blockDiv = document.createElement("div")
			blockDiv.className = "edit-group-block"
			blockDiv.style.cssText = isAddon
				? "background: #fff7ed; border: 1px solid #fed7aa; border-radius: 6px; padding: 10px; margin-bottom: 12px;"
				: "background: #f0f4ff; border: 1px solid #c7d7fe; border-radius: 6px; padding: 10px; margin-bottom: 12px;"

			let subItemsHtml = ""
			;(item.items || []).forEach((sub, subIdx) => {
				const lineTot = Math.round((sub.quantity || 0) * (sub.price || 0))
				subItemsHtml += `
					<div class="item-row" style="margin-bottom: 6px;">
						<input type="text" placeholder="Deskripsi" value="${escapeHtmlAttr(sub.description || sub.name || "")}" 
							onchange="updateEditSubItem(${index}, ${subIdx}, 'description', this.value)" required />
						<input type="text" placeholder="Satuan" value="${escapeHtmlAttr(sub.unit || "")}" 
							onchange="updateEditSubItem(${index}, ${subIdx}, 'unit', this.value)" />
						<input type="number" placeholder="Qty" value="${sub.quantity || 0}" step="0.01" min="0"
							oninput="updateEditSubItem(${index}, ${subIdx}, 'quantity', parseFloat(this.value) || 0, this)" required />
						<input type="number" placeholder="Harga" value="${sub.price || 0}" step="0.01" min="0"
							oninput="updateEditSubItem(${index}, ${subIdx}, 'price', parseFloat(this.value) || 0, this)" required />
						<input type="text" readonly value="Rp ${lineTot.toLocaleString('id-ID')}" style="background:#f4f6fb;" />
						<button type="button" class="remove-btn" onclick="removeEditSubItem(${index}, ${subIdx})" title="Hapus item">×</button>
					</div>
				`
			})

			const label = isAddon ? "Add-on:" : "Group:"
			const nameValue = isAddon ? (item.addon_name || item.group_name || "") : (item.group_name || "")
			const nameField = isAddon ? "addon_name" : "group_name"
			const namePlaceholder = isAddon ? "Nama Add-on (mis: Transportasi)" : "Nama Group (mis: I. Musik)"
			const borderColor = isAddon ? "#fdba74" : "#93b4fd"
			const accent = isAddon ? "#c2410c" : "#0356fc"
			const addLabel = isAddon ? "+ Tambah Item Add-on" : "+ Tambah Item di Group Ini"
			const removeLabel = isAddon ? "Hapus Add-on" : "Hapus Group"
			const copyBtn = isAddon ? "" : `<button type="button" class="btn btn-sm" onclick="copyEditGroup(${index})" style="padding: 4px 8px; font-size: 0.78rem; background: #e0e7ff; color: #3730a3; border: 1px solid #c7d2fe;"><i class="fa-solid fa-copy"></i> Copy</button>`

			blockDiv.innerHTML = `
				<div style="display: flex; gap: 8px; align-items: center; margin-bottom: 8px; flex-wrap: wrap;">
					<span style="font-weight: 700; color: ${accent}; font-size: 0.85rem; white-space: nowrap;">${label}</span>
					<input type="text" value="${escapeHtmlAttr(nameValue)}" 
						placeholder="${namePlaceholder}"
						oninput="editItems[${index}].${nameField} = this.value"
						style="flex: 1; min-width: 180px; padding: 4px 8px; border: 1px solid ${borderColor}; border-radius: 4px; font-weight: 600;" />
					${copyBtn}
					<button type="button" class="remove-btn" onclick="removeEditItem(${index})" title="${removeLabel}" style="padding: 4px 8px; font-size: 0.78rem;">${removeLabel}</button>
				</div>
				<div class="sub-items-container" style="padding-left: 8px; border-left: 2px solid ${accent};">
					${subItemsHtml}
					<button type="button" class="btn btn-sm" onclick="addEditSubItem(${index})" style="margin-top: 4px; font-size: 0.8rem; background: ${isAddon ? '#fff7ed' : '#e8f0ff'}; color: ${accent}; border: 1px dashed ${accent};">${addLabel}</button>
				</div>
			`
			container.appendChild(blockDiv)
		} else {
			const row = document.createElement("div")
			row.className = "item-row"
			const lineTot = Math.round((item.quantity || 0) * (item.price || 0))
			row.innerHTML = `
				<input type="text" placeholder="Deskripsi" value="${escapeHtmlAttr(item.description || item.name || "")}" 
					onchange="updateEditItem(${index}, 'description', this.value)" required />
				<input type="text" placeholder="Satuan" value="${escapeHtmlAttr(item.unit || "")}" 
					onchange="updateEditItem(${index}, 'unit', this.value)" />
				<input type="number" placeholder="Qty" value="${item.quantity || 0}" step="0.01" min="0"
					oninput="updateEditItem(${index}, 'quantity', parseFloat(this.value) || 0, this)" required />
				<input type="number" placeholder="Harga" value="${item.price || 0}" step="0.01" min="0"
					oninput="updateEditItem(${index}, 'price', parseFloat(this.value) || 0, this)" required />
				<input type="text" readonly value="Rp ${lineTot.toLocaleString('id-ID')}" style="background:#f4f6fb;" />
				<button type="button" class="remove-btn" onclick="removeEditItem(${index})">×</button>
			`
			container.appendChild(row)
		}
	})
}

function escapeHtmlAttr(str) {
	return String(str || "").replace(/"/g, "&quot;")
}

// Perbarui kolom total per baris tanpa mengganti DOM, agar input tetap fokus.
function updateEditLineTotal(inputEl, quantity, price) {
	if (!inputEl) return
	const row = inputEl.closest && inputEl.closest(".item-row")
	if (!row) return
	const totalEl = row.querySelector('input[readonly], .item-total')
	if (!totalEl) return

	const total = Math.round((Number(quantity) || 0) * (Number(price) || 0))
	const text = `Rp ${total.toLocaleString("id-ID")}`
	if (totalEl.tagName === "INPUT") totalEl.value = text
	else totalEl.textContent = text
}

function addEditGroup() {
	editItems.push({
		is_group: true,
		group_name: "Grup Baru",
		items: [{ description: "", unit: "", quantity: 1, price: 0 }]
	})
	renderEditItems()
	calculateEditTotal()
}

function addEditAddon() {
	editItems.push({
		is_addon: true,
		addon_name: "Add-on",
		items: [{ description: "", unit: "", quantity: 1, price: 0 }]
	})
	renderEditItems()
	calculateEditTotal()
}

function copyEditGroup(index) {
	const src = editItems[index]
	if (!src || !src.is_group) return
	const copy = {
		is_group: true,
		group_name: (src.group_name || "Grup") + " (copy)",
		items: (src.items || []).map(i => ({ ...i }))
	}
	editItems.splice(index + 1, 0, copy)
	renderEditItems()
	calculateEditTotal()
}

function addEditSubItem(groupIndex) {
	if (!editItems[groupIndex].items) editItems[groupIndex].items = []
	editItems[groupIndex].items.push({ description: "", unit: "", quantity: 1, price: 0 })
	renderEditItems()
	calculateEditTotal()
}

function updateEditSubItem(groupIndex, subIndex, field, value, inputEl) {
	const sub = editItems[groupIndex] && editItems[groupIndex].items
		? editItems[groupIndex].items[subIndex]
		: null
	if (!sub) return

	sub[field] = value
	updateEditLineTotal(inputEl, sub.quantity, sub.price)
	calculateEditTotal()
}

function removeEditSubItem(groupIndex, subIndex) {
	if (editItems[groupIndex] && editItems[groupIndex].items) {
		editItems[groupIndex].items.splice(subIndex, 1)
		renderEditItems()
		calculateEditTotal()
	}
}

function addEditItem() {
	editItems.push({ description: "", unit: "", quantity: 1, price: 0 })
	renderEditItems()
	calculateEditTotal()
}

function updateEditItem(index, field, value, inputEl) {
	const item = editItems[index]
	if (!item) return

	item[field] = value
	updateEditLineTotal(inputEl, item.quantity, item.price)
	calculateEditTotal()
}

function removeEditItem(index) {
	editItems.splice(index, 1)
	renderEditItems()
	calculateEditTotal()
}

// Taxes in modal
function renderEditTaxes() {
	const container = document.getElementById("taxesListEdit")
	container.innerHTML = ""

	editTaxes.forEach((tax, index) => {
		const row = document.createElement("div")
		row.className = "tax-row"
		row.innerHTML = `
			<input type="text" placeholder="Nama Pajak" value="${escapeHtmlAttr(tax.name || "")}" 
				onchange="updateEditTax(${index}, 'name', this.value)" required />
			<input type="number" placeholder="Persentase (%)" value="${tax.percentage || 0}" step="0.01" min="0" max="100"
				oninput="updateEditTax(${index}, 'percentage', parseFloat(this.value) || 0)" required />
			<button type="button" class="remove-btn" onclick="removeEditTax(${index})">×</button>
		`
		container.appendChild(row)
	})
}

function addEditTax() {
	editTaxes.push({ name: "", percentage: 0 })
	renderEditTaxes()
	calculateEditTotal()
}

function updateEditTax(index, field, value) {
	editTaxes[index][field] = value
	calculateEditTotal()
}

function removeEditTax(index) {
	editTaxes.splice(index, 1)
	renderEditTaxes()
	calculateEditTotal()
}

// Discount in modal
function getEditSubtotal() {
	let subtotal = 0
	editItems.forEach((item) => {
		if (item.is_group || item.is_addon) {
			;(item.items || []).forEach((sub) => {
				subtotal += (Number(sub.quantity) || 0) * (Number(sub.price) || 0)
			})
		} else {
			subtotal += (Number(item.quantity) || 0) * (Number(item.price) || 0)
		}
	})
	return subtotal
}

// preserveValue === true dipakai saat mengisi modal dari data DB (nilai sudah sesuai tipe).
// Saat admin mengganti Tipe Diskon lewat dropdown, nilai dikonversi ke satuan baru
// supaya misalnya Rp 100.000 tidak berubah menjadi 100.000%.
function updateEditDiscountLabel(preserveValue) {
	const keepValue = preserveValue === true
	const select = document.getElementById("edit_discount_type")
	const label = document.getElementById("edit_discountLabel")
	const input = document.getElementById("edit_discount_value")
	if (!select || !input || !label) return

	const type = select.value
	const prevType = editDiscountType
	const prevValue = parseFloat(input.value) || 0
	const subtotal = getEditSubtotal()

	let prevAmount = 0
	if (prevType === "percentage") prevAmount = (subtotal * prevValue) / 100
	else if (prevType === "nominal") prevAmount = prevValue

	let nextValue = 0

	if (type === "percentage") {
		label.textContent = "Diskon (%):"
		input.placeholder = "Misal: 10 untuk 10%"
		input.step = "0.01"
		input.max = "100"
		nextValue = keepValue
			? editDiscountValue
			: prevType === "nominal"
				? (subtotal > 0 ? Number(((prevAmount / subtotal) * 100).toFixed(2)) : 0)
				: prevValue
	} else if (type === "nominal") {
		label.textContent = "Diskon (Rp):"
		input.placeholder = "Misal: 50000"
		input.step = "1"
		input.removeAttribute("max")
		nextValue = keepValue
			? editDiscountValue
			: prevType === "percentage"
				? Math.round(prevAmount * 100) / 100
				: prevValue
	} else {
		label.textContent = "Diskon:"
		input.placeholder = "0"
		input.removeAttribute("max")
		nextValue = 0
	}

	editDiscountType = type
	editDiscountValue = Number(nextValue) || 0
	input.value = editDiscountValue

	calculateEditTotal()
}

function updateEditDiscountValue() {
	editDiscountValue = Math.max(0, parseFloat(document.getElementById("edit_discount_value").value) || 0)
	calculateEditTotal()
}

function calculateEditTotal() {
	const subtotal = getEditSubtotal()

	let discountAmount = 0
	if (editDiscountType === "percentage") {
		discountAmount = Math.min(subtotal, (subtotal * Math.min(editDiscountValue, 100)) / 100)
	} else if (editDiscountType === "nominal") {
		discountAmount = Math.min(subtotal, editDiscountValue)
	}

	const subtotalAfterDiscount = subtotal - discountAmount

	let totalTax = 0
	editTaxes.forEach((tax) => {
		const taxAmount = (subtotalAfterDiscount * (tax.percentage || 0)) / 100
		tax.amount = taxAmount
		totalTax += taxAmount
	})

	const total = subtotalAfterDiscount + totalTax

	const el = document.getElementById("editTotalAmount")
	if (el) {
		el.textContent = Math.round(total).toLocaleString("id-ID")
	}
}

function submitEditInvoice(e) {
	e.preventDefault()

	const invoiceId = document.querySelector("[data-invoice-id]").dataset.invoiceId

	// Pastikan nilai diskon terbaru dari input ikut terkirim (bukan state lama)
	const typeSelect = document.getElementById("edit_discount_type")
	const valueInput = document.getElementById("edit_discount_value")
	const currentDiscountType = typeSelect ? typeSelect.value : editDiscountType
	const currentDiscountInput = valueInput
		? Math.max(0, parseFloat(valueInput.value) || 0)
		: editDiscountValue

	const formData = {
		invoice_number: document.getElementById("invoice_no").value,
		invoice_date: document.getElementById("inv_date").value,
		recipient_name: document.getElementById("edit_recipient_name").value,
		recipient_phone: document.getElementById("edit_recipient_phone").value,
		recipient_npwp: document.getElementById("edit_recipient_npwp").value,
		recipient_address: document.getElementById("edit_recipient_address").value,
		items: editItems,
		taxes: editTaxes,
		discount_type: currentDiscountType,
		discount_value: currentDiscountInput,
	}

	fetch(`/admin/invoice/${invoiceId}/update`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(formData),
	})
		.then((res) => res.json())
		.then((data) => {
			if (data.success) {
				alert("Dokumen berhasil diperbarui")
				location.reload()
			} else {
				alert("Gagal: " + (data.error || "Unknown error"))
			}
		})
		.catch((err) => {
			console.error("Error:", err)
			alert("Terjadi kesalahan saat mengupdate")
		})
}

function updateStatus() {
	const invoiceId = document.querySelector("[data-invoice-id]").dataset.invoiceId
	const status = document.getElementById("statusSelect").value
	const paidDate = document.getElementById("paidDate")?.value

	fetch(`/admin/invoice/${invoiceId}/status`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ status, paid_date: paidDate || null }),
	})
		.then((res) => res.json())
		.then((data) => {
			if (data.success) {
				alert("Status berhasil diperbarui")
				location.reload()
			} else {
				alert("Gagal memperbarui status")
			}
		})
		.catch((err) => {
			console.error("Error:", err)
			alert("Terjadi kesalahan")
		})
}

function deleteInvoice() {
	const invoiceId = document.querySelector("[data-invoice-id]").dataset.invoiceId

	if (confirm("Anda yakin ingin menghapus dokumen ini? Aksi ini tidak dapat dibatalkan.")) {
		fetch(`/admin/invoice/${invoiceId}/delete`, {
			method: "DELETE",
		})
			.then((res) => res.json())
			.then((data) => {
				if (data.success) {
					alert("Dokumen berhasil dihapus")
					window.location.href = "/admin/invoice/history"
				} else {
					alert("Gagal menghapus dokumen")
				}
			})
			.catch((err) => {
				console.error("Error:", err)
				alert("Terjadi kesalahan")
			})
	}
}

// Close modal when clicking outside
window.onclick = function (event) {
	const modal = document.getElementById("editInvoiceModal")
	if (event.target === modal) {
		closeEditModal()
	}
	const pdfModal = document.getElementById("pdfDownloadModal")
	if (pdfModal && event.target === pdfModal) {
		closePdfDownloadModal()
	}
}

function getMergeTargetId() {
	const el = document.getElementById('mergedSourcesBanner')
	return el ? el.dataset.mergeTargetId : null
}

function toggleMergeReorderMode() {
	const actions = document.getElementById('mergeReorderActions')
	const btn = document.getElementById('btnReorderMergedSources')
	const show = actions && actions.style.display === 'none'
	if (actions) actions.style.display = show ? 'flex' : 'none'
	if (btn) btn.classList.toggle('active', show)
}

function cancelMergeReorderMode() {
	window.location.reload()
}

function moveMergedSource(sourceId, dir) {
	const list = document.getElementById('mergeSourcesList')
	if (!list) return
	const chips = Array.from(list.querySelectorAll('.merge-source-chip'))
	const idx = chips.findIndex((el) => el.dataset.sourceId === String(sourceId))
	const next = idx + dir
	if (idx < 0 || next < 0 || next >= chips.length) return
	if (dir < 0) list.insertBefore(chips[idx], chips[next])
	else list.insertBefore(chips[next], chips[idx])
	Array.from(list.querySelectorAll('.merge-source-chip')).forEach((el, i) => {
		const n = el.querySelector('.merge-source-order')
		if (n) n.textContent = String(i + 1)
	})
	const actions = document.getElementById('mergeReorderActions')
	if (actions) actions.style.display = 'flex'
}

async function saveMergedSourceOrder() {
	const targetId = getMergeTargetId()
	const list = document.getElementById('mergeSourcesList')
	if (!targetId || !list) return
	const order = Array.from(list.querySelectorAll('.merge-source-chip')).map((el) => el.dataset.sourceId)
	try {
		const res = await fetch('/admin/invoice/' + targetId + '/reorder-blocks', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ order }),
		})
		const data = await res.json()
		if (!data.success) throw new Error(data.error || 'Gagal menyimpan urutan')
		window.location.reload()
	} catch (err) {
		alert(err.message || 'Gagal menyimpan urutan')
	}
}

async function detachMergedSource(sourceId, invoiceNumber) {
	const targetId = getMergeTargetId()
	if (!targetId) return
	const ok = confirm('Lepas invoice ' + invoiceNumber + ' dari gabungan ini? Invoice akan kembali aktif (arsip dilepas).')
	if (!ok) return
	try {
		const res = await fetch('/admin/invoice/' + targetId + '/detach-source', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ source_id: sourceId }),
		})
		const data = await res.json()
		if (!data.success) throw new Error(data.error || 'Gagal melepas invoice')
		window.location.reload()
	} catch (err) {
		alert(err.message || 'Gagal melepas invoice')
	}
}

// ===================== DOWNLOAD PDF & NAMA FILE CUSTOM =====================

// Pratinjau pembersihan nama file di sisi klien (mengikuti server).
function cleanPdfBaseClient(value) {
	let clean = String(value || "")
		.trim()
		.replace(/(\.pdf)+$/i, "")
		.replace(/[\\/:*?"<>|\x00-\x1f\x7f]+/g, " ")
		.replace(/\s+/g, " ")
		.replace(/^[\s.]+|[\s.]+$/g, "")
		.slice(0, 150)
		.replace(/[\s.]+$/g, "")
	if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(clean)) {
		clean = "File-" + clean
	}
	return clean
}

function setPdfStatus(message, isError) {
	const el = document.getElementById("pdfFilenameStatus")
	if (!el) return
	el.textContent = message || ""
	el.style.color = isError ? "#dc2626" : "#15803d"
}

function updatePdfCardLabels(savedCustom, clientUseCustom) {
	const savedLabel = document.getElementById("pdfCardSavedName")
	const clientLabel = document.getElementById("pdfCardClientMode")
	if (savedLabel) {
		savedLabel.textContent = savedCustom ? savedCustom + ".pdf" : "Otomatis"
	}
	if (clientLabel) {
		clientLabel.textContent =
			clientUseCustom && savedCustom
				? "Custom: " + savedCustom + ".pdf"
				: "Otomatis (asli)"
	}
}

function openPdfDownloadModal() {
	const modal = document.getElementById("pdfDownloadModal")
	if (!modal) return

	const input = document.getElementById("pdfCustomFilenameInput")
	const templateSelect = document.getElementById("pdfDownloadTemplate")
	const saveChk = document.getElementById("pdfSaveFilenameChk")
	const clientChk = document.getElementById("pdfClientUseCustomChk")

	// Isi awal input dengan nama custom tersimpan (bila ada) agar sekali klik
	// download berikutnya langsung memakai nama tersebut tanpa mengetik ulang.
	if (input) input.value = modal.dataset.savedCustom || ""
	if (templateSelect) templateSelect.value = "normal"
	if (saveChk) saveChk.checked = false
	if (clientChk) clientChk.checked = modal.dataset.clientUseCustom === "1"

	setPdfStatus("", false)
	updatePdfFilenamePreview()
	modal.style.display = "block"
}

function closePdfDownloadModal() {
	const modal = document.getElementById("pdfDownloadModal")
	if (modal) modal.style.display = "none"
}

function updatePdfFilenamePreview() {
	const modal = document.getElementById("pdfDownloadModal")
	if (!modal) return
	const input = document.getElementById("pdfCustomFilenameInput")
	const templateSelect = document.getElementById("pdfDownloadTemplate")
	const preview = document.getElementById("pdfFilenamePreview")

	const template =
		templateSelect && templateSelect.value === "dotmatrix" ? "dotmatrix" : "normal"
	const autoName =
		template === "dotmatrix"
			? modal.dataset.autoDotmatrix
			: modal.dataset.autoNormal
	const savedCustom = modal.dataset.savedCustom || ""
	const typed = input ? input.value : ""
	const typedBase = cleanPdfBaseClient(typed)

	if (input) {
		input.placeholder = savedCustom
			? savedCustom + ".pdf"
			: autoName || "invoice.pdf"
	}
	if (preview) {
		preview.textContent = typedBase
			? typedBase + ".pdf"
			: savedCustom
				? savedCustom + ".pdf"
				: autoName || "invoice.pdf"
	}
}

function onPdfClientChkChange() {
	const clientChk = document.getElementById("pdfClientUseCustomChk")
	const saveChk = document.getElementById("pdfSaveFilenameChk")
	// Klien membutuhkan nama custom yang tersimpan di server, jadi bila opsi
	// klien diaktifkan maka opsi simpan nama otomatis ikut dicentang.
	if (clientChk && clientChk.checked && saveChk) {
		saveChk.checked = true
	}
}

async function persistPdfFilenameSettings() {
	const modal = document.getElementById("pdfDownloadModal")
	if (!modal) return { ok: false, error: "Modal tidak ditemukan" }

	const docId = modal.dataset.docId
	const input = document.getElementById("pdfCustomFilenameInput")
	const saveChk = document.getElementById("pdfSaveFilenameChk")
	const clientChk = document.getElementById("pdfClientUseCustomChk")

	const payload = {
		custom_filename: input ? input.value : "",
		save_custom: Boolean(saveChk && saveChk.checked),
		client_use_custom: Boolean(clientChk && clientChk.checked),
	}

	try {
		const res = await fetch("/admin/invoice/" + docId + "/pdf-filename", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(payload),
		})
		const data = await res.json()
		if (!res.ok || !data.success) {
			return {
				ok: false,
				error: data.error || "Gagal menyimpan pengaturan nama file",
			}
		}

		modal.dataset.savedCustom = data.custom_filename || ""
		modal.dataset.clientUseCustom = data.client_use_custom ? "1" : "0"
		updatePdfCardLabels(
			data.custom_filename || "",
			Boolean(data.client_use_custom),
		)
		updatePdfFilenamePreview()
		return { ok: true, data }
	} catch (err) {
		return { ok: false, error: err.message || "Gagal menghubungi server" }
	}
}

async function savePdfFilenameSettingsButton() {
	setPdfStatus("Menyimpan...", false)
	const result = await persistPdfFilenameSettings()
	if (!result.ok) {
		setPdfStatus(result.error, true)
		alert("Gagal menyimpan: " + result.error)
		return
	}
	setPdfStatus("Pengaturan nama file berhasil disimpan.", false)
}

async function downloadPdfWithCustomName() {
	const modal = document.getElementById("pdfDownloadModal")
	if (!modal) return

	const docId = modal.dataset.docId
	const input = document.getElementById("pdfCustomFilenameInput")
	const templateSelect = document.getElementById("pdfDownloadTemplate")
	const saveChk = document.getElementById("pdfSaveFilenameChk")
	const clientChk = document.getElementById("pdfClientUseCustomChk")

	const template =
		templateSelect && templateSelect.value === "dotmatrix" ? "dotmatrix" : "normal"
	const typed = input ? input.value : ""
	const saveCustom = Boolean(saveChk && saveChk.checked)
	const clientUseCustom = Boolean(clientChk && clientChk.checked)
	const clientChanged =
		(clientUseCustom ? "1" : "0") !== (modal.dataset.clientUseCustom || "0")

	// Simpan dulu ke DB bila admin meminta simpan nama atau mengubah opsi klien.
	if (saveCustom || clientChanged) {
		setPdfStatus("Menyimpan pengaturan nama file...", false)
		const result = await persistPdfFilenameSettings()
		if (!result.ok) {
			setPdfStatus(result.error, true)
			alert("Gagal menyimpan nama file: " + result.error)
			return
		}
		setPdfStatus("Pengaturan tersimpan. Mengunduh PDF...", false)
	}

	// Nama untuk download kali ini:
	// - input terisi -> pakai isi input
	// - input kosong -> biarkan server memakai nama custom tersimpan / otomatis
	let url =
		"/admin/invoice/" + encodeURIComponent(docId) + "/pdf/" + encodeURIComponent(template)
	if (String(typed).trim() !== "") {
		url += "?filename=" + encodeURIComponent(typed)
	}

	const link = document.createElement("a")
	link.href = url
	link.setAttribute("download", "")
	document.body.appendChild(link)
	link.click()
	document.body.removeChild(link)

	setTimeout(() => {
		closePdfDownloadModal()
	}, 300)
}
