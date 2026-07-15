// ============================================================
// RMIssuance.gs
// RM issue request flow:
//   1. The RM requirement for a batch is logged into "RM Outward and
//      Costing" automatically at production submission time (logRMRequest_,
//      called from submitProductionEntry in WebApp.gs) — Status = Requested
//      for every item, whether or not anyone ever emails the store. Rate
//      and Cost are filled in immediately too, using the rate in effect
//      that day — this is an ESTIMATE (mirrors the Cost/Kg vs Final Cost/Kg
//      pattern used for FG batches).
//   2. From the New Production success screen, the operator can separately
//      trigger an email to the central store (cc finance) referencing that
//      already-logged request (sendRMRequestEmail) — this only sends mail,
//      it never creates or edits rows.
//   3. The store manager opens the "Mark as Issued" link in the email — a
//      confirmation page shows the request; clicking Confirm records the
//      issue (who/when) and RE-prices each RM at the rate in effect on the
//      actual issue date (which may be a different day, and a different
//      rate, than when it was requested) — overwrites Rate/Cost with this
//      final figure and flips Status to Issued. No new rows are created.
//      The two-step confirm protects against email scanners that prefetch
//      links — a bare prefetch only ever reaches the read-only page.
//
// Only RM ingredients are requested — SFG ingredients come from the
// production floor's own stock (SFG Stock Tracker), and water isn't issued
// by the store. Pcs-based items (Silver Varak) are rounded to whole pieces
// since that's what physically gets issued.
//
// RM OUTWARD AND COSTING COLUMNS (1-indexed):
//   A(1): Request ID | B(2): Request Date | C(3): Product | D(4): Expected Output (Kg)
//   E(5): RM Name | F(6): UOM | G(7): Qty Required | H(8): Rate (₹) | I(9): Cost (₹)
//   J(10): Status | K(11): Issued Date | L(12): Issued By | M(13): Requested By
// ============================================================

const RM_SHEET_NAME = 'RM Outward and Costing';
const RM_EMAIL_TO = 'store@yourcompany.com';
const RM_EMAIL_CC = 'finance@yourcompany.com';

/**
 * Builds the RM items list for a product at a given output quantity.
 * Excludes water (not issued) and SFG ingredients (floor stock, not store).
 */
function buildRMItems_(ss, productName, expectedOutput) {
  const masterData = getCachedSheetValues(ss, 'Receipes');
  if (!masterData) return null;

  const scaled = getScaledIngredients(masterData, productName);
  if (!scaled.found) return null;

  const items = [];
  scaled.ingredients.forEach(function(ing) {
    if (ing.name.toLowerCase() === 'water') return;

    const isSFG = masterData.some(function(r) {
      return r[1].toString().trim() === ing.name &&
             r[6].toString().trim() === 'SFG';
    });
    if (isSFG) return;

    const isPcs = ing.uom.toLowerCase() === 'pcs';
    const qty = isPcs ? Math.round(ing.qty * expectedOutput) : ing.qty * expectedOutput;
    if (qty <= 0) return;

    items.push({ name: ing.name, uom: ing.uom || 'Kg', qty: qty });
  });

  return items;
}

/**
 * Logs the RM requirement for a production batch into RM Outward and
 * Costing (Status = Requested) — called from submitProductionEntry at the
 * moment a New Production entry is submitted, so every batch's requirement
 * is on record whether or not anyone ever emails the store about it.
 * Rate and Cost are filled in now too, priced at today's rate — an
 * estimate, since actual issuance may happen days later at a different
 * rate. handleRMIssuedPage overwrites both with the final issuance-day
 * price when the store manager confirms.
 *
 * RM is requested for the fresh portion only (Expected Output - Rework
 * Used) — rework is already-made material being reused, so it needs no
 * fresh RM. E.g. Expected Output 100 Kg with 5 Kg rework available/used
 * only requests RM for 95 Kg, matching the same "rework is free" rule
 * costing already follows (see FG_Cost_Calculation_Guide.md).
 * @returns {{ requestId: string, itemCount: number } | null} null if there
 * are no RM items to request (e.g. a purely SFG/water recipe, or fresh
 * output is 0) or the sheet is missing.
 */
function logRMRequest_(ss, productName, expectedOutput, reworkUsed) {
  const freshOutput = Math.max(expectedOutput - (reworkUsed || 0), 0);
  if (freshOutput <= 0) return null;

  const items = buildRMItems_(ss, productName, freshOutput);
  if (!items || items.length === 0) return null;

  const rmSheet = ss.getSheetByName(RM_SHEET_NAME);
  if (!rmSheet) {
    Logger.log('ERROR: ' + RM_SHEET_NAME + ' sheet not found — RM request not logged for ' + productName + '.');
    return null;
  }

  let lastRow = getLastDataRow_(rmSheet);
  if (lastRow === 0) {
    rmSheet.getRange(1, 1, 1, 13).setValues([[
      'Request ID', 'Request Date', 'Product', 'Expected Output (Kg)',
      'RM Name', 'UOM', 'Qty Required', 'Rate (₹)', 'Cost (₹)',
      'Status', 'Issued Date', 'Issued By', 'Requested By'
    ]]);
    lastRow = 1;
  }

  const requestId = 'RMR-' + Utilities.getUuid().split('-')[0].toUpperCase();
  const now = new Date();
  const requestedBy = Session.getActiveUser().getEmail();

  const rateData = getCachedSheetValues(ss, 'Rate Master');
  const rateMap = rateData ? getCurrentRateMap(rateData, now) : {};

  const rows = items.map(function(item) {
    const rate = rateMap[item.name.toString().trim().toLowerCase()] || 0;
    const cost = rate * item.qty;
    return [requestId, now, productName, expectedOutput, item.name, item.uom, item.qty, rate, cost, 'Requested', '', '', requestedBy];
  });
  rmSheet.getRange(lastRow + 1, 1, rows.length, 13).setValues(rows);

  // Force a consistent date+time format on every row of this batch —
  // setValues() doesn't reset a cell's pre-existing number format, so
  // without this, a cell with old/stray formatting can display the same
  // Request Date differently than its sibling rows from the same request.
  rmSheet.getRange(lastRow + 1, 2, rows.length, 1).setNumberFormat('M/d/yyyy HH:mm:ss');

  return { requestId: requestId, itemCount: items.length };
}

/**
 * Emails the central store (cc finance) about an RM request that was
 * already logged at production submission time — this only sends mail, it
 * never creates or edits RM Outward and Costing rows.
 * Called from the New Production success screen.
 */
function sendRMRequestEmail(requestId) {
  try {
    requestId = (requestId || '').toString().trim();
    if (!requestId) return { success: false, error: 'No RM request found for this batch.' };

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const rmSheet = ss.getSheetByName(RM_SHEET_NAME);
    if (!rmSheet) return { success: false, error: RM_SHEET_NAME + ' sheet not found.' };

    const data = rmSheet.getDataRange().getValues();
    const items = [];
    let productName = '', expectedOutput = 0, requestedBy = '';

    for (let i = 1; i < data.length; i++) {
      if ((data[i][0] || '').toString().trim() !== requestId) continue;
      productName = data[i][2];
      expectedOutput = data[i][3];
      requestedBy = data[i][12];
      items.push({ name: data[i][4], uom: data[i][5], qty: parseFloat(data[i][6]) || 0 });
    }

    if (items.length === 0) return { success: false, error: 'Request ID not found: ' + requestId };

    const url = ScriptApp.getService().getUrl();
    const issueLink = url + '?action=rmIssued&id=' + encodeURIComponent(requestId);

    let itemRows = '';
    items.forEach(function(item) {
      const qtyStr = item.uom.toString().toLowerCase() === 'pcs' ? String(item.qty) : item.qty.toFixed(3);
      itemRows +=
        '<tr>' +
        '<td style="padding:6px 12px;border:1px solid #ddd">' + item.name + '</td>' +
        '<td style="padding:6px 12px;border:1px solid #ddd;text-align:right">' + qtyStr + '</td>' +
        '<td style="padding:6px 12px;border:1px solid #ddd">' + item.uom + '</td>' +
        '</tr>';
    });

    const htmlBody =
      '<div style="font-family:sans-serif;max-width:560px">' +
      '<h2 style="margin-bottom:4px">RM Issue Request</h2>' +
      '<p style="color:#666;margin-top:0">Request ID: <strong>' + requestId + '</strong></p>' +
      '<p><strong>Product:</strong> ' + productName + '<br>' +
      '<strong>Expected Output:</strong> ' + expectedOutput + ' Kg<br>' +
      '<strong>Requested by:</strong> ' + requestedBy + '</p>' +
      '<table style="border-collapse:collapse;margin:12px 0">' +
      '<tr style="background:#f0f0f0">' +
      '<th style="padding:6px 12px;border:1px solid #ddd;text-align:left">RM</th>' +
      '<th style="padding:6px 12px;border:1px solid #ddd;text-align:right">Qty</th>' +
      '<th style="padding:6px 12px;border:1px solid #ddd;text-align:left">UOM</th>' +
      '</tr>' + itemRows + '</table>' +
      '<p>Once the complete RM has been issued to the production floor, click below:</p>' +
      '<p><a href="' + issueLink + '" ' +
      'style="display:inline-block;background:#198754;color:#fff;padding:12px 28px;' +
      'border-radius:8px;text-decoration:none;font-weight:bold">✓ Mark as Issued</a></p>' +
      '<p style="color:#999;font-size:12px">You\'ll see a confirmation page before anything is recorded. ' +
      'Sign in with your @yourcompany.com account if asked.</p>' +
      '</div>';

    MailApp.sendEmail({
      to: RM_EMAIL_TO,
      cc: RM_EMAIL_CC,
      subject: 'RM Issue Request ' + requestId + ' — ' + productName + ' (' + expectedOutput + ' Kg)',
      htmlBody: htmlBody
    });

    return { success: true, requestId: requestId, itemCount: items.length, to: RM_EMAIL_TO };
  } catch (err) {
    Logger.log('sendRMRequestEmail error: ' + err.message);
    return { success: false, error: err.message };
  }
}

/**
 * Serves the store manager's pages for an RM request: a read-only
 * confirmation page first, then (on Confirm) records the issue and prices
 * each RM at the rate in effect on the issue date.
 * Routed from doGet when ?action=rmIssued.
 */
function handleRMIssuedPage(e, user) {
  const id = (e.parameter.id || '').toString().trim();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const rmSheet = ss.getSheetByName(RM_SHEET_NAME);

  if (!id || !rmSheet) return rmHtmlPage_('Request Not Found', '<p>This RM request link is invalid.</p>');

  // Collect all item rows belonging to this request
  const data = rmSheet.getDataRange().getValues();
  const rows = [];
  for (let i = 1; i < data.length; i++) {
    if ((data[i][0] || '').toString().trim() === id) {
      rows.push({ rowNum: i + 1, name: data[i][4], uom: data[i][5], qty: parseFloat(data[i][6]) || 0, status: (data[i][9] || '').toString() });
    }
  }

  if (rows.length === 0) {
    return rmHtmlPage_('Request Not Found', '<p>No RM request found with ID <strong>' + id + '</strong>.</p>');
  }

  const product = data[rows[0].rowNum - 1][2];
  const expectedOutput = data[rows[0].rowNum - 1][3];

  if (rows[0].status === 'Issued') {
    const issuedDate = data[rows[0].rowNum - 1][10];
    const issuedBy = data[rows[0].rowNum - 1][11];
    return rmHtmlPage_('Already Issued',
      '<p>Request <strong>' + id + '</strong> (' + product + ') was already marked as issued' +
      (issuedBy ? ' by <strong>' + issuedBy + '</strong>' : '') +
      (issuedDate ? ' on ' + new Date(issuedDate).toLocaleString() : '') + '.</p>');
  }

  let itemRows = '';
  rows.forEach(function(r) {
    const qtyStr = r.uom.toString().toLowerCase() === 'pcs' ? String(r.qty) : r.qty.toFixed(3);
    itemRows += '<tr><td>' + r.name + '</td><td style="text-align:right">' + qtyStr + '</td><td>' + r.uom + '</td></tr>';
  });

  // Step 1: read-only confirmation page (safe against link prefetching)
  if (e.parameter.confirm !== '1') {
    const confirmLink = ScriptApp.getService().getUrl() +
      '?action=rmIssued&id=' + encodeURIComponent(id) + '&confirm=1';
    return rmHtmlPage_('Confirm RM Issued',
      '<p>Request <strong>' + id + '</strong> — ' + product + ' (' + expectedOutput + ' Kg expected output)</p>' +
      '<table><tr style="background:#f0f0f0"><th style="text-align:left">RM</th><th style="text-align:right">Qty</th><th style="text-align:left">UOM</th></tr>' +
      itemRows + '</table>' +
      '<p>Confirm that the <strong>complete</strong> RM above has been issued to the production floor:</p>' +
      '<p><a class="btn" href="' + confirmLink + '">✓ Confirm Issued</a></p>');
  }

  // Step 2: record the issue — price each RM at the rate in effect today
  const issueDate = new Date();
  const rateMap = getCurrentRateMap(getCachedSheetValues(ss, 'Rate Master'), issueDate);
  let totalCost = 0;

  rows.forEach(function(r) {
    const rate = rateMap[r.name.toString().trim().toLowerCase()] || 0;
    const cost = rate * r.qty;
    totalCost += cost;
    // Cols H..L: Rate, Cost, Status, Issued Date, Issued By
    rmSheet.getRange(r.rowNum, 8, 1, 5).setValues([[rate, cost, 'Issued', issueDate, user]]);
    // Same forced format as Request Date — keeps every row of this batch
    // displaying identically regardless of any pre-existing cell format.
    rmSheet.getRange(r.rowNum, 11).setNumberFormat('M/d/yyyy HH:mm:ss');
  });

  return rmHtmlPage_('✅ RM Issue Recorded',
    '<p>Request <strong>' + id + '</strong> (' + product + ') marked as issued by <strong>' + user + '</strong>.</p>' +
    '<p>Total RM cost recorded: <strong>₹' + totalCost.toFixed(2) + '</strong> (' + rows.length + ' items, at today\'s rates).</p>');
}

/** Minimal HTML page wrapper for the RM issue confirmation flow. */
function rmHtmlPage_(title, bodyHtml) {
  return HtmlService.createHtmlOutput(
    '<div style="font-family:sans-serif;padding:40px;max-width:560px;margin:auto">' +
    '<style>table{border-collapse:collapse;margin:16px 0}td,th{padding:6px 14px;border:1px solid #ddd}' +
    '.btn{display:inline-block;background:#198754;color:#fff;padding:12px 28px;border-radius:8px;text-decoration:none;font-weight:bold}</style>' +
    '<h2>' + title + '</h2>' + bodyHtml +
    '</div>'
  ).setTitle('Production Tracker — RM Issue');
}
