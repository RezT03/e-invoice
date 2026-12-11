// Tambah invoice satuan ke invoice gabungan.
document.addEventListener("DOMContentLoaded", () => {
	const selectAll = document.getElementById("selectAllSources")
	const button = document.getElementById("btnAddSources")
	const summary = document.getElementById("sourceSelectionSummary")
	const amount = document.getElementById("sourceSelectionAmount")
	const checkboxes = Array.from(document.querySelectorAll(".source-select"))

	if (!checkboxes.length) return

	function rupiah(value) {
		return "Rp " + Math.round(Number(value) || 0).toLocaleString("id-ID")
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

		if (selectAll) {
			selectAll.checked = count > 0 && count === checkboxes.length
			selectAll.indeterminate = count > 0 && count < checkboxes.length
		}

		if (summary) {
			summary.textContent = count
				? `${count} invoice dipilih`
				: "Belum ada invoice dipilih"
		}
		if (amount) amount.textContent = rupiah(total)
		if (button) button.disabled = count === 0
	}

	checkboxes.forEach((checkbox) => {
		checkbox.addEventListener("change", updateSelection)
	})

	if (selectAll) {
		selectAll.addEventListener("change", () => {
			checkboxes.forEach((checkbox) => {
				checkbox.checked = selectAll.checked
			})
			updateSelection()
		})
	}

	updateSelection()
})
