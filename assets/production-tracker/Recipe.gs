// ============================================================
// Recipe.gs
// Recipe scaling helpers, shared by the web app's recipe preview and
// every cost/stock calculation in Costing.gs, Output.gs, Validations.gs.
//
// RECEIPES SHEET COLUMN MAPPING (0-indexed):
//   Col A (0) : (unused / row ID)
//   Col B (1) : Product Name
//   Col C (2) : Ingredient Name
//   Col D (3) : UOM
//   Col E (4) : Recipe Qty for the recipe's own reference batch (NOT per Kg —
//               see getScaledIngredients, which normalizes using Col F + Total Input/Output)
//   Col F (5) : % of Input
//   Col G (6) : FG / SFG Flag ('FG' or 'SFG')
//   Col H (7) : Batch Prefix
//   Col I (8) : MAP Tray Weight (Kg) — FG only. Fixed weight of one tray of this
//               product, set once on the product's header row. Source of
//               truth for converting MAP Trays Received into actual weight.
// ============================================================

// ── Per-Execution Sheet Cache ────────────────────────────────

/**
 * Caches full-sheet reads for reference data that's never written to during
 * a single request (Receipes, Rate Master) — avoids re-reading the same
 * unchanged sheet multiple times across the several functions a single
 * button click touches. Global vars reset fresh for every new Apps Script
 * execution, so this can never leak stale data across separate requests.
 */
const _refSheetCache = {};
function getCachedSheetValues(ss, sheetName) {
  if (!(sheetName in _refSheetCache)) {
    const sheet = ss.getSheetByName(sheetName);
    _refSheetCache[sheetName] = sheet ? sheet.getDataRange().getValues() : null;
  }
  return _refSheetCache[sheetName];
}

// ── Helpers ──────────────────────────────────────────────────

/**
 * Gets recipe qty from a Receipes data row.
 * Tries Col E (index 4) first, falls back to Col D (index 3).
 */
function getQty(row) {
  if (typeof row[4] === 'number') return row[4];
  if (typeof row[3] === 'number') return row[3];
  return 0;
}

/**
 * Scans Receipes master data for a product and returns its FG/SFG type plus
 * ingredient quantities normalized to "per 1 Kg of output".
 *
 * The Recipe/Qty column (E) holds quantities for whatever reference batch
 * size that recipe happens to be written at (e.g. an 18.5 Kg batch), NOT
 * already-normalized per-Kg amounts — so weight-based ingredients are
 * derived from each ingredient's "% of Input" share (Col F) combined with
 * the recipe's own Total Input / Total Output figures, which cancels out
 * the reference batch size. Pcs-based ingredients (e.g. Silver Varak)
 * aren't part of the input mass balance, so they're scaled directly
 * against the recipe's Total Output instead.
 *
 * Tolerates both "Total Input"/"Total Output" and bare "Input"/"Output"
 * labels, and either label appearing in Col C or Col D, since both forms
 * exist in the live sheet.
 */
function getScaledIngredients(masterData, productName) {
  productName = productName.toString().trim();
  const rows = [];
  let type = 'FG';
  let inProduct = false;
  let totalInputRef = 0;
  let totalOutputRef = 0;

  for (let i = 1; i < masterData.length; i++) {
    const rowProduct = masterData[i][1].toString().trim();

    if (rowProduct) {
      if (rowProduct === productName) {
        inProduct = true;
        type = (masterData[i][6] || 'FG').toString().trim() || 'FG';
      } else if (inProduct) {
        break;
      } else {
        continue;
      }
    }

    if (!inProduct) continue;

    const name = masterData[i][2] ? masterData[i][2].toString().trim() : '';
    const altLabel = masterData[i][3] ? masterData[i][3].toString().trim() : '';
    const lowerName = name.toLowerCase();
    const lowerAlt = altLabel.toLowerCase();

    if (lowerName === 'total output' || lowerName === 'output' || lowerAlt === 'output' || lowerAlt === 'total output') {
      totalOutputRef = parseFloat(masterData[i][4]) || totalOutputRef;
      continue;
    }
    if (lowerName === 'total input' || lowerName === 'input' || lowerAlt === 'input' || lowerAlt === 'total input') {
      totalInputRef = parseFloat(masterData[i][4]) || totalInputRef;
      continue;
    }

    if (name) {
      let pct = parseFloat(masterData[i][5]) || 0;
      if (pct > 1) pct = pct / 100; // tolerate "54.8" as well as "0.548"
      rows.push({
        name: name,
        uom: (masterData[i][3] || '').toString().trim(),
        pctOfInput: pct,
        rawQty: getQty(masterData[i])
      });
    }
  }

  if (totalOutputRef <= 0) {
    Logger.log('WARNING: Total Output not found for "' + productName + '" — scaling may be wrong.');
  }
  if (totalInputRef <= 0) totalInputRef = totalOutputRef; // assume ~1:1 yield if missing

  const yieldRatio = totalOutputRef > 0 ? (totalInputRef / totalOutputRef) : 1;

  const ingredients = rows.map(function(r) {
    const isPcs = r.uom.toLowerCase() === 'pcs';
    const qtyPerKg = isPcs
      ? (totalOutputRef > 0 ? r.rawQty / totalOutputRef : 0)
      : yieldRatio * r.pctOfInput;
    return { name: r.name, uom: r.uom, qty: qtyPerKg };
  });

  return { found: inProduct, type: type, ingredients: ingredients };
}

/**
 * Gets the batch prefix for a product from Receipes master data.
 */
function getBatchPrefix(masterData, productName) {
  for (let i = 1; i < masterData.length; i++) {
    if (masterData[i][1].toString().trim() !== productName.toString().trim()) continue;
    return (masterData[i][7] || '').toString().trim();
  }
  return 'BATCH';
}

/**
 * Gets the fixed tray weight (Kg) for an FG product from Receipes master
 * data (Col I). This is the source of truth for converting MAP Trays Received
 * at MAP into the batch's actual weight — Received Weight = Trays x this.
 */
function getTrayWeight(masterData, productName) {
  for (let i = 1; i < masterData.length; i++) {
    if (masterData[i][1].toString().trim() !== productName.toString().trim()) continue;
    return parseFloat(masterData[i][8]) || 0; // Col I
  }
  return 0;
}
