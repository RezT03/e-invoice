// Tambah invoice satuan ke invoice gabungan.
document.addEventListener("DOMContentLoaded", () => {
	const selectAll = document.getElementById("selectAllSources")
	const button = document.getElementById("btnAddSources")
	const summary = document.getElementById("sourceSelectionSummary")
	const amount = document.getElementById("sourceSelectionAmount")
	const searchInput = document.getElementById("sourceSearchFilter")
	const sortSelect = document.getElementById("sourceSortFilter")
	const tbody = document.getElementById("mergeCandidatesBody")
	const visibleCount = document.getElementById("sourceVisibleCount")
	const noMatchRow = document.getElementById("mergeNoMatchRow")
	const checkboxes = Array.from(document.querySelectorAll(".source-select"))
	const rows = Array.from(document.querySelectorAll("#mergeCandidatesBody tr[data-search]"))

	if (!checkboxes.length) return

	function rupiah(value) {
		return "Rp " + Math.round(Number(value) || 0).toLocaleString("id-ID")
	}

	function visibleCheckboxes() {
		return checkboxes.filter((cb) => {
			const row = cb.closest("tr")
			return row && row.style.display !== "none"
		})
	}

	function updateSelection() {
		let count = 0
		let total = 0

		checkboxes.forEach((checkbox) => {
			const row = checkbox.closest("tr")
			if (row) row.classList.toggle("is-selected", checkbox.checked)
			if (checkbox.checked) {
				count += 1
				total += Number(checkbox.dataset.amount) || 0
			}
		})

		const visible = visibleCheckboxes()
		const visibleChecked = visible.filter((cb) => cb.checked).length
		if (selectAll) {
			selectAll.checked = visible.length > 0 && visibleChecked === visible.length
			selectAll.indeterminate = visibleChecked > 0 && visibleChecked < visible.length
		}

		if (summary) {
			summary.textContent = count
				? count + " invoice dipilih"
				: "Belum ada invoice dipilih"
		}
		if (amount) amount.textContent = rupiah(total)
		if (button) button.disabled = count === 0
	}

	function applyFilterAndSort() {
		const q = String((searchInput && searchInput.value) || "").trim().toLowerCase()
		const sort = (sortSelect && sortSelect.value) || "date_asc"

		const filtered = rows.filter((row) => {
			const hay = row.dataset.search || ""
			const match = !q || hay.includes(q)
			row.style.display = match ? "" : "none"
			return match
		})

		filtered.sort((a, b) => {
			const da = a.dataset.date || ""
			const db = b.dataset.date || ""
			const na = (a.dataset.name || "").toLowerCase()
			const nb = (b.dataset.name || "").toLowerCase()
			const noa = (a.dataset.number || "").toLowerCase()
			const nob = (b.dataset.number || "").toLowerCase()
			const aa = Number(a.dataset.amount) || 0
			const ab = Number(b.dataset.amount) || 0
			switch (sort) {
				case "date_desc": return db.localeCompare(da) || noa.localeCompare(nob)
				case "name_asc": return na.localeCompare(nb) || da.localeCompare(db)
				case "name_desc": return nb.localeCompare(na) || da.localeCompare(db)
				case "number_asc": return noa.localeCompare(nob)
				case "amount_desc": return ab - aa || db.localeCompare(da)
				case "date_asc":
				default: return da.localeCompare(db) || noa.localeCompare(nob)
			}
		})

		if (tbody) {
			filtered.forEach((row) => tbody.appendChild(row))
			rows.filter((r) => r.style.display === "none").forEach((row) => tbody.appendChild(row))
			if (noMatchRow) tbody.appendChild(noMatchRow)
		}

		if (visibleCount) visibleCount.textContent = String(filtered.length)
		if (noMatchRow) noMatchRow.style.display = filtered.length ? "none" : ""
		updateSelection()
	}

	checkboxes.forEach((checkbox) => {
		checkbox.addEventListener("change", updateSelection)
	})

	if (selectAll) {
		selectAll.addEventListener("change", () => {
			visibleCheckboxes().forEach((checkbox) => {
				checkbox.checked = selectAll.checked
			})
			updateSelection()
		})
	}

	if (searchInput) searchInput.addEventListener("input", applyFilterAndSort)
	if (sortSelect) sortSelect.addEventListener("change", applyFilterAndSort)

	applyFilterAndSort()
})
