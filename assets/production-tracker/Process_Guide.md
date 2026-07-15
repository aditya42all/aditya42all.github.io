# Production Management App - Process Guide

## 1. Definitions

FG - Finished Good. A final product ready for packing and sale (e.g. Kaju Katli, Mysore Pak).

SFG - Semi-Finished Good. An intermediate product used as an ingredient inside FG recipes (e.g. Kaju Katli Kunda, Besan Kunda). SFG is produced first and stored, then consumed later when an FG batch is made. SFG is weighed and costed right away at Production Done - it doesn't go through Cutting or MAP.

Batch Number - An ID given to every production batch, in the format A/PREFIX/JULIANDAY (example: A/SK/188 for a Sattu Kunda batch recorded on the 188th day of the year). The prefix comes from the Receipes sheet. Multiple batches of the same product on the same day share the same batch number - there's no sequence suffix. For FG, the batch number is generated at Production Done.

Expected Output - The quantity (in Kg) you plan to produce, entered when starting a New Production. All ingredient quantities are calculated based on this number, and it's also the basis for locking this batch's cost (see Cost/Kg below) and for the SFG stock deduction that happens at Production Done (see below).

MAP Tray Weight - A fixed weight (in Kg) set once per FG product in the Receipes sheet (Col I). This is the source of truth for converting MAP Trays Packed into an actual weight - Final Output = MAP Trays Packed x MAP Tray Weight. FG products have no other weight input anywhere in the pipeline; if this isn't set, MAP can't complete a batch for that product.

Rework Used - The amount of stored Rework mixed into an FG batch before processing. Entered at New Production time (not after), since it's part of the batch by the time it sets/cooks. The field is pre-filled with whatever's currently in the Rework Ledger for that product, so leftover rework automatically gets suggested for reuse in the next batch - adjust it down (or to 0) if you don't want to use all of it. Rework is deducted from the Rework Ledger immediately at this point, and it is NOT free - it's priced at the Rework Ledger's current weighted-average cost/Kg and included in this batch's cost (see FG_Cost_Calculation_Guide.md).

RM - Raw Material. A base ingredient bought from suppliers and priced in the Rate Master sheet (e.g. Sugar, Ghee, Cashew).

Rework - Material that comes out of Cutting/Ladoo Making (cutting wastage) or MAP packaging (packaging wastage) and gets stored to be reused in a future batch of the same product, instead of being thrown away. Rework is FG only. Both cutting and packaging wastage go into the same Rework Ledger, each priced at the producing batch's own Cost/Kg.

SFG Stock Deduction - SFG ingredients are physically deducted from SFG stock at Production Done, not later at MAP - SFG is consumed the moment cooking happens, and cutting/packaging wastage becomes FG-only rework that never touches SFG stock, so there's no reason to wait for a later real weight. The deduction basis is the fresh (non-rework) portion of what was locked at RM issuance (Expected Output - Rework Used), since that's the only quantity known at that point. If there isn't enough SFG stock, marking Production Done is blocked with a warning.

Cutting Wastage - The amount of material trimmed off during cutting/shaping/ladoo-making an FG batch, entered on the Cutting/Ladoo Making tab. Goes into the Rework Ledger. Sending this triggers an email to the MAP team. It does not affect this batch's own Cost/Kg (that's already locked) - it only affects Yield % later.

MAP Trays Packed - The one manual input MAP enters, at the single MAP step - a count of trays, not a weight. Final Output (Kg) is derived from it via the fixed MAP Tray Weight: Final Output = MAP Trays Packed x MAP Tray Weight.

Final Output - The true final sellable weight for the batch, derived from MAP Trays Packed. There's no separate "trays received" or "packaging wastage" input anymore - MAP just weighs/counts the finished batch once.

Yield % - (Final Output + Cutting Wastage) divided by Expected Output. This reconstructs the total mass that came out of cooking (before cutting) and compares it to what was planned. 100% means you hit your target exactly. For SFG, it's simply Actual Output / Expected Output.

Cost/Kg - Total Production Cost (RM Cost + SFG Cost + Rework Cost + Extra Material Cost) divided by Expected Output. Calculated and LOCKED the moment a New Production entry is submitted - not recalculated at any later pipeline stage, since it only depends on the recipe, current rates, Expected Output, and Rework Used, all known upfront. The one exception is Extra Material Cost (see below), which can add to it later. See FG_Cost_Calculation_Guide.md for the full breakdown.

Extra Material Request - A way for a production head to ask for material beyond what the recipe/RM issuance calculated for an open FG batch, with a required reason - so deviations from the planned process are visible instead of worked around off-system. Raised any time before a batch reaches Completed, from the Extra Material tab: pick the batch, then add one or more material lines (each with its own RM ingredient, Qty, and reason). One request can cover several materials at once; they share a single Request ID but each line keeps its own reason. Logged into "Extra Material Requests" (Status = Requested, priced at today's rate as an estimate), then emailed to the store the same way an RM issuance request is. Once the store manager confirms it's been issued (same two-step "Mark as Issued" confirm-page pattern as RM issuance), it's re-priced at the issuance-day rate and - unlike the main RM Outward flow, which never touches a batch's cost - this DOES feed into it: it's added to the batch's Extra Material Cost, and Total Production Cost / Cost per Kg are recalculated to include it. Blocked once the batch reaches Completed, since Packed FG Cost and Yield% are final by then.

Packed FG Cost - Final Output x Cost/Kg (the locked value from New Production). Shown when MAP completes the batch - this is the real monetary value of what actually got packed, using the fixed per-Kg rate.

Number of People Employed - A plain headcount captured at three points in the pipeline: Production Done, Cutting/Ladoo Making, and MAP. Informational only right now - no cost math is attached to it yet.

Receipes sheet - The master list of every product's recipe: ingredients, quantities, % share of input, FG/SFG flag, batch prefix, and (for FG products) MAP Tray Weight.

SFG Stock Tracker & Cost sheet - Tracks every SFG batch made (IN) and every time SFG is used inside an FG batch (OUT), plus the running stock balance, a TRUE moving weighted-average cost per Kg (not a lifetime average - see FG_Cost_Calculation_Guide.md), and People Employed. New Production writes a pending row here directly (Batch No blank); Production Done fills in the rest of that same row.

FG Yield & Cost Tracker sheet - Tracks every FG batch through its full pipeline in a single row, driven by a Status column (see below). New Production writes a pending row AND locks its cost (Status = Awaiting Production); each later stage fills in more of that same row and advances Status, ending at Completed.

Rework Ledger sheet - Tracks rework generated (IN, from cutting or packaging wastage, priced at the producing batch's Cost/Kg) and rework consumed (OUT, when reused in a later batch's New Production, priced at the current running average), plus the running balance and weighted-average cost per Kg per product - same moving-average method as the SFG Stock Tracker.

Extra Material Requests sheet - Logs every Extra Material Request, one row per material line (multiple lines of the same request share a Request ID): which batch, which RM, Qty, the reason, Rate/Cost (estimate at request time, re-priced at issuance), and Status (Requested/Issued). This is the audit trail for why batches deviated from the planned recipe.

Status (FG only) - Tracks where a batch is in the pipeline: Awaiting Production -> Awaiting Cutting -> At MAP -> Completed. A companion Status Updated timestamp refreshes on every stage change, used to flag batches that have been stuck too long.


## 2. How to Use the Web App

The app has six tabs at the top: New Production, Production Done, Cutting/Ladoo Making, MAP Team, Extra Material, and Dashboard.

The web app is the only supported way to enter data - editing the SFG Stock Tracker, FG Yield & Cost Tracker, Rework Ledger, or Extra Material Requests sheets directly is not supported and won't be validated or recorded correctly.

### Step 1: New Production

Use this when starting a new batch. Applies to both SFG and FG. For FG, this is also where cost gets locked in for the whole batch.

1. Go to the New Production tab.
2. Select the product from the dropdown.
3. Click "View Recipe & Set Output". If any ingredient has no cost source (a name mismatch between Receipes and Rate Master, or an SFG ingredient that isn't set up), a warning banner names it - fix this before relying on the cost shown, since that ingredient would otherwise cost ₹0.
4. Check the ingredient quantities shown (these scale automatically once you enter Expected Output and Rework Used).
5. Enter the Expected Output in Kg.
6. For FG products only: Rework Used is pre-filled with the available Rework Ledger balance for this product - adjust it down or to 0 if you don't want to use all of it. A "RM to Issue For" figure shows live (Expected Output minus Rework Used) - this is the fresh quantity that RM will actually be requested for.
7. Click "Submit Production Entry". If it's an FG product and there isn't enough SFG stock, or not enough rework stock, you'll get a warning instead - this is a planning-stage check; the real deduction (and a second check) happens at Production Done.

This creates a pending entry that will show up in Production Done. For FG products, the success screen also shows the locked Cost/Kg for this batch - that figure won't change for the rest of this batch's pipeline.

The moment you submit the entry, the RM requirement for this batch (RM only - SFG comes from floor stock, water isn't issued) is automatically logged into the "RM Outward and Costing" sheet at Status = Requested, with Rate and Cost filled in immediately (an estimate, priced at today's rate). RM is only requested for the fresh portion of the batch - Expected Output minus Rework Used - since rework is already-made material and needs no fresh RM. This happens regardless of whether anyone ever emails the store, so there's always a record of what a batch needed. On the success screen you can also click "Send RM Request to Store", which emails the central store (cc finance) the same list, referencing that already-logged request - this button only sends the email, it never creates or edits rows. All app emails (RM requests and MAP notifications) are sent from the app owner's account (owner@yourcompany.com) regardless of who clicks the button - the web app executes as the owner, so individual users don't need mail permissions. The store manager clicks "Mark as Issued" in that email, sees a confirmation page listing the items, and clicks Confirm once the complete RM has been handed over - that flips the already-logged rows to Issued and RE-prices Rate/Cost at the rate in effect on the actual issue date (which may differ from the request-time estimate). Each request has an ID like RMR-XXXXXXXX so it can be traced.

### Step 2: Production Done

Use this once the batch has actually been cooked/set. What it asks for depends on the product type. For FG, this is also where SFG stock actually gets deducted (see SFG Stock Deduction above) - if there isn't enough SFG stock for the fresh portion of this batch, you'll get a warning here and the batch won't be marked done.

1. Go to the Production Done tab.
2. Select the batch from the dropdown (shows Date, Product, Expected Output, Type).
3. **SFG**: enter the Actual Output in Kg - this is the batch's real, final weight, same as before. A variance is shown against Expected Output.
4. **FG**: no weight is entered here. This step just confirms the batch was made, generates its batch number, and deducts SFG stock - actual weight comes later, at MAP. Cost was already locked at New Production.
5. Batch Date is mandatory - select the date the batch was actually made (today, or an earlier date if logging late). It sets the batch number's Julian day and the date recorded everywhere for this batch.
6. Enter the Number of People Employed for this activity.
7. Click the button ("Record Actual Output" for SFG, "Mark Production Done" for FG).

For SFG, this generates the batch number, calculates cost (a moving weighted average blended into the SFG Stock Tracker), and writes the running stock balance - the batch is fully done. For FG, this generates the batch number, deducts SFG stock, and advances Status to Awaiting Cutting; continue with Cutting/Ladoo Making next.

### Step 3: Cutting/Ladoo Making (FG products only)

Use this after an FG batch has been cut, shaped, or made into ladoos.

1. Go to the Cutting/Ladoo Making tab.
2. Select the batch from the dropdown (only shows batches with Status = Awaiting Cutting).
3. Enter Cutting Wastage in Kg (0 is allowed if there was none).
4. Enter the Number of People Employed for this activity.
5. Click "Sent to MAP Team".

This adds the cutting wastage to the Rework Ledger as reusable stock (priced at this batch's own locked Cost/Kg), advances Status to At MAP, and emails the MAP team (map-team@yourcompany.com) that the batch is ready.

### Step 4: MAP Team (FG products only)

MAP is a single step - there's no separate "trays received" stage anymore.

1. Go to the MAP Team tab.
2. Select the batch from the "Waiting at MAP" dropdown (Status = At MAP).
3. Enter MAP Trays Packed - a count of trays, not a weight.
4. Enter the Number of People Employed for this activity.
5. Click "Batch Completed".

Final Output (Kg) is derived automatically from MAP Trays Packed x MAP Tray Weight, and Packed FG Cost = Final Output x the Cost/Kg already locked at New Production (not recalculated here, unless an Extra Material Request was folded in first - see below). Advances Status straight to Completed - the batch is now fully done and will appear in the Dashboard's FG Production table. If MAP Tray Weight isn't set for this product in Receipes, you'll get a clear error telling you to add it.

### Extra Material (any open FG batch)

Use this any time a batch needs more of an ingredient than the recipe/RM issuance calculated - a reason is required, so deviations from the planned process are visible instead of worked around off-system.

1. Go to the Extra Material tab.
2. Select the batch (any open FG batch, i.e. not yet Completed).
3. Add one or more material lines. For each line: select the RM ingredient from the dropdown (matches Rate Master, same reasoning as the missing-rate warning elsewhere - avoids a typo silently costing ₹0), enter the Qty, and state that line's Reason - all required. Click "+ Add another material" to request several materials in one request; each carries its own reason, so different deviations are captured separately.
4. Click "Submit Request".

This logs the request into Extra Material Requests (Status = Requested, priced at today's rate as an estimate - one row per material line, all sharing a single Request ID) - it does NOT yet change the batch's cost. From the success screen, click "Send Request to Store" to email the central store (cc finance) the same way an RM issuance request is sent. The store manager clicks "Mark as Issued" in that email, confirms on a two-step page (same anti-prefetch protection as RM issuance), and that's when it's re-priced at the issuance-day rate and folded into the batch: added to Extra Material Cost, with Total Production Cost and Cost per Kg recalculated to include it. If the batch has already reached Completed by the time the store confirms, the cost update is blocked and finance is flagged to adjust manually - request this before MAP finishes the batch.

### Step 5: Dashboard

Use this to check on production, costs, and what's still pending.

1. Go to the Dashboard tab.
2. Set the From and To dates and click "Apply Filter". This controls the SFG Production and FG Production tables below.
3. SFG Production shows every SFG batch in that date range, with yield, cost, and People Employed. FG Production shows only Completed FG batches in that range, with the full breakdown (RM/SFG/Rework/Total cost, Cost/Kg, Extra Material Cost, People Employed at each stage, Cutting Wastage, MAP Trays Packed, Final Output, Packed FG Cost, Yield%).
4. Rework Left on Floor always shows current rework balances, regardless of the date filter.
5. Three pipeline panels show what's still open right now, oldest first: Awaiting Production (SFG + FG combined), Awaiting Cutting (FG), and At MAP (FG).

Rows with unusual yield or old open batches are highlighted so they're easy to spot.
