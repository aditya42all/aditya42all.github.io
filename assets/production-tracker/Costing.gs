// ============================================================
// Costing.gs
// Cost calculation for SFG and FG production.
//
// RATE MASTER COLUMNS (0-indexed):
//   Col A (0)  : RM / Ingredient Name
//   Col B (1)  : UOM (informational — Receipes' own UOM is what's used in
//                calculations, this column isn't read by code)
//   Col C (2)+ : Rate (₹) as of the date in that column's header. A new
//                column is added whenever a rate changes; a blank cell
//                means "unchanged since the last dated column with a value"
//                — see getCurrentRateMap.
//
// RULES:
//   - SFG cost: all ingredients come from Rate Master (pure RM process)
//   - FG cost:  RM ingredients → Rate Master
//               SFG ingredients → weighted average cost from SFG Stock Tracker
//   - Rework cost: zero (absorbed by the batch that generated it)
//   - Water is excluded from cost calculations
//   - Silver Varak (UOM = 'pcs') is priced per piece, not per Kg, using its
//     exact (unrounded) piece count so Cost/Kg stays consistent regardless
//     of batch size — only the recipe preview/purchasing quantity rounds
//     to whole pieces
// ============================================================

/**
 * Builds a { lowercased RM name -> rate as of asOfDate } map from Rate Master.
 * Col C onward are dated rate columns. For a production on asOfDate, the
 * effective rate for each RM is whatever's in the latest dated column that
 * is on or before asOfDate — columns dated after asOfDate are never used, so
 * historical/backdated costing still uses the rate that was actually in
 * effect at the time. A blank cell in an in-range column means "unchanged
 * since an earlier dated column," so scan backward through earlier
 * in-range columns until a value turns up.
 */
function getCurrentRateMap(rateData, asOfDate) {
  const rateMap = {};
  if (!rateData || rateData.length === 0) return rateMap;

  asOfDate = asOfDate || new Date();
  const header = rateData[0];

  // Date columns start at Col C (index 2) — Col B is UOM, informational only.
  const dateCols = [];
  for (let col = 2; col < header.length; col++) {
    if (!header[col]) continue;
    const colDate = new Date(header[col]);
    if (isNaN(colDate.getTime())) continue;
    if (colDate <= asOfDate) dateCols.push({ col: col, date: colDate });
  }
  dateCols.sort(function(a, b) { return a.date - b.date; }); // oldest → newest

  for (let i = 1; i < rateData.length; i++) {
    const name = rateData[i][0] ? rateData[i][0].toString().trim().toLowerCase() : '';
    if (!name) continue;

    let rate = 0;
    for (let j = dateCols.length - 1; j >= 0; j--) {
      const val = rateData[i][dateCols[j].col];
      if (val !== '' && val !== null && !isNaN(val)) {
        rate = parseFloat(val);
        break;
      }
    }
    rateMap[name] = rate;
  }
  return rateMap;
}

/**
 * Calculates total production cost for an SFG batch.
 * All ingredients are RM, priced from Rate Master as of the batch's date.
 *
 * @param {Object} ss - SpreadsheetApp spreadsheet
 * @param {string} productName - SFG product name
 * @param {number} actualOutput - actual output in Kg
 * @param {Date} date - production date, for date-aware rate lookup
 * @returns {number} total cost in ₹
 */
function calculateProductionCost(ss, productName, actualOutput, date) {
  const masterData = getCachedSheetValues(ss, 'Receipes');
  const rateData = getCachedSheetValues(ss, 'Rate Master');
  if (!masterData || !rateData) return 0;

  const rateMap = getCurrentRateMap(rateData, date);
  const scaled = getScaledIngredients(masterData, productName);
  let totalCost = 0;

  scaled.ingredients.forEach(function(ing) {
    const ingLower = ing.name.toLowerCase();
    if (ingLower === 'water') return;

    // Silver Varak (pcs) is priced per piece, not per Kg. Unlike the
    // recipe preview (which rounds to whole pieces for purchasing purposes),
    // cost uses the exact fractional count so Cost/Kg stays consistent
    // regardless of batch size.
    const qtyNeeded = ing.qty * actualOutput;

    const rate = rateMap[ingLower] || 0;
    if (rate === 0) Logger.log('WARNING: No rate for: ' + ing.name);
    totalCost += rate * qtyNeeded;
  });

  if (!scaled.found) Logger.log('calculateProductionCost: Product not found — [' + productName + ']');
  return totalCost;
}

/**
 * Calculates FG production cost, split into RM cost and SFG cost.
 * SFG ingredients use weighted average cost from SFG Stock Tracker. RM
 * ingredients are priced from Rate Master as of the batch's date.
 *
 * @param {Object} ss - SpreadsheetApp spreadsheet
 * @param {string} productName - FG product name
 * @param {number} actualOutput - actual output in Kg
 * @param {Date} date - production date, for date-aware rate lookup
 * @returns {{ rmCost: number, sfgCost: number }}
 */
function calculateFGCost(ss, productName, actualOutput, date) {
  const sfgSheet = ss.getSheetByName('SFG Stock Tracker & Cost');
  const masterData = getCachedSheetValues(ss, 'Receipes');
  const rateData = getCachedSheetValues(ss, 'Rate Master');
  if (!masterData || !rateData) return { rmCost: 0, sfgCost: 0 };

  const rateMap = getCurrentRateMap(rateData, date);
  const scaled = getScaledIngredients(masterData, productName);
  let rmCost = 0;
  let sfgCost = 0;

  scaled.ingredients.forEach(function(ing) {
    const ingLower = ing.name.toLowerCase();
    if (ingLower === 'water') return;

    // Silver Varak (pcs) is priced per piece, not per Kg. Unlike the recipe
    // preview (which rounds to whole pieces for purchasing purposes), cost
    // uses the exact fractional count so Cost/Kg stays consistent regardless
    // of batch size.
    const qtyNeeded = ing.qty * actualOutput;

    // Determine if ingredient is SFG (exists in Receipes with Col G = 'SFG')
    const isSFG = masterData.some(function(r) {
      return r[1].toString().trim() === ing.name &&
             r[6].toString().trim() === 'SFG';
    });

    if (isSFG && sfgSheet) {
      const avgCostPerKg = getSFGWeightedAvgCost(sfgSheet, ing.name);
      sfgCost += avgCostPerKg * qtyNeeded;
      Logger.log('SFG ingredient: ' + ing.name +
        ' | Qty: ' + qtyNeeded.toFixed(2) + ' | Avg cost/Kg: ₹' + avgCostPerKg.toFixed(2));
    } else {
      const rate = rateMap[ingLower] || 0;
      if (rate === 0) {
        Logger.log('WARNING: No rate found for RM ingredient: ' + ing.name);
      }
      rmCost += rate * qtyNeeded;
    }
  });

  if (!scaled.found) {
    Logger.log('calculateFGCost: product not found: [' + productName + ']');
  } else {
    Logger.log('FG cost — RM: ₹' + rmCost.toFixed(2) + ' | SFG: ₹' + sfgCost.toFixed(2));
  }

  return { rmCost, sfgCost };
}

/**
 * Finds ingredients in a product's recipe that will silently cost ₹0 —
 * either a non-SFG, non-water ingredient whose name has no matching row in
 * Rate Master, or an ingredient that looks like it should be an SFG
 * (matches no Rate Master row either) but doesn't exactly match any SFG
 * product's name in Receipes. Both cases are usually a typo/name mismatch
 * between Receipes and Rate Master (or between an FG recipe's SFG
 * ingredient name and the SFG product's own row) rather than a real
 * intentionally-free ingredient, so they're surfaced as a warning on the
 * New Production recipe review screen instead of failing silently.
 * @returns {string[]} ingredient names with no cost source
 */
function getUnpricedIngredients_(masterData, rateMap, productName) {
  const scaled = getScaledIngredients(masterData, productName);
  const missing = [];

  scaled.ingredients.forEach(function(ing) {
    const lower = ing.name.toLowerCase();
    if (lower === 'water') return;

    const isSFG = masterData.some(function(r) {
      return r[1] && r[1].toString().trim() === ing.name && r[6] && r[6].toString().trim() === 'SFG';
    });
    if (isSFG) return; // priced via SFG weighted avg, not Rate Master

    if (!Object.prototype.hasOwnProperty.call(rateMap, lower)) {
      missing.push(ing.name);
    }
  });

  return missing;
}

/**
 * Returns the TRUE moving weighted-average cost per Kg for an SFG product —
 * i.e. what's actually on hand right now, not a lifetime average across
 * everything ever produced. See getSFGRunningState_ in Output.gs for the
 * full replay logic (a lifetime average is wrong whenever consumption
 * happens between two differently-priced IN batches).
 *
 * @param {Object} sfgSheet - SFG Stock Tracker & Cost sheet
 * @param {string} productName - SFG product name
 * @returns {number} current weighted average cost per Kg
 */
function getSFGWeightedAvgCost(sfgSheet, productName) {
  const state = getSFGRunningState_(sfgSheet, productName);
  if (state.balance <= 0) {
    Logger.log('WARNING: No SFG stock on hand for: ' + productName + '. Cost will be 0.');
  }
  return state.avgCostPerKg;
}
