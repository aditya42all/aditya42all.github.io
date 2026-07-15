// ============================================================
// Validations.gs
// SFG stock availability check, used by the web app before committing a
// New Production entry or completing an Actual Output.
// ============================================================

function showToast(message, title) {
  SpreadsheetApp.getActive().toast(message, title || 'Notice', 5);
}

/**
 * Core SFG stock availability check. Returns a plain object — safe for
 * web app JSON responses.
 *
 * Tolerance: 5% — stock is considered sufficient if available ≥ required × 0.95
 *
 * @returns {{ valid: true } | { valid: false, shortfalls: Array, maxPossibleOutput: string }}
 */
function checkSFGStockResult(ss, productName, requiredOutput) {
  const TOLERANCE = 0.05;

  const sfgSheet = ss.getSheetByName('SFG Stock Tracker & Cost');
  const masterData = getCachedSheetValues(ss, 'Receipes');

  Logger.log('=== SFG CHECK: ' + productName + ' | Required Output: ' + requiredOutput + ' ===');

  if (!masterData || !sfgSheet) return { valid: true };

  const shortfalls = [];
  let minMaxFG = Infinity;
  let sfgIngredientsFound = 0;

  const scaled = getScaledIngredients(masterData, productName);

  scaled.ingredients.forEach(function(ing) {
    if (ing.qty <= 0) return;

    // Is this ingredient an SFG product?
    const isSFG = masterData.some(function(r) {
      return r[1].toString().trim() === ing.name &&
             r[6].toString().trim() === 'SFG';
    });

    if (!isSFG) return;

    sfgIngredientsFound++;
    const qtyRequired = ing.qty * requiredOutput;
    const qtyAvailable = getSFGBalance(sfgSheet, ing.name);
    const maxFGFromThis = ing.qty > 0 ? qtyAvailable / ing.qty : Infinity;

    Logger.log(
      'Ingredient: ' + ing.name +
      ' | Per Kg: ' + ing.qty +
      ' | Required: ' + qtyRequired.toFixed(2) +
      ' | Available: ' + qtyAvailable.toFixed(2)
    );

    if (maxFGFromThis < minMaxFG) minMaxFG = maxFGFromThis;

    if (qtyAvailable < qtyRequired * (1 - TOLERANCE)) {
      shortfalls.push({
        name: ing.name,
        required: qtyRequired,
        available: qtyAvailable,
        shortBy: qtyRequired - qtyAvailable,
        maxFG: maxFGFromThis
      });
    }
  });

  Logger.log('SFG ingredients found: ' + sfgIngredientsFound);

  if (shortfalls.length === 0) return { valid: true };

  const maxPossibleOutput = (minMaxFG === Infinity || minMaxFG < 0) ? '0' : minMaxFG.toFixed(2);
  return { valid: false, shortfalls: shortfalls, maxPossibleOutput: maxPossibleOutput };
}
