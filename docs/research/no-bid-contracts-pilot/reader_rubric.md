# Reader rubric: no-bid and emergency contracts

Each item is one local-government agenda item: `### <k> | <route guess> | <government> | <date>`, then the
item's official record text (title, action text, description) exactly as the government published it.
The route guess comes from keywords and is often wrong. Read every item.

## Keep (keep = true) only when the record itself shows the body (or an official it authorizes)

awarding, approving, ratifying, renewing, extending or increasing a specific contract or purchase with
a vendor, AND the record states one of these routes:

- `sole_source`: sole source / single source / proprietary / only available or authorized provider.
- `emergency`: an emergency purchase, procurement, contract or repair, a ratification of one, or an
  emergency finding that authorizes specific work without bids. NOT: a contract competitively awarded
  for "emergency repair services", "emergency medical", "emergency management", an ordinance merely
  "declaring an emergency" (Ohio/Washington-style effective-date clause), emergency shelter/rental aid.
- `bid_waiver`: the record waives, exempts from, dispenses with, or makes an exception to bidding /
  quotes / RFP / procurement rules for this contract; or calls it non-competitive / no-bid /
  "suspension of competition" / exempt from procurement.
- `cooperative`: buys through a contract another agency competed (cooperative or purchasing program,
  piggyback, state contract, GSA, Sourcewell, OMNIA, BuyBoard, HGAC, TIPS, NASPO, NCPA, ...).
- `change_order`: a change order or amendment that adds money to an existing vendor contract (the
  25% size test is already computed; just confirm it is an increase to a vendor contract).

If several routes apply, choose the one the record gives as the reason competition was not used
(e.g. "sole source purchase via Sourcewell" -> sole_source). Correct the route guess when wrong.

Drop (keep = false, give a short `why`): not a purchase or contract (grants received, budget
transfers, appointments, plans, policies, ordinances changing procurement rules in general, bonds,
tax credits); advertising for bids or awarding to the lowest bidder after competition; route words that
refer to something else; agreements with another government for services (not a purchase through a
cooperative contract); a contract decreased; a policy that only sets thresholds. If a policy or
ordinance changes the procurement rules themselves (e.g. raises a no-bid threshold), drop with
why = "rule_change" so we can count them.

## Fields (copy EXACT substrings from the item text, character for character; "" when not stated)

- `vendor`: the contractor / supplier as written (company or organization). If the vendor is a
  private individual (a person, not a business or agency), write `[individual]` and nothing else.
  Several vendors: the first one as written.
- `amount`: the dollar figure for this action as written, e.g. `$1,234,567.00` (the purchase, the
  contract, or the increase for a change order). Copy only the figure. "" if none.
- `justification`: an exact excerpt (max 250 characters) of the record's own stated reason for not
  competing (e.g. "the only authorized distributor", "to restore water service", "compatible with
  existing equipment", "Pursuant to Section 3(a)(xxi) of the ... Procurement Policy"). "" when the
  record gives no reason beyond the route label itself.
- `subject`: your own plain words, max 10 words: what was bought.

Never invent or tidy text in vendor, amount or justification: a script checks each appears word for
word in the item text. Do not add names of private people anywhere.

## Output

Write a JSON array to the output file, one object per item, in item order, for EVERY item:
`{"k": 12, "keep": true, "route": "sole_source", "vendor": "...", "amount": "...", "justification": "...", "subject": "...", "why": ""}`
For dropped items vendor/amount/justification/subject may be "". Do not skip items.
