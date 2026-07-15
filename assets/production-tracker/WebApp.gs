// ============================================================
// WebApp.gs
// Google Apps Script Web App server-side functions.
// Restricted to @yourcompany.com accounts.
//
// All functions in this file are called via google.script.run
// from Index.html — they must not throw; return { success, error }
// objects instead so the UI can handle failures gracefully.
//
// SFG: New Production creates a pending row directly in SFG Stock Tracker
// & Cost; Production Done completes it with a real weight (unchanged
// two-step flow).
//
// FG: New Production creates a pending row in FG Yield & Cost Tracker AND
// locks its cost right there (RM + SFG + Rework Cost, off Expected Output
// - Rework Used — see createPendingFGRow in Output.gs). No weight exists
// yet. The batch then flows through a pipeline entirely within that one
// row (see Output.gs's FG_STATUS): Production Done (batch number assigned;
// SFG stock is physically deducted HERE, since SFG is consumed the moment
// cooking happens, not later — still no weight) -> Cutting/Ladoo Making
// (cutting wastage recorded, sent to MAP) -> MAP (single step: enters MAP
// Trays Packed, a count; Final Output and Packed FG Cost are derived from
// it via the fixed MAP Tray Weight).
//
// The web app is the only supported way to enter data (no onEdit support),
// so every check runs before anything is written.
// ============================================================

// ── Entry Point ───────────────────────────────────────────────

/**
 * Serves the web app. Blocks non-@yourcompany.com accounts.
 * ?action=rmIssued&id=... routes to the RM issue confirmation flow
 * (RMIssuance.gs); ?action=extraMaterialIssued&id=... routes to the Extra
 * Material issue confirmation flow (ExtraMaterial.gs) — both instead of the
 * main app.
 */
function doGet(e) {
  const user = Session.getActiveUser().getEmail();
  if (!user || !user.endsWith('@yourcompany.com')) {
    return HtmlService.createHtmlOutput(
      '<div style="font-family:sans-serif;padding:48px;max-width:480px">' +
      '<h2 style="color:#dc3545">Access Denied</h2>' +
      '<p>This app is restricted to <strong>@yourcompany.com</strong> accounts.</p>' +
      '<p style="color:#666">You are signed in as: <code>' + (user || 'not signed in') + '</code></p>' +
      '<p><a href="https://accounts.google.com/signout">Sign out</a> and try with a company account.</p>' +
      '</div>'
    );
  }

  if (e && e.parameter && e.parameter.action === 'rmIssued') {
    return handleRMIssuedPage(e, user);
  }
  if (e && e.parameter && e.parameter.action === 'extraMaterialIssued') {
    return handleExtraMaterialIssuedPage(e, user);
  }

  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('Production Tracker')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

// ── Data Getters ─────────────────────────────────────────────

/**
 * Returns all unique products from Receipes sheet.
 * @returns {Array<{ name: string, type: string }>}
 */
function getProducts() {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName('Receipes');
    if (!sheet) return [];

    const data = sheet.getDataRange().getValues();
    const seen = {};
    const products = [];

    for (let i = 1; i < data.length; i++) {
      const name = data[i][1].toString().trim();
      if (!name || seen[name]) continue;
      seen[name] = true;
      products.push({
        name: name,
        type: (data[i][6] || 'FG').toString().trim() || 'FG'
      });
    }

    // SFG products first, then FG — alphabetical within each group
    return products.sort(function(a, b) {
      if (a.type !== b.type) return a.type === 'SFG' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  } catch (err) {
    Logger.log('getProducts error: ' + err.message);
    return [];
  }
}

/**
 * Returns recipe details for a product (ingredients + type).
 * @returns {{ productName, type, ingredients: Array<{name, qty, uom}> } | null}
 */
function getRecipeDetails(productName) {
  try {
    productName = productName.toString().trim();
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const masterData = getCachedSheetValues(ss, 'Receipes');
    if (!masterData) return null;

    const scaled = getScaledIngredients(masterData, productName);
    if (!scaled.found) return null;

    const rateData = getCachedSheetValues(ss, 'Rate Master');
    const rateMap = rateData ? getCurrentRateMap(rateData, new Date()) : {};
    const missingRates = getUnpricedIngredients_(masterData, rateMap, productName);

    return { productName: productName, type: scaled.type, ingredients: scaled.ingredients, missingRates: missingRates };
  } catch (err) {
    Logger.log('getRecipeDetails error: ' + err.message);
    return null;
  }
}

/**
 * Returns productions awaiting "Production Done": pending IN rows in SFG
 * Stock Tracker & Cost (Batch No blank) plus FG Yield & Cost Tracker rows
 * with Status = Awaiting Production.
 * @returns {Array<{ row, sheetType, date, rawDate, productName, expectedOutput, reworkUsed, type }>}
 */
function getAwaitingProductionDone() {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const tz = Session.getScriptTimeZone();
    const results = [];

    const sfgSheet = ss.getSheetByName('SFG Stock Tracker & Cost');
    if (sfgSheet) {
      const data = sfgSheet.getDataRange().getValues();
      for (let i = 1; i < data.length; i++) {
        const batchNo = data[i][1] ? data[i][1].toString().trim() : '';
        const type = data[i][3] ? data[i][3].toString().trim() : '';
        if (type !== 'IN' || batchNo) continue; // only pending (uncompleted) IN rows

        const productName = data[i][2] ? data[i][2].toString().trim() : '';
        const expectedOutput = parseFloat(data[i][4]) || 0;
        if (!productName || expectedOutput <= 0) continue;

        const date = data[i][0];
        results.push({
          row: i + 1,
          sheetType: 'SFG',
          date: date ? Utilities.formatDate(new Date(date), tz, 'dd/MM/yyyy') : '',
          rawDate: date ? new Date(date).toISOString() : '',
          productName: productName,
          expectedOutput: expectedOutput,
          reworkUsed: 0,
          type: 'SFG'
        });
      }
    }

    const fgSheet = ss.getSheetByName('FG Yield & Cost Tracker');
    if (fgSheet) {
      const data = fgSheet.getDataRange().getValues();
      for (let i = 1; i < data.length; i++) {
        const status = data[i][10] ? data[i][10].toString().trim() : ''; // Col K: Status
        if (status !== FG_STATUS.AWAITING_PRODUCTION) continue;

        const productName = data[i][2] ? data[i][2].toString().trim() : '';
        const expectedOutput = parseFloat(data[i][3]) || 0;
        if (!productName || expectedOutput <= 0) continue;

        const date = data[i][0];
        results.push({
          row: i + 1,
          sheetType: 'FG',
          date: date ? Utilities.formatDate(new Date(date), tz, 'dd/MM/yyyy') : '',
          rawDate: date ? new Date(date).toISOString() : '',
          productName: productName,
          expectedOutput: expectedOutput,
          reworkUsed: parseFloat(data[i][4]) || 0,
          type: 'FG'
        });
      }
    }

    return results;
  } catch (err) {
    Logger.log('getAwaitingProductionDone error: ' + err.message);
    return [];
  }
}

/**
 * Returns FG batches awaiting Cutting/Ladoo Making (Status = Awaiting Cutting).
 * @returns {Array<{ row, batchNo, productName, date, rawDate }>}
 */
function getAwaitingCutting() {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const fgSheet = ss.getSheetByName('FG Yield & Cost Tracker');
    if (!fgSheet) return [];

    const data = fgSheet.getDataRange().getValues();
    const tz = Session.getScriptTimeZone();
    const results = [];

    for (let i = 1; i < data.length; i++) {
      const status = data[i][10] ? data[i][10].toString().trim() : ''; // Col K: Status
      if (status !== FG_STATUS.AWAITING_CUTTING) continue;

      const date = data[i][0];
      results.push({
        row: i + 1,
        batchNo: data[i][1].toString().trim(),
        productName: data[i][2].toString().trim(),
        date: date ? Utilities.formatDate(new Date(date), tz, 'dd/MM/yyyy') : '',
        rawDate: date ? new Date(date).toISOString() : ''
      });
    }

    return results;
  } catch (err) {
    Logger.log('getAwaitingCutting error: ' + err.message);
    return [];
  }
}

/**
 * Returns FG batches waiting at the MAP team stage — Status = At MAP.
 * MAP is a single step now, so there's no sub-stage tagging.
 * @returns {Array<{ row, batchNo, productName, cuttingWastage, date, rawDate }>}
 */
function getMapQueue() {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const fgSheet = ss.getSheetByName('FG Yield & Cost Tracker');
    if (!fgSheet) return [];

    const data = fgSheet.getDataRange().getValues();
    const tz = Session.getScriptTimeZone();
    const results = [];

    for (let i = 1; i < data.length; i++) {
      const status = data[i][10] ? data[i][10].toString().trim() : ''; // Col K: Status
      if (status !== FG_STATUS.AT_MAP) continue;

      const date = data[i][0];
      results.push({
        row: i + 1,
        batchNo: data[i][1].toString().trim(),
        productName: data[i][2].toString().trim(),
        cuttingWastage: parseFloat(data[i][13]) || 0, // Col N
        date: date ? Utilities.formatDate(new Date(date), tz, 'dd/MM/yyyy') : '',
        rawDate: date ? new Date(date).toISOString() : ''
      });
    }

    return results;
  } catch (err) {
    Logger.log('getMapQueue error: ' + err.message);
    return [];
  }
}

/**
 * Returns the current rework stock balance for a product.
 */
function getReworkStock(productName) {
  try {
    productName = productName.toString().trim();
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const rwSheet = ss.getSheetByName('Rework Ledger');
    if (!rwSheet) return 0;
    return getReworkBalance(rwSheet, productName);
  } catch (err) {
    return 0;
  }
}

// ── Submissions ──────────────────────────────────────────────

/**
 * Submits a new production entry. Writes a pending row directly into SFG
 * Stock Tracker & Cost (SFG products) or FG Yield & Cost Tracker (FG
 * products) — no weight is captured for FG until MAP. All checks run
 * before anything is written, so there's never a row to roll back.
 *
 * @returns {{ success: bool, row?: number, sheetType?, productName?, expectedOutput?, reworkUsed?, type?, stockError? }}
 */
function submitProductionEntry(productName, expectedOutput, reworkUsed) {
  try {
    productName = productName.toString().trim();
    expectedOutput = parseFloat(expectedOutput);
    reworkUsed = parseFloat(reworkUsed) || 0;

    if (!productName) return { success: false, error: 'Product name is required.' };
    if (!expectedOutput || expectedOutput <= 0) return { success: false, error: 'Expected output must be greater than 0.' };

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const masterData = getCachedSheetValues(ss, 'Receipes');
    if (!masterData) return { success: false, error: 'Receipes sheet not found.' };

    const scaled = getScaledIngredients(masterData, productName);
    if (!scaled.found) {
      return {
        success: false,
        error: '⚠️ Product "' + productName + '" not found in Receipes. Check that the name is spelled exactly as it appears there.'
      };
    }
    const type = scaled.type;

    if (type === 'FG') {
      // Stock check is against the fresh (non-rework) portion, since
      // rework doesn't need any SFG — this is a planning-stage estimate;
      // the real deduction+check happens again at MAP with real quantities.
      const freshOutputCheck = Math.max(expectedOutput - reworkUsed, 0);
      const stockResult = checkSFGStockResult(ss, productName, freshOutputCheck);
      if (!stockResult.valid) return { success: false, stockError: stockResult };

      // Rework is FG-only, mixed in before processing — check against ledger balance
      if (reworkUsed > 0) {
        const rwSheet = ss.getSheetByName('Rework Ledger');
        const available = rwSheet ? getReworkBalance(rwSheet, productName) : 0;
        if (reworkUsed > available * (1 + 0.05)) { // 5% tolerance, matches SFG stock check
          return {
            success: false,
            error: 'Rework Used (' + reworkUsed.toFixed(2) + ' Kg) exceeds available Rework stock (' +
                   available.toFixed(2) + ' Kg) for ' + productName + '.'
          };
        }
      }
    }

    const date = new Date();
    let row, costPerKg = null, totalProductionCost = null;
    if (type === 'SFG') {
      row = createPendingSFGRow(ss, date, productName, expectedOutput);
    } else {
      const fgResult = createPendingFGRow(ss, date, productName, expectedOutput, reworkUsed);
      row = fgResult.row;
      costPerKg = fgResult.costPerKg;
      totalProductionCost = fgResult.totalProductionCost;
    }

    // Log the RM requirement immediately — this is the record of what's
    // needed for this batch, independent of whether anyone ever emails the
    // store. The email (if sent) references this same request. Only the
    // fresh (non-rework) portion needs RM.
    const rmRequest = logRMRequest_(ss, productName, expectedOutput, reworkUsed);

    return {
      success: true,
      row: row,
      sheetType: type,
      productName: productName,
      expectedOutput: expectedOutput,
      reworkUsed: reworkUsed,
      type: type,
      costPerKg: costPerKg,
      totalProductionCost: totalProductionCost,
      rmRequestId: rmRequest ? rmRequest.requestId : null,
      rmItemCount: rmRequest ? rmRequest.itemCount : 0
    };
  } catch (err) {
    Logger.log('submitProductionEntry error: ' + err.message);
    return { success: false, error: err.message };
  }
}

/**
 * Marks a pending production row as done — for SFG this completes the row
 * with a real Actual Output weight (unchanged flow). For FG this just
 * assigns the batch number and advances Status to Awaiting Cutting; no
 * weight is captured.
 *
 * @param {string} sheetType - 'SFG' or 'FG'
 * @param {number} row - row number, from getAwaitingProductionDone
 * @param {number} [actualOutput] - required for SFG, ignored for FG
 * @param {string} [batchDateStr] - optional 'YYYY-MM-DD' override for the
 *   batch's date, driving the batch number's Julian day.
 * @param {number} [peopleEmployed] - headcount for this activity
 * @returns {{ success: bool, batchNo?, productName?, stockError? }}
 */
function markProductionDone(sheetType, row, actualOutput, batchDateStr, peopleEmployed) {
  try {
    row = parseInt(row);
    if (!batchDateStr) return { success: false, error: 'Batch Date is required.' };
    peopleEmployed = parseInt(peopleEmployed) || 0;
    const ss = SpreadsheetApp.getActiveSpreadsheet();

    if (sheetType === 'SFG') {
      actualOutput = parseFloat(actualOutput);
      if (!actualOutput || actualOutput <= 0) return { success: false, error: 'Actual output must be greater than 0.' };
      return completeSFGRow(ss, row, actualOutput, batchDateStr, peopleEmployed);
    }

    return markFGProductionDone(ss, row, batchDateStr, peopleEmployed);
  } catch (err) {
    Logger.log('markProductionDone error: ' + err.message);
    return { success: false, error: err.message };
  }
}

/**
 * Records Cutting Wastage for an FG batch and sends it to the MAP team.
 * @returns {{ success: bool, batchNo?, productName?, cuttingWastage? }}
 */
function submitCuttingWastage(row, cuttingWastage, peopleEmployed) {
  try {
    row = parseInt(row);
    cuttingWastage = parseFloat(cuttingWastage);
    peopleEmployed = parseInt(peopleEmployed) || 0;
    if (isNaN(cuttingWastage) || cuttingWastage < 0) {
      return { success: false, error: 'Cutting Wastage is required and must be >= 0.' };
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    return recordCuttingWastage(ss, row, cuttingWastage, peopleEmployed);
  } catch (err) {
    Logger.log('submitCuttingWastage error: ' + err.message);
    return { success: false, error: err.message };
  }
}

/**
 * MAP team's single step: records MAP Trays Packed, completing the batch.
 * Final Output and Packed FG Cost are derived server-side, not passed in —
 * see completeFGPackaging in Output.gs.
 * @returns {{ success: bool, batchNo?, productName?, finalOutput?, packedFGCost? }}
 */
function submitCompletePackaging(row, mapTraysPacked, peopleEmployed) {
  try {
    row = parseInt(row);
    mapTraysPacked = parseInt(mapTraysPacked);
    peopleEmployed = parseInt(peopleEmployed) || 0;

    if (isNaN(mapTraysPacked) || mapTraysPacked <= 0) {
      return { success: false, error: 'MAP Trays Packed must be greater than 0.' };
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    return completeFGPackaging(ss, row, mapTraysPacked, peopleEmployed);
  } catch (err) {
    Logger.log('submitCompletePackaging error: ' + err.message);
    return { success: false, error: err.message };
  }
}
