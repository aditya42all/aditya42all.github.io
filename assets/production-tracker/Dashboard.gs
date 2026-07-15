// ============================================================
// Dashboard.gs
// Read-only aggregation for the Dashboard tab in the web app.
//
// SFG/FG Production tables (completed batches only) are filtered to the
// selected date range. Rework Left on Floor and the pipeline/WIP sections
// show current state regardless of the date filter, since they answer
// "what needs attention right now" rather than "what happened in this period".
// ============================================================

/**
 * Aggregates all data needed to render the Dashboard tab.
 * @param {string} fromDateStr - 'YYYY-MM-DD' from the From date input.
 * @param {string} toDateStr - 'YYYY-MM-DD' from the To date input.
 */
function getDashboardData(fromDateStr, toDateStr) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const fromDate = fromDateStr ? new Date(fromDateStr + 'T00:00:00') : null;
    const toDate = toDateStr ? new Date(toDateStr + 'T23:59:59') : null;

    return {
      sfg: getDashboardSFGRows(ss, fromDate, toDate),
      fg: getDashboardFGRows(ss, fromDate, toDate),
      rework: getDashboardReworkRows(ss),
      wipProduction: getDashboardWipProduction(),
      wipCutting: getDashboardWipCutting(),
      wipMap: getDashboardWipMap()
    };
  } catch (err) {
    Logger.log('getDashboardData error: ' + err.message);
    return { sfg: [], fg: [], rework: [], wipProduction: [], wipCutting: [], wipMap: [] };
  }
}

function dashDateInRange_(date, fromDate, toDate) {
  if (!date) return false;
  const d = new Date(date);
  if (fromDate && d < fromDate) return false;
  if (toDate && d > toDate) return false;
  return true;
}

/**
 * SFG Production: completed IN rows only from SFG Stock Tracker & Cost.
 * OUT rows are consumption events, not production, so they're excluded.
 */
function getDashboardSFGRows(ss, fromDate, toDate) {
  const sheet = ss.getSheetByName('SFG Stock Tracker & Cost');
  if (!sheet) return [];

  const data = sheet.getDataRange().getValues();
  const tz = Session.getScriptTimeZone();
  const rows = [];

  for (let i = 1; i < data.length; i++) {
    const type = (data[i][3] || '').toString().trim();
    const batchNo = data[i][1] ? data[i][1].toString().trim() : '';
    if (type !== 'IN' || !batchNo) continue; // skip OUT rows and still-pending IN rows

    const date = data[i][0];
    if (!dashDateInRange_(date, fromDate, toDate)) continue;

    const productName = data[i][2].toString();

    rows.push({
      sortDate: new Date(date),
      date: Utilities.formatDate(new Date(date), tz, 'dd/MM/yyyy'),
      batchNo: batchNo,
      productName: productName,
      expectedOutput: parseFloat(data[i][4]) || 0,
      actualOutput: parseFloat(data[i][5]) || 0, // Col F: Qty
      yieldPct: parseFloat(data[i][7]) || 0,
      costPerKg: parseFloat(data[i][8]) || 0,
      totalCost: parseFloat(data[i][9]) || 0,
      peopleEmployed: parseFloat(data[i][10]) || 0,
      balance: getSFGBalance(sheet, productName) // current live balance, not the frozen value in this row
    });
  }

  rows.sort(function(a, b) { return b.sortDate - a.sortDate; });
  rows.forEach(function(r) { delete r.sortDate; });
  return rows;
}

/** FG Production: completed batches (Status = Completed) from FG Yield & Cost Tracker within range. */
function getDashboardFGRows(ss, fromDate, toDate) {
  const sheet = ss.getSheetByName('FG Yield & Cost Tracker');
  if (!sheet) return [];

  const data = sheet.getDataRange().getValues();
  const tz = Session.getScriptTimeZone();
  const rows = [];

  for (let i = 1; i < data.length; i++) {
    const status = data[i][10] ? data[i][10].toString().trim() : ''; // Col K: Status
    if (status !== FG_STATUS.COMPLETED) continue;

    const date = data[i][0];
    if (!dashDateInRange_(date, fromDate, toDate)) continue;

    rows.push({
      sortDate: new Date(date),
      date: Utilities.formatDate(new Date(date), tz, 'dd/MM/yyyy'),
      batchNo: data[i][1].toString(),
      productName: data[i][2].toString(),
      expectedOutput: parseFloat(data[i][3]) || 0,
      reworkUsed: parseFloat(data[i][4]) || 0,
      rmCost: parseFloat(data[i][5]) || 0,
      sfgCost: parseFloat(data[i][6]) || 0,
      reworkCost: parseFloat(data[i][7]) || 0,
      totalCost: parseFloat(data[i][8]) || 0,
      costPerKg: parseFloat(data[i][9]) || 0,
      peopleEmployedProduction: parseFloat(data[i][12]) || 0,
      cuttingWastage: parseFloat(data[i][13]) || 0,
      peopleEmployedCutting: parseFloat(data[i][14]) || 0,
      mapTraysPacked: parseFloat(data[i][15]) || 0,
      finalOutput: parseFloat(data[i][16]) || 0,
      peopleEmployedMap: parseFloat(data[i][17]) || 0,
      packedFGCost: parseFloat(data[i][18]) || 0,
      yieldPct: parseFloat(data[i][19]) || 0,
      extraMaterialCost: parseFloat(data[i][20]) || 0
    });
  }

  rows.sort(function(a, b) { return b.sortDate - a.sortDate; });
  rows.forEach(function(r) { delete r.sortDate; });
  return rows;
}

/**
 * Rework Left on Floor: current balance per product from Rework Ledger
 * (cutting + packaging wastage generated, minus rework already reused in a
 * later batch). Not date-filtered — always reflects what's on the floor now.
 */
function getDashboardReworkRows(ss) {
  const sheet = ss.getSheetByName('Rework Ledger');
  if (!sheet) return [];

  const data = sheet.getDataRange().getValues();
  const tz = Session.getScriptTimeZone();
  const balances = {};
  const lastMoves = {};

  for (let i = 1; i < data.length; i++) {
    const productName = data[i][2] ? data[i][2].toString().trim() : '';
    if (!productName) continue;

    const type = (data[i][3] || '').toString().trim();
    const qty = parseFloat(data[i][4]) || 0;
    balances[productName] = (balances[productName] || 0) + (type === 'IN' ? qty : -qty);

    const date = data[i][0];
    if (date && (!lastMoves[productName] || new Date(date) > lastMoves[productName])) {
      lastMoves[productName] = new Date(date);
    }
  }

  const today = new Date();
  const rows = [];

  Object.keys(balances).forEach(function(productName) {
    const balance = balances[productName];
    if (balance <= 0.001) return; // nothing left on floor for this product

    const lastDate = lastMoves[productName];
    rows.push({
      productName: productName,
      balance: balance,
      lastMovement: lastDate ? Utilities.formatDate(lastDate, tz, 'dd/MM/yyyy') : '',
      daysSince: lastDate ? Math.floor((today - lastDate) / 86400000) : null
    });
  });

  rows.sort(function(a, b) { return b.balance - a.balance; });
  return rows;
}

/** Pipeline: productions awaiting Production Done (SFG + FG combined), oldest first. */
function getDashboardWipProduction() {
  const today = new Date();
  return getAwaitingProductionDone()
    .map(function(p) {
      return {
        type: p.type,
        date: p.date,
        productName: p.productName,
        expectedOutput: p.expectedOutput,
        daysOpen: p.rawDate ? Math.floor((today - new Date(p.rawDate)) / 86400000) : null
      };
    })
    .sort(function(a, b) { return (b.daysOpen || 0) - (a.daysOpen || 0); });
}

/** Pipeline: FG batches awaiting Cutting/Ladoo Making, oldest first. */
function getDashboardWipCutting() {
  const today = new Date();
  return getAwaitingCutting()
    .map(function(p) {
      return {
        batchNo: p.batchNo,
        productName: p.productName,
        daysOpen: p.rawDate ? Math.floor((today - new Date(p.rawDate)) / 86400000) : null
      };
    })
    .sort(function(a, b) { return (b.daysOpen || 0) - (a.daysOpen || 0); });
}

/** Pipeline: FG batches waiting at MAP (single step), oldest first. */
function getDashboardWipMap() {
  const today = new Date();
  return getMapQueue()
    .map(function(p) {
      return {
        batchNo: p.batchNo,
        productName: p.productName,
        cuttingWastage: p.cuttingWastage,
        daysOpen: p.rawDate ? Math.floor((today - new Date(p.rawDate)) / 86400000) : null
      };
    })
    .sort(function(a, b) { return (b.daysOpen || 0) - (a.daysOpen || 0); });
}
