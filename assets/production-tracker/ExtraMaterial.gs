// ============================================================
// ExtraMaterial.gs
// Extra Material Request flow — lets a production head ask for material
// beyond what the recipe/RM issuance calculated for an open FG batch, with
// a required reason, so deviations from the planned recipe are visible and
// traceable instead of silently absorbed or worked around off-system.
//
//   1. Production head submits a request against an open FG batch (Status
//      != Completed): one or more material lines, each with RM name, Qty,
//      and its own Reason. All lines share a single Request ID and are
//      logged into "Extra Material Requests" (one row per line) at Status =
//      Requested, priced at today's rate (an estimate) — mirrors the RM
//      Outward multi-item request pattern in RMIssuance.gs.
//   2. From the success screen, the production head can send an email to
//      the central store (cc finance) — same two-step "Mark as Issued"
//      confirm-page pattern as RM issuance, to protect against email
//      scanners prefetching the link.
//   3. When the store manager confirms, the item is re-priced at the rate
//      in effect on the issue date, and — unlike the main RM Outward flow,
//      which is a parallel record never read by costing — this DOES feed
//      into the batch's cost: applyExtraMaterialCostToBatch_ (Output.gs)
//      adds it to Extra Material Cost (col 21 of FG Yield & Cost Tracker)
//      and recomputes Total Production Cost / Cost per Kg. Blocked if the
//      batch has already reached Completed, since Packed FG Cost/Yield% are
//      final by then.
//
// EXTRA MATERIAL REQUESTS COLUMNS (1-indexed):
//   A(1): Request ID | B(2): Request Date | C(3): FG Row (ref into FG Yield
//   & Cost Tracker) | D(4): Product Name | E(5): Batch No (blank if not yet
//   assigned) | F(6): RM Name | G(7): UOM | H(8): Qty | I(9): Reason
//   J(10): Rate (₹) | K(11): Cost (₹) | L(12): Status | M(13): Issued Date
//   N(14): Issued By | O(15): Requested By
// ============================================================

const EXTRA_MATERIAL_SHEET_NAME = 'Extra Material Requests';

/**
 * Returns every FG batch not yet Completed, for the Extra Material tab's
 * batch picker — a request can be raised at any open stage of the pipeline.
 * @returns {Array<{ row, batchNo, productName, expectedOutput, status, date }>}
 */
function getOpenFGBatches() {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const fgSheet = ss.getSheetByName('FG Yield & Cost Tracker');
    if (!fgSheet) return [];

    const data = fgSheet.getDataRange().getValues();
    const tz = Session.getScriptTimeZone();
    const results = [];

    for (let i = 1; i < data.length; i++) {
      const status = data[i][10] ? data[i][10].toString().trim() : '';
      if (!status || status === FG_STATUS.COMPLETED) continue;

      const productName = data[i][2] ? data[i][2].toString().trim() : '';
      if (!productName) continue;

      const date = data[i][0];
      results.push({
        row: i + 1,
        batchNo: data[i][1] ? data[i][1].toString().trim() : '',
        productName: productName,
        expectedOutput: parseFloat(data[i][3]) || 0,
        status: status,
        date: date ? Utilities.formatDate(new Date(date), tz, 'dd/MM/yyyy') : ''
      });
    }

    return results;
  } catch (err) {
    Logger.log('getOpenFGBatches error: ' + err.message);
    return [];
  }
}

/**
 * Returns every RM name in Rate Master, for the Extra Material tab's
 * ingredient picker — a dropdown (not free text) so the request always
 * matches a real cost source, same reasoning as the missing-rate warning
 * on the New Production recipe screen.
 * @returns {string[]}
 */
function getRMNames() {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const rateData = getCachedSheetValues(ss, 'Rate Master');
    if (!rateData) return [];

    const names = [];
    for (let i = 1; i < rateData.length; i++) {
      const name = (rateData[i][0] || '').toString().trim();
      if (name) names.push(name);
    }
    return names.sort();
  } catch (err) {
    Logger.log('getRMNames error: ' + err.message);
    return [];
  }
}

/** Looks up an RM's UOM from Rate Master's Col B, for display purposes. */
function getRMUom_(rateData, rmName) {
  if (!rateData) return '';
  const lower = rmName.toString().trim().toLowerCase();
  for (let i = 1; i < rateData.length; i++) {
    if ((rateData[i][0] || '').toString().trim().toLowerCase() === lower) {
      return (rateData[i][1] || '').toString().trim();
    }
  }
  return '';
}

/**
 * Logs an Extra Material Request (one or more material lines) for an open
 * FG batch — all lines share a single Request ID, each written as its own
 * row at Status = Requested, priced at today's rate (an estimate; re-priced
 * when the store confirms issued). Every line carries its own reason, so a
 * single request can capture several distinct deviations on one batch.
 * Doesn't touch the batch's cost yet — that only happens once the store
 * confirms (handleExtraMaterialIssuedPage), same "request now, real cost
 * later" pattern as RM Outward issuance.
 * @param {number} row - FG Yield & Cost Tracker row of the batch
 * @param {Array<{rmName, qty, reason}>} lines - one or more material lines
 * @returns {{ success: boolean, error?: string, requestId?, productName?, lineCount?, totalCost?, lines? }}
 */
function submitExtraMaterialRequests(row, lines) {
  try {
    row = parseInt(row, 10);
    if (!row) return { success: false, error: 'Batch is required.' };
    if (!lines || !lines.length) return { success: false, error: 'Add at least one material line.' };

    // Validate + normalize every line up front, so nothing is written to the
    // sheet unless the whole request is valid (no half-logged requests).
    const clean = [];
    for (let i = 0; i < lines.length; i++) {
      const rmName = (lines[i].rmName || '').toString().trim();
      const qty = parseFloat(lines[i].qty);
      const reason = (lines[i].reason || '').toString().trim();
      if (!rmName) return { success: false, error: 'Line ' + (i + 1) + ': RM ingredient is required.' };
      if (!qty || qty <= 0) return { success: false, error: 'Line ' + (i + 1) + ' (' + rmName + '): Qty must be greater than 0.' };
      if (!reason) return { success: false, error: 'Line ' + (i + 1) + ' (' + rmName + '): a reason is required.' };
      clean.push({ rmName: rmName, qty: qty, reason: reason });
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const fgSheet = ss.getSheetByName('FG Yield & Cost Tracker');
    if (!fgSheet) return { success: false, error: 'FG Yield & Cost Tracker sheet not found.' };

    const productName = fgSheet.getRange(row, 3).getValue().toString().trim();
    const batchNo = fgSheet.getRange(row, 2).getValue().toString().trim();
    const status = fgSheet.getRange(row, 11).getValue().toString().trim();
    if (!productName) return { success: false, error: 'Batch not found.' };
    if (status === FG_STATUS.COMPLETED) {
      return { success: false, error: 'This batch is already Completed — Packed FG Cost and Yield% are final and can no longer take an extra material request.' };
    }

    const rateData = getCachedSheetValues(ss, 'Rate Master');
    const rateMap = rateData ? getCurrentRateMap(rateData, new Date()) : {};

    const emSheet = ss.getSheetByName(EXTRA_MATERIAL_SHEET_NAME);
    if (!emSheet) return { success: false, error: EXTRA_MATERIAL_SHEET_NAME + ' sheet not found.' };

    let lastRow = getLastDataRow_(emSheet);
    if (lastRow === 0) {
      emSheet.getRange(1, 1, 1, 15).setValues([[
        'Request ID', 'Request Date', 'FG Row', 'Product Name', 'Batch No',
        'RM Name', 'UOM', 'Qty', 'Reason', 'Rate (₹)', 'Cost (₹)',
        'Status', 'Issued Date', 'Issued By', 'Requested By'
      ]]);
      lastRow = 1;
    }

    const requestId = 'EMR-' + Utilities.getUuid().split('-')[0].toUpperCase();
    const now = new Date();
    const requestedBy = Session.getActiveUser().getEmail();

    const outLines = [];
    let totalCost = 0;
    const rows = clean.map(function(l) {
      const rate = rateMap[l.rmName.toLowerCase()] || 0;
      const cost = rate * l.qty;
      const uom = getRMUom_(rateData, l.rmName) || 'Kg';
      totalCost += cost;
      outLines.push({ rmName: l.rmName, qty: l.qty, uom: uom, rate: rate, cost: cost, reason: l.reason });
      return [requestId, now, row, productName, batchNo, l.rmName, uom, l.qty, l.reason, rate, cost, 'Requested', '', '', requestedBy];
    });

    emSheet.getRange(lastRow + 1, 1, rows.length, 15).setValues(rows);
    emSheet.getRange(lastRow + 1, 2, rows.length, 1).setNumberFormat('M/d/yyyy HH:mm:ss');

    return { success: true, requestId: requestId, productName: productName, lineCount: outLines.length, totalCost: totalCost, lines: outLines };
  } catch (err) {
    Logger.log('submitExtraMaterialRequests error: ' + err.message);
    return { success: false, error: err.message };
  }
}

/**
 * Emails the central store (cc finance) about an Extra Material request
 * already logged — this only sends mail, it never creates or edits rows.
 * Called from the Extra Material tab's success screen.
 */
function sendExtraMaterialRequestEmail(requestId) {
  try {
    requestId = (requestId || '').toString().trim();
    if (!requestId) return { success: false, error: 'No extra material request found.' };

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const emSheet = ss.getSheetByName(EXTRA_MATERIAL_SHEET_NAME);
    if (!emSheet) return { success: false, error: EXTRA_MATERIAL_SHEET_NAME + ' sheet not found.' };

    const data = emSheet.getDataRange().getValues();
    const lines = [];
    let productName = '', batchNo = '', requestedBy = '';
    for (let i = 1; i < data.length; i++) {
      if ((data[i][0] || '').toString().trim() !== requestId) continue;
      productName = data[i][3];
      batchNo = data[i][4];
      requestedBy = data[i][14];
      lines.push({
        rmName: data[i][5], uom: (data[i][6] || 'Kg').toString(),
        qty: parseFloat(data[i][7]) || 0, reason: data[i][8]
      });
    }
    if (!lines.length) return { success: false, error: 'Request ID not found: ' + requestId };

    const url = ScriptApp.getService().getUrl();
    const issueLink = url + '?action=extraMaterialIssued&id=' + encodeURIComponent(requestId);

    let itemRows = '';
    lines.forEach(function(l) {
      const qtyStr = l.uom.toLowerCase() === 'pcs' ? String(l.qty) : l.qty.toFixed(3);
      itemRows +=
        '<tr>' +
        '<td style="padding:6px 12px;border:1px solid #ddd">' + l.rmName + '</td>' +
        '<td style="padding:6px 12px;border:1px solid #ddd;text-align:right">' + qtyStr + '</td>' +
        '<td style="padding:6px 12px;border:1px solid #ddd">' + l.uom + '</td>' +
        '<td style="padding:6px 12px;border:1px solid #ddd">' + l.reason + '</td>' +
        '</tr>';
    });

    const htmlBody =
      '<div style="font-family:sans-serif;max-width:640px">' +
      '<h2 style="margin-bottom:4px">Extra Material Request</h2>' +
      '<p style="color:#666;margin-top:0">Request ID: <strong>' + requestId + '</strong></p>' +
      '<p><strong>Product:</strong> ' + productName + (batchNo ? ' (Batch ' + batchNo + ')' : '') + '<br>' +
      '<strong>Requested by:</strong> ' + requestedBy + '</p>' +
      '<table style="border-collapse:collapse;margin:12px 0">' +
      '<tr style="background:#f0f0f0">' +
      '<th style="padding:6px 12px;border:1px solid #ddd;text-align:left">RM</th>' +
      '<th style="padding:6px 12px;border:1px solid #ddd;text-align:right">Qty</th>' +
      '<th style="padding:6px 12px;border:1px solid #ddd;text-align:left">UOM</th>' +
      '<th style="padding:6px 12px;border:1px solid #ddd;text-align:left">Reason</th>' +
      '</tr>' + itemRows + '</table>' +
      '<p>Once this material has been issued to the production floor, click below:</p>' +
      '<p><a href="' + issueLink + '" ' +
      'style="display:inline-block;background:#198754;color:#fff;padding:12px 28px;' +
      'border-radius:8px;text-decoration:none;font-weight:bold">✓ Mark as Issued</a></p>' +
      '<p style="color:#999;font-size:12px">You\'ll see a confirmation page before anything is recorded. ' +
      'Sign in with your @yourcompany.com account if asked.</p>' +
      '</div>';

    MailApp.sendEmail({
      to: RM_EMAIL_TO,
      cc: RM_EMAIL_CC,
      subject: 'Extra Material Request ' + requestId + ' — ' + productName,
      htmlBody: htmlBody
    });

    return { success: true, requestId: requestId, lineCount: lines.length };
  } catch (err) {
    Logger.log('sendExtraMaterialRequestEmail error: ' + err.message);
    return { success: false, error: err.message };
  }
}

/**
 * Serves the store manager's pages for an Extra Material request: a
 * read-only confirmation page first, then (on Confirm) records the issue,
 * re-prices at the rate in effect on the issue date, and folds that cost
 * into the batch's Total Production Cost / Cost per Kg via
 * applyExtraMaterialCostToBatch_ (Output.gs) — unlike the main RM Outward
 * flow, which never feeds back into a batch's cost. Routed from doGet when
 * ?action=extraMaterialIssued.
 */
function handleExtraMaterialIssuedPage(e, user) {
  const id = (e.parameter.id || '').toString().trim();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const emSheet = ss.getSheetByName(EXTRA_MATERIAL_SHEET_NAME);

  if (!id || !emSheet) return rmHtmlPage_('Request Not Found', '<p>This extra material request link is invalid.</p>');

  const data = emSheet.getDataRange().getValues();
  const rows = [];
  let fgRow = 0, productName = '', batchNo = '';
  for (let i = 1; i < data.length; i++) {
    if ((data[i][0] || '').toString().trim() !== id) continue;
    fgRow = parseInt(data[i][2], 10);
    productName = data[i][3];
    batchNo = data[i][4];
    rows.push({
      rowNum: i + 1,
      rmName: data[i][5],
      uom: (data[i][6] || 'Kg').toString(),
      qty: parseFloat(data[i][7]) || 0,
      reason: data[i][8],
      status: (data[i][11] || '').toString()
    });
  }

  if (!rows.length) return rmHtmlPage_('Request Not Found', '<p>No extra material request found with ID <strong>' + id + '</strong>.</p>');

  if (rows[0].status === 'Issued') {
    const issuedDate = data[rows[0].rowNum - 1][12];
    const issuedBy = data[rows[0].rowNum - 1][13];
    return rmHtmlPage_('Already Issued',
      '<p>Request <strong>' + id + '</strong> (' + productName + ') was already marked as issued' +
      (issuedBy ? ' by <strong>' + issuedBy + '</strong>' : '') +
      (issuedDate ? ' on ' + new Date(issuedDate).toLocaleString() : '') + '.</p>');
  }

  let itemRows = '';
  rows.forEach(function(r) {
    const qtyStr = r.uom.toLowerCase() === 'pcs' ? String(r.qty) : r.qty.toFixed(3);
    itemRows += '<tr><td>' + r.rmName + '</td><td style="text-align:right">' + qtyStr + '</td><td>' + r.uom + '</td><td>' + r.reason + '</td></tr>';
  });

  // Step 1: read-only confirmation page (safe against link prefetching)
  if (e.parameter.confirm !== '1') {
    const confirmLink = ScriptApp.getService().getUrl() +
      '?action=extraMaterialIssued&id=' + encodeURIComponent(id) + '&confirm=1';
    return rmHtmlPage_('Confirm Extra Material Issued',
      '<p>Request <strong>' + id + '</strong> — ' + productName + (batchNo ? ' (Batch ' + batchNo + ')' : '') + '</p>' +
      '<table><tr style="background:#f0f0f0"><th style="text-align:left">RM</th><th style="text-align:right">Qty</th><th style="text-align:left">UOM</th><th style="text-align:left">Reason</th></tr>' +
      itemRows + '</table>' +
      '<p>Confirm that the <strong>complete</strong> material above has been issued to the production floor:</p>' +
      '<p><a class="btn" href="' + confirmLink + '">✓ Confirm Issued</a></p>');
  }

  // Step 2: record the issue — re-price every line at today's rate, sum, and
  // fold the total into the batch's cost in one shot.
  const issueDate = new Date();
  const rateMap = getCurrentRateMap(getCachedSheetValues(ss, 'Rate Master'), issueDate);
  let totalCost = 0;
  rows.forEach(function(r) {
    const rate = rateMap[r.rmName.toString().trim().toLowerCase()] || 0;
    const cost = rate * r.qty;
    totalCost += cost;
    emSheet.getRange(r.rowNum, 10, 1, 5).setValues([[rate, cost, 'Issued', issueDate, user]]);
    emSheet.getRange(r.rowNum, 13).setNumberFormat('M/d/yyyy HH:mm:ss');
  });

  const fgSheet = ss.getSheetByName('FG Yield & Cost Tracker');
  const applyResult = (fgSheet && fgRow)
    ? applyExtraMaterialCostToBatch_(fgSheet, fgRow, totalCost)
    : { success: false, error: 'Batch reference missing.' };

  if (!applyResult.success) {
    return rmHtmlPage_('⚠️ Issued, But Batch Cost Not Updated',
      '<p>Request <strong>' + id + '</strong> (' + productName + ', ' + rows.length + ' item' + (rows.length === 1 ? '' : 's') + ') marked as issued by <strong>' + user + '</strong>, cost recorded: <strong>₹' + totalCost.toFixed(2) + '</strong>.</p>' +
      '<p style="color:#b45309">However, the batch\'s cost could not be updated: ' + applyResult.error + ' Flag this to finance for a manual adjustment.</p>');
  }

  return rmHtmlPage_('✅ Extra Material Issue Recorded',
    '<p>Request <strong>' + id + '</strong> (' + productName + ', ' + rows.length + ' item' + (rows.length === 1 ? '' : 's') + ') marked as issued by <strong>' + user + '</strong>.</p>' +
    '<p>Cost recorded: <strong>₹' + totalCost.toFixed(2) + '</strong> (at today\'s rates).</p>' +
    '<p>Batch\'s Total Production Cost is now <strong>₹' + applyResult.newTotalCost.toFixed(2) + '</strong>, Cost per Kg <strong>₹' + applyResult.newCostPerKg.toFixed(2) + '</strong>.</p>');
}
