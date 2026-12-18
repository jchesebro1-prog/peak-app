# Review spreadsheet v2: brainstorm

2026-12-17. A working document, not a spec. It takes the build brief and the 12/14 meeting and holds them up against what the Estimator does today. Where the brief and the code disagree, both sides are shown. Nothing here is built yet.

## Sources

| # | Source | What it gave |
| --- | --- | --- |
| S1 | *Estimate review spreadsheet: build brief*, Dec 17, 2026 (uploaded by Jeff) | The target layout, the Inputs list, the est-1109 problems, the open items |
| S2 | Krisp recording, "12/14/26 Sales/Design Meeting - Spreadsheet discussion", 2026-12-14 13:58 CT, 85 min (Jason, Jena Tolksdorf, Jeff Chesebro, Jack Hamilton, Isaac Mittlesteadt). Timestamps below are `mm:ss` into that recording | What Isaac and Jason asked for, in their words |
| S3 | `src/app/(app)/estimator/review-sheet-xlsx.ts`, `parts-csv.ts` (`reviewLaborRows`, `systemFees`, `reviewCombinedLabor`) | What the export writes today |
| S4 | `src/app/(app)/estimator/pricing.ts` (`computeMob`, `computeLabor`, `systemFreight`, `systemSellTotal`, `systemTaxBond`) | How the app prices labor, travel, freight, rounding and tax |
| S5 | `src/lib/estimate-bonus/rules.ts` (`packageBonus`, `estimatorBonus`) | How ACCTs are figured |
| S6 | `src/lib/estimate-tax-bond/rules.ts` (`taxBondFor`) | The sales tax base |
| S7 | `src/lib/install-labor-rates.ts` | Built-in default labor and travel rates (the live values are in Estimating Rules → Install labor and may differ) |

The est-1109 figures quoted below come from S1 and S2. The export file itself was not available for this write-up, so they have not been re-checked against it.

## 1. What Isaac and Jason actually asked for

The ask is narrower than "rebuild the estimator in Excel". It is: **a reviewer clicks a cell and sees where the number came from.**

- Isaac: "we don't have a way to actually verify that the information is correct because when I click into the box, it's not telling me where it got that information from" (S2 38:18). "It's not that I'm upset with the numbers. It's just that we don't know ultimately where they're coming from" (37:51).
- Jason: "right now the spreadsheet is not really a spreadsheet" (40:19). "If it just has the formulas the app is using, or whatever they should be, then I think it'll be fine" (40:30).
- Isaac's walk-through of the flow he expects (39:07 to 40:19): cost, then markup, then sell. System cost and system markup come from those. Labor is hours × $100 or $125 depending on how hard we want the job. Travel uses Jeff's calculation. Shop and engineering get refined over time. Combined labor adds all of those up. ACCTs "add it or don't". Then freight, then sales tax at the local rate.
- Isaac is fine with the catalog staying in the app: "the catalog here doesn't necessarily seem to be the problem because that's pretty easily verifiable" (45:12).

So the brief has the goal right. The points below are where it can get closer.

## 2. Where the brief and the app disagree, and what the meeting said

### 2.1 Drive time is missing from both the brief and the app

Isaac raised it twice: Bridge Church, an hour from the shop, where "how many hours we are spending on just drive time" surprised them (S2 16:24), and "we're definitely missing the mark" on travel (24:37). Jason said he folds some travel time into his labor hours, but not per diem (24:08). Jeff's answer was that travel cost is "purely miles and hotel and per diems" (17:04).

The app agrees with Jeff. `computeMob` (S4) prices mileage, hotel, per diem and lift, but no hours for driving. The brief's Inputs list has no drive-time line either.

**Suggestion:** add a **Drive time** labor line: crew × trips × hours each way × 2, at the labor rate. Trips are one round trip per mobilization when the crew stays overnight, or one per day when local. One-way drive hours become an input next to one-way miles.

### 2.2 Labor is priced cost-first in the app, sell-first in the meeting

- In the app, labor is **cost × (1 + markup)**, like equipment: `computeLabor` sums crew hours at the Estimating Rules rates, then marks the total up (S4). The sell rate per hour is a result.
- In the meeting, the sell rate is the input: $125, or $100 on competitive jobs, "or somewhere in between" (Isaac 13:20, 15:19; Jason 15:39). Isaac's point is that labor markup "means next to nothing" until there is a real labor cost (14:13, 14:37). Jeff's point is that he still needs a cost in his book (06:35, 43:33).
- The brief sides with the meeting: Unit Sell for labor = the sell rate from Inputs.

These cannot both be true in one sheet that also has to "match the app" (S1, Done when). **This is decision D1 below.**

### 2.3 The "blended" labor rate is the export's doing, not the app's

est-1109 shows Controls labor at $87.81 cost and $123.95 sell per hour (S1). `computeMob` already keeps supervisor hours (one person × days × 8), installer hours (the rest of the crew) and overtime apart, each at its own rate (S4). `reviewLaborRows` then folds them into one row and divides by total hours (S3).

**Suggestion:** the export writes Supervisor, Installer and Overtime as separate rows. This needs no pricing change and no decision.

### 2.4 Shop and engineering already follow man-hours

The brief says "% for now, later base it on total man-hours" (S1). Jeff described the goal the same way (S2 23:19). But the app already works that way: PM hours default to a per-discipline percentage of straight-time crew hours, and drafting to 2% of them, each at its own rate (`computeLabor`, S4). What is missing is that the sheet doesn't show it.

**Suggestion:** show PM hours = man-hours × PM % and drafting hours = man-hours × 2% as formulas, with both percentages on Inputs.

### 2.5 The travel figures don't match each other

| Input | Meeting (S2 17:12) | Brief (S1) | App built-in default (S7) | App rule (S4) |
| --- | --- | --- | --- | --- |
| Mileage | Government rate, "somewhere between 66 and 75 cents" | To be confirmed | $1.00 / mile | Per vehicle, 2 crew per vehicle |
| Hotel | $150 per person per night | $150 per person | $140 | Was per room, 2 crew per room; **per person since #392** (D4 decided) |
| Per diem | $65 a day | $65 | $70 | Per person per day |

The live values in Estimating Rules may differ from those defaults. Two things need settling either way. One is the number. The other is whether hotel is per person or per shared room, which changes a 4-person, 3-day hotel line from $1,800 to $900 at $150.

**Suggestion:** the Inputs tab takes its starting values from Estimating Rules, not from the brief. Then there is one place to fix a rate. Settle the per-person or per-room rule as D4.

### 2.6 ACCTs are two percentages, which is why they don't match a flat 5%

The brief's open item 4 says the export's ACCTs "do not match a flat 5%". Per S5, ACCTs are:

- **Package bonus:** 5% of system **cost**, then marked up at the system's blended markup, and
- **Estimator bonus:** 2% of the system **price** (lines + package bonus + freight).

Because the blended markup is the lines' sell ÷ their cost, the package bonus works out to 5% of the lines' **sell** whenever no project discount is in play (5% × cost × sell ÷ cost). So ACCTs ≈ 5% of line sell + 2% of price: about 7%, not 5%. Both can be switched off per system (`noPackageBonus`, `noEstimatorBonus`). The package bonus is only figured on a system that has a labor line (`hasLaborLine`, S5), and its line is stored as labor, which matters for tax (§2.7).

**Suggestion:** two rows, "ACCTs: package (5% of cost)" and "ACCTs: estimator (2% of price)", each a formula on a stated base, each with its % on Inputs. Jeff wants ACCTs to be "the first thing to go" on a competitive bid (S2 22:49). Setting either % to 0 on Inputs does that visibly.

### 2.7 The tax base is equipment + freight + the equipment share of the 2% and the rounding

Open item 3 notes the base is "close to equipment plus freight plus 2%". That is exactly what the code does. Per S6, with the default scope the base is **the system's price minus its labor share**. The labor share (`systemLaborSell` → `lineTotals`, S4) is:

- every labor line's sell, **including the 5% package bonus**, because that bonus line is stored with `labor: true` (S5), plus
- the labor share of the 2% estimator bonus and of the $25 round-up, both split pro rata by labor vs equipment sell.

So the taxed base is equipment sell + freight + the equipment share of (2% estimator bonus + rounding). The 5% is never taxed; most of the 2% is.

Checking this against Controls, using only figures from S1 and S2:

- Price $125,950.00 (Jason's arithmetic at S2 35:28: $133,819.73 − $7,869.73).
- Tax $7,869.73 ÷ 7.375% ≈ $106,708 base, matching the brief's $106,708.25.
- Labor share = $125,950.00 − $106,708.25 = $19,241.75. Combined labor with shop and engineering is $13,059.79 (S1). The other ≈ $6,182 should be the 5% package bonus plus the labor share of the 2% and rounding.
- Base − (equipment + freight $104,617.89) = $2,090.36, which should be the equipment share of the 2% and the rounding.

**Run both checks against the est-1109 export before building.** If they hold, the tax mismatch is explained with no bug, only a base nobody could see.

This also explains Jena's higher number. She applied 7.375% "on everything" at the end, labor included (S2 35:15, 05:07).

Whether the 2% should be taxed while the 5% is not is a real question. They are the same kind of money, an internal markup, and today they are treated differently only because one line is flagged as labor. That is D3.

### 2.8 Freight is a percentage of cost, not a dollar figure

The brief lists Freight as "per system" (S1). In the app it is `freightPct` × the cost of the lines not marked no-freight, passed through with no markup (`systemFreight`, S4).

**Decided 2026-12-18 by Jeff in chat: no freight on labor** (#389, DECISIONS D1376). Labor, travel, lift and shop lines built from then on are marked no-freight. Draft estimates saved earlier are re-stamped once by `npm run labor-freight:restamp` (#391); sent estimates keep the price the customer saw. On the sheet it should be a formula: freight % (Inputs) × SUMIF of Ext Cost where a "Freight?" column says Y.

### 2.9 Rounding can be a formula, not a typed number

The app rounds a system's price **up** to the next $25 unless a price is typed (`systemSellTotal`, S4). In Excel that is `=CEILING(pre_round_total, 25) − pre_round_total`. A typed price becomes an input ("Typed system price", blank = auto), and the Rounding line becomes `= typed − pre_round_total`. Either way the rounding is its own visible line, as the brief asks.

### 2.10 Jena's "pretty numbers" go into freight today

Jena rounds unit sells by hand when she enters them in QuickBooks and puts the leftover, "usually only like max 20 bucks", into freight (S2 31:49 to 32:23). That makes freight untraceable after the fact.

**Suggestion:** a "Round unit sell to" input ($1, $5 or $10; blank = none) so `Unit Sell = CEILING(cost × (1 + markup), step)`. Then the pretty numbers are a formula and any leftover lands on the Rounding line, never in freight. The brief's "rounded override visibly marked" becomes the exception rather than the norm.

### 2.11 "Editable inputs" and "matches the app" pull against each other

The brief wants both: change any rate on Inputs and every total updates, and Package sell matches the app (S1, Done when). Both hold only until someone edits an input.

**Suggestion:** each system block gets two extra cells. One is **App package sell**, a plain value stamped at export. The other is **Difference** (sheet − app), green at $0.00 and amber otherwise. A reviewer can then play "what if labor were $100" and still see what the app said.

### 2.12 Markup drift: 36% to 43% where Jeff aimed for 35%

Jeff didn't know where 36% came from (S2 28:10, 31:34). Fixtures were at 41% (28:10). Not traced in this pass. Likely suspects are per-line sell overrides, a fixture labor rate and the vendor-quote lines, which Jena saw jump to "a huge number" (47:07). The v2 sheet's Markup column is `(Unit Sell − Unit Cost) ÷ Unit Cost` per line, so any line off the system's markup becomes visible. Worth adding a conditional format: highlight a line whose markup differs from its system's Inputs markup by more than 1 point.

## 3. Proposed layout

### Inputs tab

Rows are inputs. Columns are **Default**, then one column per system. A system cell starts as `=Default` and is overwritten to override. Conditional formatting shades any cell that differs from Default, so overrides stand out. Every input also has a **Source** column (Estimating Rules, typed on this estimate, or brief placeholder) and a **Status** column (Confirmed or Placeholder), so "labor cost is a placeholder" is visible rather than remembered.

| Group | Inputs |
| --- | --- |
| Equipment | Markup %, Round unit sell to, Freight % |
| Labor rates | Labor sell rate/hr (D1), Overtime factor (D1b), PM / drafting sell rate (D1c), Travel markup % (D1d); costs marked Placeholder: Supervisor cost/hr, Installer cost/hr, Overtime cost/hr, PM cost/hr, PM % of man-hours, Drafting cost/hr, Drafting % of man-hours |
| Crew | Crew size, Days on site, Mobilizations, Hours per day (8), Overtime hours |
| Travel | One-way miles, One-way drive hours, Overnight Y/N (default: Y if drive > threshold, D5), Crew per vehicle / room (2), Mileage rate, Hotel per room-or-person per night, Per diem per person per day, Lift Y/N, Lift rate per week |
| Closing | ACCTs package %, ACCTs estimator %, Sales tax %, Tax covers (Equipment + freight / Everything / None), Typed system price (blank = auto), Price step ($25) |

### Review tab, one block per system

1. **Equipment lines.** The current columns, plus a hidden-ish **Freight?** (Y/N) column. Formulas per the brief. Vendor lump quotes keep the quote number in Price source.
2. **Labor lines**, all formulas pointing at Inputs:
   - Supervisor hrs = mobs × days × hrs/day
   - Installer hrs = mobs × (crew − 1) × days × hrs/day
   - Overtime hrs (input)
   - Drive time hrs = crew × trips × one-way hours × 2 (new, §2.1)
   - PM hrs = (supervisor + installer hrs) × PM %; Drafting hrs = the same × drafting %
3. **Travel lines:**
   - Mileage = vehicles × one-way miles × 2 × trips × rate
   - Hotel = rooms × nights × rate (overnight only)
   - Per diem = crew × days × rate (overnight only)
   - Lift = CEILING(days ÷ 5) × rate
4. **Footer:**

| Row | Formula |
| --- | --- |
| System cost | SUM(Ext Cost) |
| System markup | SUM(Ext Sell) − System cost |
| Combined labor *(info only)* | Labor + drive time + travel + shop and engineering sell. Grey italic, labelled "not added again" |
| ACCTs: package | package % × System cost × (SUM(Ext Sell) ÷ System cost), which reduces to package % × SUM(Ext Sell) when there is no project discount |
| ACCTs: estimator | estimator % × (SUM(Ext Sell) + ACCTs package + Freight) |
| Freight | freight % × SUMIF(Freight? = Y, Ext Cost) |
| Pre-round total | SUM(Ext Sell) + ACCTs + Freight |
| Rounding | CEILING(pre-round, step) − pre-round, or typed − pre-round |
| Tax base | per "Tax covers": (Package sell before tax − labor share, as §2.7 defines it) / everything / 0 |
| Sales tax | tax % × Tax base |
| **Package sell** | Pre-round + Rounding + Sales tax |
| App package sell / Difference | Stamped value / sheet − app (§2.11) |

5. **Grand total** block at the bottom (or on a Summary tab): each system's Package sell by reference, then the sum. Alternates are listed below the total and kept out of it.

## 4. Decisions needed

| # | Decision | Options | Recommendation |
| --- | --- | --- | --- |
| D1 | How labor is priced | (a) Sell rate is the input ($100 to $125) and cost is a placeholder: the meeting's way. (b) Cost × markup, the app's current way | **Decided 2026-12-17 (Jeff): (a), sell rate per hour.** Cost stays visible as a placeholder. This is an app change, not just an export change: Configure labor gets a sell-rate box, or the sheet stops matching the app. The smaller questions it raises are D1a to D1e below |
| D2 | Default labor sell rate | $125 / $100 / per discipline | $125 default, set per system on Inputs. AV bids stay at $100 (S2 09:04) |
| D3 | What is taxed | Today: equipment, freight, and the equipment share of the 2% and the rounding are taxed; labor and the 5% are not (§2.7) | Ask the accountant, or check the tax calculator Jena uses (S2 47:34). Treat both ACCTs halves the same way, whichever way that is. Until then keep today's rule but show the base, so the question is visible on every bid |
| D4 | Hotel per person or per 2-person room | Meeting says per person; app says per room | **Decided 2026-12-18 (Jeff): per person per night.** Built as #392, D1379; existing drafts re-priced once by `npm run labor-hotel:reprice` (#393, D1380). The $140 rate default was a room rate and may need raising |
| D5 | Overnight threshold | 1 hr (Mainstage, S2 27:17) or 1.5 hr (Jason, 26:01) | 1 hr default as an input, with the per-system Overnight override |
| D6 | Combined labor row | Drop (Jena, 36:44) or keep (Isaac, 39:07) | Keep, grey and labelled info only, and make it include shop and engineering and drive time so it finally ties out |
| D7 | Drive time | Add now, or later with tracked hours | Add now as a line with its own input. It is the gap Isaac called out, and leaving it out is how Bridge Church happened |
| D8 | Unit-sell rounding | Hand overrides vs a "round to" input | The input (§2.10) |
| D9 | Labor cost placeholder value | $54 (old Mainstage rigger), ~$80 / $97 (backed out of $125), Jason's ~$48 max pay (S2 19:51) | Use the current Estimating Rules rates and mark them Placeholder until the union-house call (S2 15:56) |

### What D1 (sell rate per hour) leaves to decide

Today `computeLabor` (S4) adds up crew, overtime, PM, drafting, travel and lift **cost** and marks the whole total up by one labor markup. Once labor is sold by the hour, each of those pieces needs its own rule:

| # | Question | Options | Recommendation |
| --- | --- | --- | --- |
| D1a | Does supervisor time sell at the same rate as installer time? | One rate for every hour on site / a separate supervisor sell rate | **One rate.** Isaac: "it's just a guy on site, and that guy could be any guy" (S2 20:16). Supervisor vs installer stays a cost-side split only |
| D1b | Overtime | Sell rate × 1.5 / its own rate / not sold | **× 1.5**, with the factor on Inputs. Jeff doesn't estimate overtime unless a job goes badly (S2 19:06), so it rarely shows |
| D1c | PM, drafting and drive-time hours | Same sell rate / their own rates | **Same sell rate** for drive time. PM and drafting get **their own sell rate**, defaulting to the labor rate, so shop and engineering can be refined later as Jeff wants (S2 23:19) |
| D1d | Travel and lift (mileage, hotel, per diem, lift rental) | Marked up (today they ride in the labor markup) / at cost / their own markup % | **Their own markup %, default 0%** (pass-through like freight). With labor no longer marked up, travel needs its own rule or it silently drops to cost |
| D1e | Estimates already in the system | Re-price everything / keep cost × markup until revised | **Keep each saved labor draft on cost × markup until someone edits it**, then switch it to the sell rate. A sent estimate must never change price on its own, the same way a sent estimate keeps its tax and bond percentages until it is revised (S6) |

Where the rate comes from: a **labor sell rate per discipline** in Estimating Rules → Install labor (Rigging, Lighting, Audio / Video, Other), defaulting to $125 and $100 for Audio / Video (D2). Each labor draft carries its own copy, editable per system, so a competitive bid can drop to $100 without touching the defaults.

What happens to the 5% ACCTs: the package bonus works out to 5% of line sell (§2.6), so it still follows the hours × rate. The **System markup** row, though, is only as good as the labor cost. While cost is a placeholder, the sheet should label labor markup "placeholder cost" rather than present it as earned margin.

## 5. Phasing

1. **Export only, no pricing change.** Split supervisor, installer and overtime rows (§2.3). Add the Inputs tab, seeded from the estimate and Estimating Rules. Turn ACCTs, freight, rounding, tax base and tax into formulas (§2.6 to §2.9). Add the App vs Difference cells (§2.11) and the markup-drift highlight (§2.12). The sheet matches the app to the cent on export. This fixes every est-1109 problem in the brief.
2. **App changes from the decisions.** A labor sell rate in Configure labor (D1), a drive-time line (D7), the hotel rule (D4), the overnight threshold (D5), unit-sell rounding (D8). The export follows each one.
3. **Later (brief, "not in this version").** Labor categories with their own cost and sell rate, and real costs from tracked project hours.

### Phase 1 as built (2026-12-17, #388, DECISIONS D1375)

Built on branch `claude/jolly-newton-4f9ypp`. Checked by the harness (`scripts/test-review-and-spec.ts`, `scripts/test-estimate-tax-bond.ts`) and by a LibreOffice recalculation of a three-system fixture: 148 formula cells, 0 mismatches. That fixture's package sells and grand total (74,647.62) equal the app's.

Where it differs from §3's proposed layout:

- **No Default column or Status column.** Each system has its own column, seeded with its own values. "Placeholder cost" is written in the "Where it comes from" text for the crew, PM and drafting rates. A Default column only pays off once the rates are per system, which is a Phase 2 question.
- **Crew and travel quantities are not inputs.** Hours, miles, room-nights and person-days come from the estimate as row quantities on Review; edit Qty there. Only the rates are on Inputs (one value each, for every system). Making crew size, days and miles inputs means rebuilding computeMob in formulas. That belongs with D1's labor sell rate in Phase 2.
- **Labor Unit Sell is still the app's figure**, not rate × (1 + markup). Labor is cost × one markup, and the cost-share split can leave a cent on a row. D1 replaces this with a sell rate per hour.
- **Unit-sell rounding (D8) is not in.** The app does not round unit sell.
- **No freight on labor** (#389, 2026-12-18): labor rows read Freight? N on the sheet. The app follows the same rule.
- **Amber fallback.** A closing formula that would miss the app's figure shows the app's figure in amber, with a note giving the formula's result. On a normal estimate none fire. They fire for hand-typed bonus lines, project discounts, and money that sits on no row.

§6's checks still need the real est-1109 export and the live Estimating Rules values. Neither is in this repository.

## 6. Check before building

- Run §2.7's checks on the est-1109 export: does the equipment share of Controls' 2% + rounding come to $2,090.36, and does the 5% plus the labor share of the 2% and rounding come to about $6,182?
- Read the live Estimating Rules → Install labor values for mileage, hotel, per diem and the labor rates, and compare them with §2.5.
- Find one line at 41% in est-1109 and trace why (§2.12).
