# FG Cost Calculation - End to End

## Where Costing Happens in the Pipeline

An FG batch moves through four stages: Awaiting Production -> Awaiting Cutting -> At MAP -> Completed. Cost is LOCKED at the very first stage - New Production submission (RM issuance) - not recalculated at any later stage. This is possible because Total Production Cost only depends on the recipe's ratios, current ingredient rates, and Expected Output/Rework Used, all of which are known immediately. Real-world variance (Cutting Wastage, MAP Trays Packed) doesn't change Total Production Cost - it only affects Yield % and Packed FG Cost (how the already-fixed cost gets applied to however much actually got packed).

The one exception is an approved Extra Material Request (see "Extra Material - The One Exception to 'Locked, Never Recalculated'" below), which can add to Total Production Cost any time before the batch reaches Completed.

MAP is a single step - there's no separate "trays received" stage. MAP just enters MAP Trays Packed once; Final Output (Kg) is derived from that via the fixed MAP Tray Weight.

## What Makes Up FG Cost

Every FG batch's Total Production Cost has four parts:

RM Cost - the cost of raw materials in the recipe (Sugar, Ghee, Cashew, etc.), priced using the Rate Master sheet. Rate Master has one column per rate-change date (Col A = RM Name, Col B = UOM, Col C onward = dated rate columns) - whenever a rate changes, a new dated column is added rather than overwriting the old one. For a batch produced on a given date, the rate used is whatever's in the latest dated column that is on or before that production date. Silver Varak is priced per piece rather than per Kg, using its own Rate Master rate the same way, with the exact (unrounded) piece count.

SFG Cost - the cost of any SFG ingredients used in the recipe (e.g. Besan Kunda, Sattu Kunda), priced at that SFG's current weighted average cost per Kg from the SFG Stock Tracker & Cost sheet.

Rework Cost - the cost of any Rework Used, priced at the Rework Ledger's current weighted average cost per Kg. Rework is NOT free - see below.

Extra Material Cost - the cost of any approved Extra Material Requests for this batch (material issued beyond what the recipe/RM issuance calculated, with a reason - see "Extra Material - The One Exception to 'Locked, Never Recalculated'" below). Zero unless a request has been made and confirmed issued.

RM Cost and SFG Cost are both computed on Fresh Output = Expected Output - Rework Used (the portion that needs newly-sourced ingredients). Rework Cost is computed on Rework Used itself. Extra Material Cost is whatever's been approved via the Extra Material tab.

Total Production Cost = RM Cost + SFG Cost + Rework Cost + Extra Material Cost
Cost per Kg = Total Production Cost / Expected Output

RM Cost, SFG Cost, and Rework Cost are locked at RM issuance and never recalculated. Extra Material Cost is the one part that can change afterward - see below.

## Rule: Rework Is Not Free - It Carries a Real, Moving Cost

Earlier versions of this app treated rework as free, since it was already paid for by the batch that generated it. That undercounts cost over time: if RM rates rise between when rework was generated and when it's reused, "free" rework would understate the real cost of the batch reusing it. Instead, rework carries its own weighted-average cost/Kg, tracked the same way SFG is:

- When Cutting Wastage or Packaging Wastage is generated, it's written to the Rework Ledger as an IN row, priced at the PRODUCING batch's own locked Cost per Kg (not blended yet - that's this batch's actual cost).
- That IN row then gets blended into the Rework Ledger's running weighted-average cost/Kg for that product (same moving-average method as SFG - see below).
- When a later batch's Rework Used draws down that stock (an OUT row, written at RM issuance), it's priced at the CURRENT running average - so if RM rates moved since the rework was made, that's reflected.

## Rule: Cutting Wastage and MAP Trays Packed Don't Affect This Batch's Own Cost

Cutting Wastage is real material that leaves the batch, and MAP Trays Packed can differ from what was planned - but neither changes THIS batch's Total Production Cost. Cost is fixed at RM issuance using Expected Output and Rework Used alone; everything downstream (Cutting Wastage, MAP Trays Packed) only ever affects Yield % and Packed FG Cost, never Total Production Cost or Cost per Kg.

## Extra Material - The One Exception to "Locked, Never Recalculated"

Sometimes a batch genuinely needs more of an ingredient than the recipe/RM issuance calculated - not because of a data error, but a real deviation from the planned process. Rather than absorb that cost silently or work around it off-system, the Extra Material tab lets a production head log it against a specific open batch (any batch not yet Completed). A single request can list several material lines, each with its own RM ingredient, Qty, and required Reason - so multiple distinct deviations on the same batch are each captured with their own reason, under one shared Request ID.

This is logged into Extra Material Requests at Status = Requested, priced at today's rate as an estimate - at this point it does NOT yet touch the batch's cost, same as an RM Outward request doesn't. It's then emailed to the store the same way an RM issuance request is (two-step "Mark as Issued" confirm page, to guard against email-scanner prefetching). Only once the store manager confirms it's been issued does it get re-priced at the issuance-day rate AND folded into the batch: added to Extra Material Cost, with Total Production Cost and Cost per Kg recomputed as RM Cost + SFG Cost + Rework Cost + (new) Extra Material Cost, divided by the same Expected Output as before.

Unlike the main RM Outward and Costing sheet - a parallel record that store-issuance events never feed back into any batch's cost - Extra Material Requests are the one thing in this app that IS designed to revise a batch's already-locked cost after the fact. A batch can have more than one Extra Material Request; each approved one adds to the running Extra Material Cost rather than replacing it.

Because Packed FG Cost and Yield % are computed and finalized at MAP completion, an Extra Material Request can only fold into the batch's cost while Status != Completed - if the store doesn't confirm issuance until after the batch is already Completed, the cost update is blocked and finance is flagged to make a manual adjustment instead.

## When SFG Stock Actually Gets Deducted

SFG ingredients are physically deducted from SFG stock at PRODUCTION DONE, not at MAP - SFG is consumed the moment cooking happens, not later during cutting or packaging (cutting and packaging wastage become FG-only rework and never touch SFG stock, so there's no reason to wait for a later real weight). The deduction basis is the fresh (non-rework) portion of what was locked at RM issuance: Expected Output - Rework Used - the only quantity known that early, since no real weight exists yet at that point. If there isn't enough SFG stock, marking Production Done is blocked with a warning (the same check that ran earlier at New Production runs again here, since stock may have moved in between).

## How SFG (and Rework) Cost Per Kg Is Set

Before costing an FG batch that uses an SFG ingredient (or Rework Used), we need that SFG or Rework product's cost per Kg. This is a TRUE moving weighted average of what's actually on hand right now - not a lifetime average across everything ever produced. The SFG Stock Tracker (and, identically, the Rework Ledger) replays every IN (produced/generated) and OUT (consumed) row for that product in sheet order:

- On an IN row: new avg = (balance x avg + this row's own cost) / new balance
- On an OUT row: the avg is unchanged - consuming stock doesn't change the cost basis of what's left. That row's own cost = qty x the avg at that moment.

This distinction matters whenever consumption happens between two differently-priced IN batches. Example: "Besan Kunda":
- Batch 1: 10 Kg produced @ ₹30/Kg
- 8 Kg gets consumed by an FG batch (2 Kg @ ₹30/Kg left on hand)
- Batch 2: 5 Kg produced @ ₹35/Kg

A lifetime average would say (300 + 175) / (10 + 5) = ₹31.67/Kg - wrong, because 8 of those 15 Kg are already gone. The correct blend only uses what's actually on hand: (2 x 30 + 5 x 35) / 7 = ₹33.57/Kg. This is the rate used from that point on, until the next IN or OUT shifts it again.

Both the SFG Stock Tracker and Rework Ledger fill Cost per Kg / Total Cost both ways - IN rows show the blended running average after that row was added, OUT rows show the running average at the moment of that withdrawal - so both sheets are complete cost trails, not just production logs.

## Step by Step: How an FG Batch Gets Costed

1. **New Production (RM issuance)** - the operator enters Expected Output and (auto-filled, editable) Rework Used:
   - Fresh Output = Expected Output - Rework Used.
   - RM Cost = sum over every RM ingredient of (qty per Kg x Fresh Output x Rate per Kg).
   - SFG Cost = sum over every SFG ingredient of (qty per Kg x Fresh Output x that SFG's current weighted avg cost per Kg).
   - Rework Cost = Rework Used x the Rework Ledger's current weighted avg cost per Kg for this product.
   - Total Production Cost = RM Cost + SFG Cost + Rework Cost. Cost per Kg = Total Production Cost / Expected Output. Both are LOCKED here.
   - Rework Used is deducted from the Rework Ledger immediately (an OUT row).
   - RM is requested from the store for Fresh Output only.
2. **Production Done** - batch number is generated. SFG stock is checked and physically deducted here, using Fresh Output (Expected Output - Rework Used) - see "When SFG Stock Actually Gets Deducted" above. No weight, no cost recalculation.
3. **Cutting/Ladoo Making** - Cutting Wastage is recorded and sent to the Rework Ledger as an IN row, priced at this batch's own locked Cost per Kg.
4. **MAP** - a single step. MAP Trays Packed is entered (the only manual input):
   - Final Output = MAP Trays Packed x MAP Tray Weight (fixed per product, from Receipes).
   - Packed FG Cost = Final Output x Cost per Kg (the locked value from step 1, plus any Extra Material Cost folded in before this point) - not recalculated after this.
   - Yield % = (Final Output + Cutting Wastage) / Expected Output.
   - Marking the batch Completed here is also what cuts off any further Extra Material Requests from being able to update its cost.
5. **Extra Material (optional, any time before Completed)** - a production head requests material beyond the recipe with a reason; once the store confirms issuance, it's added to Extra Material Cost and Total Production Cost / Cost per Kg are recomputed - see "Extra Material" above.

---

## Example A: Simple Product, No Rework, No SFG

Product: "Simple Barfi" (no SFG ingredients). MAP Tray Weight = 0.2 Kg.
Recipe: Sugar 0.5 Kg per Kg output (Rate ₹50/Kg), Ghee 0.2 Kg per Kg output (Rate ₹400/Kg).

New Production: Expected Output 10 Kg, Rework Used 0.

Fresh Output = 10 - 0 = 10 Kg
RM Cost = (0.5 x 10 x 50) + (0.2 x 10 x 400) = 250 + 800 = ₹1,050.00
SFG Cost = ₹0, Rework Cost = ₹0
Total Production Cost = ₹1,050.00
Cost per Kg = 1,050.00 / 10 = ₹105.00/Kg (locked)

Production Done: batch number generated. No SFG ingredients in this recipe, so nothing to deduct.
Cutting/Ladoo Making: Cutting Wastage = 0.5 Kg (sent to Rework Ledger, priced at ₹105.00/Kg = ₹52.50).
MAP: MAP Trays Packed = 48.

Final Output = 48 x 0.2 = 9.6 Kg
Packed FG Cost = 9.6 x 105.00 = ₹1,008.00
Yield % = (9.6 + 0.5) / 10 = 10.1 / 10 = 101%

## Example B: Same Product, With Rework Available (Priced, Not Free)

Same recipe and MAP Tray Weight as Example A. Rework Ledger currently shows 2 Kg of "Simple Barfi" rework on hand at a weighted-average cost of ₹80.00/Kg (from an earlier batch's wastage).

New Production: Expected Output 10 Kg, Rework Used auto-filled to 2 Kg (the available balance).

Fresh Output = 10 - 2 = 8 Kg
RM Cost = (0.5 x 8 x 50) + (0.2 x 8 x 400) = 200 + 640 = ₹840.00
SFG Cost = ₹0
Rework Cost = 2 x 80.00 = ₹160.00
Total Production Cost = 840.00 + 160.00 = ₹1,000.00
Cost per Kg = 1,000.00 / 10 = ₹100.00/Kg (locked) - lower than Example A's ₹105.00/Kg, because the rework's own cost (₹80/Kg) is cheaper than making 2 Kg fresh would have been (₹105/Kg), so blending it in pulls the average down a little. (If the rework's cost had been more expensive than fresh, Cost/Kg would have gone up instead - rework no longer automatically lowers cost the way it used to.)
The 2 Kg rework is deducted from the Rework Ledger immediately (OUT row, priced at ₹80.00/Kg).

Rest of the pipeline proceeds the same way as Example A, using ₹100.00/Kg as the locked Cost per Kg for Packed FG Cost.

## Example C: Product With an SFG Ingredient

Product: "Besan Ladoo". MAP Tray Weight = 0.2 Kg.
Recipe: Besan Kunda (SFG) 0.6 Kg per Kg output, Sugar (RM) 0.3 Kg per Kg output (Rate ₹50/Kg), Ghee (RM) 0.1 Kg per Kg output (Rate ₹400/Kg).
Besan Kunda's current weighted avg cost is ₹33.57/Kg (from the SFG example above).

New Production: Expected Output 10 Kg, Rework Used 0.

Fresh Output = 10 Kg
RM Cost = (0.3 x 10 x 50) + (0.1 x 10 x 400) = 150 + 400 = ₹550.00
SFG Cost = 0.6 x 10 x 33.57 = ₹201.42
Rework Cost = ₹0
Total Production Cost = 550.00 + 201.42 = ₹751.42
Cost per Kg = 751.42 / 10 = ₹75.14/Kg (locked)

Production Done: batch number generated. SFG stock check + deduction uses Fresh Output = 10 Kg, so 0.6 x 10 = 6 Kg of Besan Kunda is deducted from SFG stock right here (Cost per Kg itself stays at the locked ₹75.14/Kg - this deduction doesn't touch cost).
Cutting/Ladoo Making: Cutting Wastage = 0.3 Kg (sent to Rework Ledger at ₹75.14/Kg = ₹22.54).
MAP: MAP Trays Packed = 49.

Final Output = 49 x 0.2 = 9.8 Kg
Packed FG Cost = 9.8 x 75.14 = ₹736.37
Yield % = (9.8 + 0.3) / 10 = 10.1 / 10 = 101%

---

## Summary

Total Production Cost and Cost per Kg are fixed once, at RM issuance (New Production submission), using Expected Output, Rework Used, current RM rates, current SFG weighted-average cost, and current Rework weighted-average cost. Nothing that happens later in the pipeline - Production Done, Cutting Wastage, MAP Trays Packed - changes that locked cost. What those later stages DO affect: Yield % (comparing what actually came out against what was planned) and Packed FG Cost (the locked Cost per Kg applied to however much finished product actually got packed). Rework is no longer free - its cost follows it forward via the same moving weighted-average method used for SFG, so RM rate changes between when rework was made and when it's reused still show up in the numbers. SFG stock itself is deducted early too - at Production Done, not MAP - since that's when cooking (and therefore SFG consumption) actually happens; cutting and packaging wastage are FG-only and never touch SFG stock. MAP Trays Packed is the only input MAP enters - Final Output and Packed FG Cost are both derived from it automatically via the fixed MAP Tray Weight. Extra Material Cost is the one exception to "locked at RM issuance" - an approved Extra Material Request (production head asks for material beyond the recipe, with a reason) can add to Total Production Cost and Cost per Kg any time before the batch reaches Completed.
