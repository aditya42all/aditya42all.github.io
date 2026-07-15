// ============================================================
// Output.gs
// Writes to SFG Stock Tracker & Cost and FG Yield & Cost Tracker.
//
// SFG batches are unchanged: weighed directly at Production Done (SFG
// doesn't go through cutting/MAP), same as before.
//
// FG batches now flow through a multi-stage pipeline, all within ONE row
// in FG Yield & Cost Tracker, tracked via a Status column:
//   Awaiting Production -> Awaiting Cutting -> At MAP -> Completed
// MAP is a SINGLE step — no more separate Started Packaging/Packaging
// Completed stages. MAP just enters MAP Trays Packed (a count); Final
// Output (Kg) is derived from it via the fixed MAP Tray Weight.
//
// COST IS LOCKED AT RM ISSUANCE (New Production submission), not
// recalculated later. Total Production Cost = RM Cost + SFG Cost + Rework
// Cost, computed off (Expected Output - Rework Used), and Cost per Kg =
// Total Production Cost / Expected Output. Cutting Wastage doesn't need to
// be known for this — it becomes free rework for a future batch either
// way, so it doesn't affect this batch's own cost. Rework Cost is no
// longer treated as free either: it's priced at the Rework Ledger's
// current moving weighted-average cost/Kg (see getReworkRunningState_),
// since RM rates may have moved since that rework was generated.
//
// SFG stock is physically DEDUCTED at PRODUCTION DONE, not at MAP — SFG
// ingredients are consumed the moment cooking happens, not later during
// cutting/packaging (cutting and packaging wastage become FG-only rework
// and never touch SFG stock, so there's no reason to wait for a later real
// weight). The deduction basis at that point is the fresh (non-rework)
// portion of what was locked at RM issuance (Expected Output - Rework
// Used) — the only quantity known that early, since no real weight exists
// until much later in the pipeline.
//
// Every pipeline stage (Production Done, Cutting/Ladoo Making, MAP) also
// captures a plain headcount — "People Employed" — for that activity.
// It's informational only right now (no cost math attached).
//
// SFG STOCK TRACKER & COST COLUMNS (1-indexed):
//   A(1): Date | B(2): Batch No | C(3): Product Name | D(4): Type (IN/OUT)
//   E(5): Expected Output | F(6): Qty | G(7): Balance
//   H(8): Yield % | I(9): Cost per Kg | J(10): Total Cost
//   K(11): People Employed (Production) — blank for OUT rows.
//   Type already disambiguates direction, so IN and OUT share one Qty
//   column (added to balance for IN, subtracted for OUT) instead of two.
//   Cost per Kg / Total Cost are a TRUE moving weighted average (see
//   getSFGRunningState_), not a lifetime average — consumption between two
//   differently-priced IN batches narrows down what's actually left before
//   the next batch gets blended in:
//     IN row  — Total Cost = this batch's own absolute cost (unblended,
//               from calculateProductionCost). Cost per Kg = that cost
//               blended into whatever was already in stock (the new
//               running average after this row).
//     OUT row — Cost per Kg = the running average AT THE MOMENT of this
//               withdrawal (unchanged by the withdrawal itself). Total
//               Cost = Qty × that average — so the ledger is a complete
//               cost trail both ways, not just for production.
//   A pending IN row (Batch No + Qty blank) is created at New Production
//   time via createPendingSFGRow, and completed via completeSFGRow.
//
// FG YIELD & COST TRACKER COLUMNS (1-indexed):
//   A(1): Date | B(2): Batch No | C(3): Product Name
//   D(4): Expected Output (Kg) | E(5): Rework Used (Kg)
//   F(6): RM Cost (₹) | G(7): SFG Cost (₹) | H(8): Rework Cost (₹)
//   I(9): Total Production Cost (₹) | J(10): Cost per Kg (₹)
//     — F, G, H are LOCKED at RM issuance (createPendingFGRow), never
//       recalculated later. I and J are ALSO locked at RM issuance, but are
//       the one exception that can change afterward: an approved Extra
//       Material Request (see ExtraMaterial.gs, col U) recomputes both as
//       RM+SFG+Rework+Extra Material Cost / Expected Output — see
//       applyExtraMaterialCostToBatch_.
//   K(11): Status | L(12): Status Updated (timestamp, refreshed on every stage change)
//   M(13): People Employed (Production) — set at markFGProductionDone,
//     which is also where SFG stock gets deducted (see above).
//   N(14): Cutting Wastage (Kg)
//   O(15): People Employed (Cutting) — set at recordCuttingWastage
//   P(16): MAP Trays Packed — the ONLY manual input MAP enters.
//   Q(17): Final Output (Kg) [= MAP Trays Packed x fixed MAP Tray Weight (Receipes Col I)]
//   R(18): People Employed (MAP) — set at completeFGPackaging
//   S(19): Packed FG Cost (₹) [= Final Output x Cost per Kg (col J)]
//   T(20): Yield % [= (Final Output + Cutting Wastage) / Expected Output]
//   U(21): Extra Material Cost (₹) — 0 by default; accumulates every
//     approved Extra Material Request for this batch (see ExtraMaterial.gs).
//     Only writable while Status != Completed.
//
// STATUS VALUES (FG only, see FG_STATUS below):
//   Awaiting Production -> Awaiting Cutting -> At MAP -> Completed
//
// REWORK LEDGER COLUMNS (1-indexed):
//   A(1): Date | B(2): Batch No | C(3): Product Name | D(4): Type (IN/OUT)
//   E(5): Qty (Kg) | F(6): Balance (Kg) | G(7): Cost per Kg (₹) | H(8): Total Cost (₹)
//   Same merged-Qty, moving-weighted-average pattern as SFG Stock Tracker
//   (see getReworkRunningState_). Both cutting wastage and packaging
//   wastage are written here as IN, priced at the producing batch's own
//   locked Cost per Kg — Rework is NOT free: when a later batch's Rework
//   Used draws it down (OUT), it's priced at the current running average,
//   so RM rate changes since the rework was generated still flow through.
// ============================================================

const FG_STATUS = {
  AWAITING_PRODUCTION: 'Awaiting Production',
  AWAITING_CUTTING: 'Awaiting Cutting',
  AT_MAP: 'At MAP',
  COMPLETED: 'Completed'
};

const MAP_TEAM_EMAIL = 'map-team@yourcompany.com';

// ── Batch Number ─────────────────────────────────────────────

/**
 * Generates a batch number: A/PREFIX/JULIANDAY
 * JULIANDAY is the day-of-year (1-366, no padding) of `date` (defaults to
 * today if not given), resetting each January 1. No sequence suffix —
 * multiple same-day batches of the same product intentionally share the
 * same batch number.
 */
function generateBatchNumber(prefix, date) {
  const forDate = date ? new Date(date) : new Date();
  const startOfYear = new Date(forDate.getFullYear(), 0, 1);
  const dayOfYear = Math.floor((forDate - startOfYear) / 86400000) + 1;
  return 'A/' + prefix + '/' + dayOfYear;
}

// ── SFG Tracker (unchanged pipeline — weighed at Production Done) ──────

/**
 * Finds the true last row with data in Column A by scanning from the
 * sheet's bottom upward. Used instead of appendRow()/getLastRow() for every
 * write to SFG Stock Tracker, Rework Ledger, and FG Yield & Cost Tracker —
 * appendRow() can land in the wrong place ("paste in between" existing
 * rows) if the sheet has any stray formatting/content past the real data,
 * and this stays correct even if historical batches get backfilled out of
 * chronological order later.
 */
function getLastDataRow_(sheet) {
  const maxRow = sheet.getMaxRows();
  if (maxRow === 0) return 0;
  const colA = sheet.getRange(1, 1, maxRow, 1).getValues();
  for (let i = colA.length - 1; i >= 0; i--) {
    if (colA[i][0] !== '' && colA[i][0] !== null) return i + 1;
  }
  return 0;
}

/**
 * Creates a pending IN row in SFG Stock Tracker & Cost — Batch No / Qty
 * left blank until completeSFGRow fills them in.
 * @returns {number} the new row's 1-indexed row number
 */
function createPendingSFGRow(ss, date, productName, expectedOutput) {
  const sfgSheet = ss.getSheetByName('SFG Stock Tracker & Cost');
  if (!sfgSheet) throw new Error('SFG Stock Tracker & Cost sheet not found.');

  let lastRow = getLastDataRow_(sfgSheet);
  if (lastRow === 0) {
    sfgSheet.getRange(1, 1, 1, 11).setValues([[
      'Date', 'Batch No', 'Product Name', 'Type', 'Expected Output (Kg)',
      'Qty', 'Balance', 'Yield %', 'Cost per Kg (₹)', 'Total Cost (₹)', 'People Employed'
    ]]);
    lastRow = 1;
  }

  const newRow = lastRow + 1;
  sfgSheet.getRange(newRow, 1, 1, 11).setValues([[date, '', productName, 'IN', expectedOutput, '', '', '', '', '', '']]);
  return newRow;
}

/**
 * Replays every IN/OUT row for an SFG product, in sheet order (=
 * chronological order, since rows are always appended via getLastDataRow_),
 * to compute the TRUE moving weighted-average cost/Kg of what's currently
 * in stock — not a lifetime average across everything ever produced.
 *
 * This matters whenever consumption (OUT) happens between two IN batches
 * priced differently: e.g. Batch 1 = 10 Kg @ ₹30/Kg, 8 Kg gets consumed
 * (2 Kg @ ₹30 left), then Batch 2 = 5 Kg @ ₹35/Kg arrives. A lifetime
 * average would say (300+175)/15 = ₹31.67/Kg — wrong, because 8 of those
 * 15 Kg are already gone. The correct blend only uses what's actually on
 * hand: (2×30 + 5×35)/7 = ₹33.57/Kg.
 *
 * On an IN row: avg = (balance × avg + thisRow'sTotalCost) / newBalance
 * On an OUT row: avg is unchanged — withdrawing doesn't change the cost
 * basis of what remains; that row's own Total Cost is valued at this avg.
 *
 * @returns {{ balance: number, avgCostPerKg: number }}
 */
function getSFGRunningState_(sfgSheet, productName) {
  const data = sfgSheet.getDataRange().getValues();
  let balance = 0;
  let avgCostPerKg = 0;

  for (let i = 1; i < data.length; i++) {
    if (data[i][2].toString().trim() !== productName.toString().trim()) continue;
    const type = data[i][3].toString().trim();
    const qty = parseFloat(data[i][5]) || 0;

    if (type === 'IN') {
      const totalCostThisRow = parseFloat(data[i][9]) || 0; // Col J: Total Cost — this batch's own absolute cost
      const newBalance = balance + qty;
      avgCostPerKg = newBalance > 0 ? (balance * avgCostPerKg + totalCostThisRow) / newBalance : 0;
      balance = newBalance;
    } else if (type === 'OUT') {
      balance -= qty; // avgCostPerKg unchanged — consuming stock doesn't change the cost basis of what's left
    }
  }

  return { balance: balance, avgCostPerKg: avgCostPerKg };
}

/**
 * Returns the current stock balance for an SFG product.
 */
function getSFGBalance(sfgSheet, productName) {
  return getSFGRunningState_(sfgSheet, productName).balance;
}

/**
 * Completes a pending SFG row with its Actual Output — this IS "Production
 * Done" for SFG: generates the batch number, calculates this batch's own
 * cost, and blends it into the running weighted-average cost/Kg + balance.
 */
function completeSFGRow(ss, row, actualOutput, batchDateStr, peopleEmployed) {
  const sfgSheet = ss.getSheetByName('SFG Stock Tracker & Cost');
  if (!sfgSheet) return { success: false, error: 'SFG Stock Tracker & Cost sheet not found.' };

  const productName = sfgSheet.getRange(row, 3).getValue().toString().trim();
  const expectedOutput = parseFloat(sfgSheet.getRange(row, 5).getValue()) || 0;
  if (!productName) return { success: false, error: 'Product name not found in that row.' };
  if (expectedOutput <= 0) return { success: false, error: 'Expected output not found in that row.' };

  if (batchDateStr) {
    sfgSheet.getRange(row, 1).setValue(new Date(batchDateStr + 'T00:00:00'));
  }
  const date = sfgSheet.getRange(row, 1).getValue() || new Date();

  const masterData = getCachedSheetValues(ss, 'Receipes') || [];
  const prefix = getBatchPrefix(masterData, productName);
  const batchNo = generateBatchNumber(prefix, date);

  // This batch's own absolute cost (unblended) — what it actually cost to produce.
  const totalCost = calculateProductionCost(ss, productName, actualOutput, date);
  // This row is still blank (Batch No/Qty unset), so it's naturally excluded from the replay below.
  const { balance: prevBalance, avgCostPerKg: prevAvgCost } = getSFGRunningState_(sfgSheet, productName);
  const newBalance = prevBalance + actualOutput;
  const costPerKg = newBalance > 0 ? (prevBalance * prevAvgCost + totalCost) / newBalance : 0; // blended running avg
  const yieldPct = expectedOutput > 0 ? actualOutput / expectedOutput : 0;

  sfgSheet.getRange(row, 2).setValue(batchNo);
  sfgSheet.getRange(row, 6).setValue(actualOutput);   // Qty
  sfgSheet.getRange(row, 7).setValue(newBalance);      // Balance
  sfgSheet.getRange(row, 8).setValue(yieldPct);        // Yield %
  sfgSheet.getRange(row, 9).setValue(costPerKg);       // Cost per Kg — blended running average
  sfgSheet.getRange(row, 10).setValue(totalCost);      // Total Cost — this batch's own absolute cost
  sfgSheet.getRange(row, 11).setValue(peopleEmployed || 0); // People Employed

  showToast('SFG batch ' + batchNo + ' recorded.', '✅ SFG Recorded');
  Logger.log('SFG written: ' + productName + ' | Batch: ' + batchNo +
    ' | Running Avg Cost/Kg: ₹' + costPerKg.toFixed(2) + ' | Balance: ' + newBalance.toFixed(2));

  const variance = expectedOutput > 0 ? ((actualOutput - expectedOutput) / expectedOutput * 100).toFixed(1) : '0';

  return {
    success: true,
    batchNo: batchNo,
    productName: productName,
    actualOutput: actualOutput,
    expectedOutput: expectedOutput,
    reworkUsed: 0,
    variance: variance,
    type: 'SFG'
  };
}

/**
 * Writes an OUT row to SFG Stock Tracker & Cost (when SFG is used in FG
 * production) — valued at the current running weighted-average cost/Kg.
 */
function writeSFGOutflow(ss, date, fgBatchNo, sfgProductName, qtyUsed) {
  const sfgSheet = ss.getSheetByName('SFG Stock Tracker & Cost');
  if (!sfgSheet) return;

  const { balance: prevBalance, avgCostPerKg } = getSFGRunningState_(sfgSheet, sfgProductName);
  const newBalance = prevBalance - qtyUsed;
  const totalCost = avgCostPerKg * qtyUsed;

  const newRow = getLastDataRow_(sfgSheet) + 1;
  sfgSheet.getRange(newRow, 1, 1, 11).setValues([[
    date,
    fgBatchNo,
    sfgProductName,
    'OUT',
    '',            // Expected Output: N/A for OUT
    qtyUsed,       // Qty
    newBalance,    // Balance
    '',            // Yield %: N/A for OUT
    avgCostPerKg,  // Cost per Kg — running average at the moment of this withdrawal
    totalCost,     // Total Cost = Qty × running avg Cost/Kg
    ''             // People Employed: N/A for OUT
  ]]);

  Logger.log('SFG OUT: ' + sfgProductName + ' | Used: ' + qtyUsed.toFixed(2) +
    ' | Cost/Kg: ₹' + avgCostPerKg.toFixed(2) + ' | Remaining: ' + newBalance.toFixed(2));
}

// ── FG Pipeline ──────────────────────────────────────────────

/**
 * Creates a pending FG row at New Production time — Status = Awaiting
 * Production. This is also the moment cost gets LOCKED: RM Cost, SFG Cost,
 * Rework Cost, Total Production Cost, and Cost per Kg are all computed and
 * written here, off (Expected Output - Rework Used), and never
 * recalculated later in the pipeline — EXCEPT for Extra Material Cost (col
 * 21), which starts at 0 here but can be added to later via an approved
 * Extra Material Request (see ExtraMaterial.gs), which also recomputes
 * Total Production Cost and Cost per Kg to include it. Rework Used is
 * deducted from the Rework Ledger immediately too, priced at its current
 * moving weighted-average cost/Kg (rework is not free).
 * @returns {{ row: number, costPerKg: number, totalProductionCost: number }}
 */
function createPendingFGRow(ss, date, productName, expectedOutput, reworkUsed) {
  const fgSheet = ss.getSheetByName('FG Yield & Cost Tracker');
  if (!fgSheet) throw new Error('FG Yield & Cost Tracker sheet not found.');

  let lastRow = getLastDataRow_(fgSheet);
  if (lastRow === 0) {
    fgSheet.getRange(1, 1, 1, 21).setValues([[
      'Date', 'Batch No', 'Product Name', 'Expected Output (Kg)', 'Rework Used (Kg)',
      'RM Cost (₹)', 'SFG Cost (₹)', 'Rework Cost (₹)', 'Total Production Cost (₹)', 'Cost per Kg (₹)',
      'Status', 'Status Updated',
      'People Employed (Production)',
      'Cutting Wastage (Kg)', 'People Employed (Cutting)',
      'MAP Trays Packed', 'Final Output (Kg)', 'People Employed (MAP)',
      'Packed FG Cost (₹)', 'Yield %',
      'Extra Material Cost (₹)'
    ]]);
    lastRow = 1;
  }

  reworkUsed = reworkUsed || 0;
  const freshOutput = Math.max(expectedOutput - reworkUsed, 0);
  const newRow = lastRow + 1;

  const { rmCost, sfgCost } = calculateFGCost(ss, productName, freshOutput, date);
  const rwSheet = ss.getSheetByName('Rework Ledger');
  const reworkState = rwSheet ? getReworkRunningState_(rwSheet, productName) : { avgCostPerKg: 0 };
  const reworkCost = reworkUsed * reworkState.avgCostPerKg;
  const totalProductionCost = rmCost + sfgCost + reworkCost;
  const costPerKg = expectedOutput > 0 ? totalProductionCost / expectedOutput : 0;

  // Rework is consumed right now too — its cost basis is only known once,
  // as part of locking this batch's cost, so deduct it here rather than
  // waiting for a later pipeline stage. The real Batch No isn't assigned
  // until Production Done, so this OUT row is written with a placeholder
  // ('PENDING-<this FG row>') that markFGProductionDone backfills with the
  // real Batch No once it's generated.
  if (reworkUsed > 0 && rwSheet) {
    writeReworkOutflow(ss, date, 'PENDING-' + newRow, productName, reworkUsed);
  }

  fgSheet.getRange(newRow, 1, 1, 21).setValues([[
    date, '', productName, expectedOutput, reworkUsed,
    rmCost, sfgCost, reworkCost, totalProductionCost, costPerKg,
    FG_STATUS.AWAITING_PRODUCTION, date,
    '',
    '', '',
    '', '', '',
    '', '',
    0
  ]]);
  return { row: newRow, costPerKg: costPerKg, totalProductionCost: totalProductionCost };
}

/**
 * Adds a newly-issued Extra Material cost to an FG batch and recomputes
 * Total Production Cost / Cost per Kg from all four components (RM Cost,
 * SFG Cost, Rework Cost, Extra Material Cost — cols F/G/H/U). Called by
 * ExtraMaterial.gs once the store confirms an extra material request as
 * issued. RM/SFG/Rework Cost themselves are never touched here — only
 * Extra Material Cost accumulates (a batch can have more than one request),
 * and the two derived totals are re-derived from scratch each time so they
 * never drift out of sync with their components.
 * @returns {{ success: boolean, error?: string, newTotalCost?: number, newCostPerKg?: number }}
 */
function applyExtraMaterialCostToBatch_(fgSheet, row, additionalCost) {
  const status = fgSheet.getRange(row, 11).getValue().toString().trim();
  if (status === FG_STATUS.COMPLETED) {
    return { success: false, error: 'This batch is already Completed — Packed FG Cost and Yield% are final and can no longer absorb an extra material cost.' };
  }

  const expectedOutput = parseFloat(fgSheet.getRange(row, 4).getValue()) || 0;
  const rmCost = parseFloat(fgSheet.getRange(row, 6).getValue()) || 0;
  const sfgCost = parseFloat(fgSheet.getRange(row, 7).getValue()) || 0;
  const reworkCost = parseFloat(fgSheet.getRange(row, 8).getValue()) || 0;
  const prevExtraCost = parseFloat(fgSheet.getRange(row, 21).getValue()) || 0;

  const newExtraCost = prevExtraCost + additionalCost;
  const newTotalCost = rmCost + sfgCost + reworkCost + newExtraCost;
  const newCostPerKg = expectedOutput > 0 ? newTotalCost / expectedOutput : 0;

  fgSheet.getRange(row, 21).setValue(newExtraCost);
  fgSheet.getRange(row, 9).setValue(newTotalCost);
  fgSheet.getRange(row, 10).setValue(newCostPerKg);

  return { success: true, newTotalCost: newTotalCost, newCostPerKg: newCostPerKg };
}

/**
 * Marks an FG batch as produced (cooked/set, before cutting) — generates
 * the batch number and advances Status to Awaiting Cutting. This is also
 * where SFG stock gets physically deducted: SFG ingredients are consumed
 * the moment cooking happens, not later during cutting/packaging (cutting
 * and packaging wastage become FG-only rework, never SFG, so there's no
 * reason to wait for a later real weight). Deduction basis is the fresh
 * (non-rework) portion of what was locked at RM issuance — the batch's
 * only known quantity at this point, since no weight exists yet.
 */
function markFGProductionDone(ss, row, batchDateStr, peopleEmployed) {
  const fgSheet = ss.getSheetByName('FG Yield & Cost Tracker');
  if (!fgSheet) return { success: false, error: 'FG Yield & Cost Tracker sheet not found.' };

  const productName = fgSheet.getRange(row, 3).getValue().toString().trim();
  const expectedOutput = parseFloat(fgSheet.getRange(row, 4).getValue()) || 0;
  const reworkUsed = parseFloat(fgSheet.getRange(row, 5).getValue()) || 0;
  if (!productName) return { success: false, error: 'Product name not found in that row.' };

  if (batchDateStr) {
    fgSheet.getRange(row, 1).setValue(new Date(batchDateStr + 'T00:00:00'));
  }
  const date = fgSheet.getRange(row, 1).getValue() || new Date();

  const freshOutput = Math.max(expectedOutput - reworkUsed, 0);
  const stockResult = checkSFGStockResult(ss, productName, freshOutput);
  if (!stockResult.valid) return { success: false, stockError: stockResult };

  const masterData = getCachedSheetValues(ss, 'Receipes') || [];
  const prefix = getBatchPrefix(masterData, productName);
  const batchNo = generateBatchNumber(prefix, date);

  deductSFGIngredients(ss, date, batchNo, productName, freshOutput);

  if (reworkUsed > 0) {
    const rwSheet = ss.getSheetByName('Rework Ledger');
    backfillReworkOutflowBatchNo_(rwSheet, productName, 'PENDING-' + row, batchNo);
  }

  fgSheet.getRange(row, 2).setValue(batchNo);
  fgSheet.getRange(row, 11).setValue(FG_STATUS.AWAITING_CUTTING);
  fgSheet.getRange(row, 12).setValue(new Date());
  fgSheet.getRange(row, 13).setValue(peopleEmployed || 0);

  showToast('Batch ' + batchNo + ' marked as produced.', '✅ Production Done');

  return { success: true, batchNo: batchNo, productName: productName, type: 'FG' };
}

/**
 * Records cutting wastage for an FG batch and sends it to the MAP team —
 * advances Status to At MAP. Cutting wastage goes into the Rework Ledger
 * as reusable stock, priced at this batch's own locked Cost per Kg, and
 * the MAP team is emailed.
 */
function recordCuttingWastage(ss, row, cuttingWastage, peopleEmployed) {
  const fgSheet = ss.getSheetByName('FG Yield & Cost Tracker');
  if (!fgSheet) return { success: false, error: 'FG Yield & Cost Tracker sheet not found.' };

  const productName = fgSheet.getRange(row, 3).getValue().toString().trim();
  const batchNo = fgSheet.getRange(row, 2).getValue().toString().trim();
  const date = fgSheet.getRange(row, 1).getValue() || new Date();
  const costPerKg = parseFloat(fgSheet.getRange(row, 10).getValue()) || 0;
  if (!productName || !batchNo) return { success: false, error: 'Batch not found, or production not yet marked done.' };

  if (cuttingWastage < 0) return { success: false, error: 'Cutting wastage cannot be negative.' };

  fgSheet.getRange(row, 14).setValue(cuttingWastage);
  fgSheet.getRange(row, 15).setValue(peopleEmployed || 0);
  fgSheet.getRange(row, 11).setValue(FG_STATUS.AT_MAP);
  fgSheet.getRange(row, 12).setValue(new Date());

  if (cuttingWastage > 0) {
    writeReworkInflow(ss, date, batchNo, productName, cuttingWastage, costPerKg);
  }

  sendMapNotification_(batchNo, productName, cuttingWastage);

  showToast('Batch ' + batchNo + ' sent to MAP team.', '✅ Sent to MAP');

  return { success: true, batchNo: batchNo, productName: productName, cuttingWastage: cuttingWastage };
}

/**
 * Emails the MAP team that a batch is ready for packaging. Failures here
 * are logged but don't block the cutting-wastage submission.
 */
function sendMapNotification_(batchNo, productName, cuttingWastage) {
  try {
    MailApp.sendEmail({
      to: MAP_TEAM_EMAIL,
      subject: 'Batch Sent to MAP: ' + batchNo + ' — ' + productName,
      htmlBody:
        '<div style="font-family:sans-serif">' +
        '<h3>Batch Ready for Packaging</h3>' +
        '<p><strong>Batch No:</strong> ' + batchNo + '<br>' +
        '<strong>Product:</strong> ' + productName + '<br>' +
        '<strong>Cutting Wastage:</strong> ' + cuttingWastage.toFixed(2) + ' Kg<br>' +
        '<strong>Sent:</strong> ' + new Date().toLocaleString() + '</p>' +
        '<p>Log into the Production Tracker app to record Final Output for this batch.</p>' +
        '</div>'
    });
  } catch (err) {
    Logger.log('sendMapNotification_ error: ' + err.message);
  }
}

/**
 * MAP team's single step: enters MAP Trays Packed (a count) — Final Output
 * (Kg) is derived from it via the fixed MAP Tray Weight (Receipes Col I),
 * same conversion the app has used all along for tray-based weights. SFG
 * stock is NOT touched here — it was already deducted at Production Done
 * (SFG is consumed the moment cooking happens, not during packaging).
 * Packed FG Cost = Final Output x the Cost per Kg locked at RM issuance.
 * Advances Status straight to Completed.
 */
function completeFGPackaging(ss, row, mapTraysPacked, peopleEmployed) {
  const fgSheet = ss.getSheetByName('FG Yield & Cost Tracker');
  if (!fgSheet) return { success: false, error: 'FG Yield & Cost Tracker sheet not found.' };

  const productName = fgSheet.getRange(row, 3).getValue().toString().trim();
  const batchNo = fgSheet.getRange(row, 2).getValue().toString().trim();
  const expectedOutput = parseFloat(fgSheet.getRange(row, 4).getValue()) || 0;
  const costPerKg = parseFloat(fgSheet.getRange(row, 10).getValue()) || 0;
  const cuttingWastage = parseFloat(fgSheet.getRange(row, 14).getValue()) || 0;

  if (!productName || !batchNo) return { success: false, error: 'Batch not found, or not yet sent to MAP.' };
  if (!mapTraysPacked || mapTraysPacked <= 0) return { success: false, error: 'MAP Trays Packed must be greater than 0.' };

  const masterData = getCachedSheetValues(ss, 'Receipes') || [];
  const trayWeight = getTrayWeight(masterData, productName);
  if (trayWeight <= 0) {
    return { success: false, error: 'No MAP Tray Weight set for "' + productName + '" in Receipes (Col I). Add it before completing this batch.' };
  }

  const finalOutput = mapTraysPacked * trayWeight;
  const packedFGCost = finalOutput * costPerKg;
  const yieldPct = expectedOutput > 0 ? (finalOutput + cuttingWastage) / expectedOutput : 0;

  fgSheet.getRange(row, 16).setValue(mapTraysPacked);
  fgSheet.getRange(row, 17).setValue(finalOutput);
  fgSheet.getRange(row, 18).setValue(peopleEmployed || 0);
  fgSheet.getRange(row, 19).setValue(packedFGCost);
  fgSheet.getRange(row, 20).setValue(yieldPct);
  fgSheet.getRange(row, 11).setValue(FG_STATUS.COMPLETED);
  fgSheet.getRange(row, 12).setValue(new Date());

  showToast('Batch ' + batchNo + ' completed. Packed FG Cost: ₹' + packedFGCost.toFixed(2), '✅ Completed');

  return {
    success: true,
    batchNo: batchNo,
    productName: productName,
    mapTraysPacked: mapTraysPacked,
    finalOutput: finalOutput.toFixed(2),
    packedFGCost: packedFGCost.toFixed(2),
    yieldPct: (yieldPct * 100).toFixed(1)
  };
}

/**
 * Deducts SFG ingredients from SFG Stock Tracker when FG is produced.
 */
function deductSFGIngredients(ss, date, fgBatchNo, productName, actualOutput) {
  const masterData = getCachedSheetValues(ss, 'Receipes');
  if (!masterData) return;

  const scaled = getScaledIngredients(masterData, productName);

  scaled.ingredients.forEach(function(ing) {
    if (ing.qty <= 0) return;

    const isSFG = masterData.some(function(r) {
      return r[1].toString().trim() === ing.name &&
             r[6].toString().trim() === 'SFG';
    });

    if (isSFG) {
      const qtyUsed = ing.qty * actualOutput;
      writeSFGOutflow(ss, date, fgBatchNo, ing.name, qtyUsed);
    }
  });
}

// ── Rework Ledger ────────────────────────────────────────────

/**
 * Replays every IN/OUT row for a rework product, in sheet order, to
 * compute the TRUE moving weighted-average cost/Kg of what's currently on
 * hand — same method as getSFGRunningState_ (see that function for the
 * full rationale). An IN row (cutting/packaging wastage) is priced at the
 * producing batch's own locked Cost per Kg; an OUT row (rework reused in a
 * later batch's New Production) draws down the balance without changing
 * the cost basis of what's left.
 * @returns {{ balance: number, avgCostPerKg: number }}
 */
function getReworkRunningState_(rwSheet, productName) {
  const data = rwSheet.getDataRange().getValues();
  let balance = 0;
  let avgCostPerKg = 0;

  for (let i = 1; i < data.length; i++) {
    if (data[i][2].toString().trim() !== productName.toString().trim()) continue;
    const type = data[i][3].toString().trim();
    const qty = parseFloat(data[i][4]) || 0;

    if (type === 'IN') {
      const totalCostThisRow = parseFloat(data[i][7]) || 0; // Col H: Total Cost
      const newBalance = balance + qty;
      avgCostPerKg = newBalance > 0 ? (balance * avgCostPerKg + totalCostThisRow) / newBalance : 0;
      balance = newBalance;
    } else if (type === 'OUT') {
      balance -= qty; // avgCostPerKg unchanged
    }
  }

  return { balance: balance, avgCostPerKg: avgCostPerKg };
}

/**
 * Returns the current rework stock balance for a product.
 */
function getReworkBalance(rwSheet, productName) {
  return getReworkRunningState_(rwSheet, productName).balance;
}

function ensureReworkLedgerHeader_(rwSheet) {
  let lastRow = getLastDataRow_(rwSheet);
  if (lastRow === 0) {
    rwSheet.getRange(1, 1, 1, 8).setValues([[
      'Date', 'Batch No', 'Product Name', 'Type', 'Qty (Kg)', 'Balance (Kg)', 'Cost per Kg (₹)', 'Total Cost (₹)'
    ]]);
    lastRow = 1;
  }
  return lastRow;
}

/**
 * Writes an IN row to the Rework Ledger — cutting or packaging wastage
 * becoming reusable stock. Priced at the producing batch's own locked
 * Cost per Kg (unblended), then blended into the running average.
 */
function writeReworkInflow(ss, date, batchNo, productName, qty, costPerKgOfSource) {
  const rwSheet = ss.getSheetByName('Rework Ledger');
  if (!rwSheet) {
    Logger.log('ERROR: Rework Ledger sheet not found');
    return;
  }

  const lastRow = ensureReworkLedgerHeader_(rwSheet);
  const { balance: prevBalance, avgCostPerKg: prevAvgCost } = getReworkRunningState_(rwSheet, productName);
  const totalCostThisRow = qty * (costPerKgOfSource || 0);
  const newBalance = prevBalance + qty;
  const newAvgCost = newBalance > 0 ? (prevBalance * prevAvgCost + totalCostThisRow) / newBalance : 0;

  const newRow = lastRow + 1;
  rwSheet.getRange(newRow, 1, 1, 8).setValues([[date, batchNo, productName, 'IN', qty, newBalance, newAvgCost, totalCostThisRow]]);

  Logger.log('Rework IN: ' + productName + ' | Qty: ' + qty.toFixed(2) +
    ' | Cost/Kg: ₹' + newAvgCost.toFixed(2) + ' | Balance: ' + newBalance.toFixed(2));
}

/**
 * Writes an OUT row to the Rework Ledger — rework consumed by a later
 * batch's New Production submission, valued at the current running
 * weighted-average cost/Kg. The consuming FG batch hasn't been assigned
 * its real Batch No yet at this point (that happens later, at Production
 * Done), so callers pass a placeholder ('PENDING-<FG row>') here and
 * backfillReworkOutflowBatchNo_ swaps in the real Batch No once it exists.
 */
function writeReworkOutflow(ss, date, batchNo, productName, qty) {
  const rwSheet = ss.getSheetByName('Rework Ledger');
  if (!rwSheet) {
    Logger.log('ERROR: Rework Ledger sheet not found');
    return;
  }

  const lastRow = ensureReworkLedgerHeader_(rwSheet);
  const { balance: prevBalance, avgCostPerKg } = getReworkRunningState_(rwSheet, productName);
  const newBalance = prevBalance - qty;
  const totalCost = avgCostPerKg * qty;

  const newRow = lastRow + 1;
  rwSheet.getRange(newRow, 1, 1, 8).setValues([[date, batchNo || '', productName, 'OUT', qty, newBalance, avgCostPerKg, totalCost]]);

  Logger.log('Rework OUT: ' + productName + ' | Qty: ' + qty.toFixed(2) +
    ' | Cost/Kg: ₹' + avgCostPerKg.toFixed(2) + ' | Remaining: ' + newBalance.toFixed(2));
}

/**
 * Finds the Rework Ledger OUT row written with a placeholder Batch No
 * (set by createPendingFGRow at New Production, before the FG batch's real
 * Batch No existed) and replaces it with the real Batch No, now that
 * markFGProductionDone has generated it. No-op if not found (e.g. the
 * placeholder was already backfilled, or this batch used no rework).
 */
function backfillReworkOutflowBatchNo_(rwSheet, productName, placeholderBatchNo, realBatchNo) {
  if (!rwSheet) return;
  const data = rwSheet.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (data[i][1].toString().trim() !== placeholderBatchNo) continue;
    if (data[i][2].toString().trim() !== productName.toString().trim()) continue;
    if (data[i][3].toString().trim() !== 'OUT') continue;
    rwSheet.getRange(i + 1, 2).setValue(realBatchNo);
    return;
  }
}
