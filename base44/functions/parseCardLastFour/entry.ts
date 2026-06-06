import { createClientFromRequest } from 'npm:@base44/sdk@0.8.25';

/**
 * Extracts a 4-digit card number from a bank transaction description
 * and writes it to card_last_four. If no match, fires a SystemAlert.
 * 
 * Triggered by entity automation on BankTransaction create.
 */

function extractCardLastFour(description) {
  if (!description) return null;

  const text = description.toLowerCase();

  // Pattern 1: "card ending in XXXX" or "card ending XXXX"
  let match = text.match(/card\s+ending\s+(?:in\s+)?(\d{4})/);
  if (match) return match[1];

  // Pattern 2: "card XXXX" (card followed by exactly 4 digits)
  match = text.match(/card\s+(\d{4})(?!\d)/);
  if (match) return match[1];

  // Pattern 3: "purchase XXXX"
  match = text.match(/purchase\s+(\d{4})(?!\d)/);
  if (match) return match[1];

  // Pattern 4: "x XXXX" or "xx XXXX" (masked card prefix) — common in bank feeds like "x-1234" or "xxxx1234"
  match = text.match(/x+[- ]?(\d{4})(?!\d)/);
  if (match) return match[1];

  // Pattern 5: 4 digits preceded by space/delimiter near the end of the string (last occurrence)
  const allMatches = [...text.matchAll(/(?:^|[\s\-\/\*#:,])(\d{4})(?!\d)/g)];
  if (allMatches.length > 0) {
    return allMatches[allMatches.length - 1][1];
  }

  return null;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);

    const body = await req.json();
    const entityId = body?.event?.entity_id;
    const txData = body?.data;

    if (!entityId) {
      return Response.json({ error: 'Missing entity_id' }, { status: 400 });
    }

    // Use data from payload if available, otherwise fetch
    const tx = txData || await base44.asServiceRole.entities.BankTransaction.get(entityId);

    if (!tx) {
      return Response.json({ error: 'Transaction not found' }, { status: 404 });
    }

    // Skip if already has a card_last_four
    if (tx.card_last_four) {
      console.log(`Transaction ${entityId} already has card_last_four=${tx.card_last_four}, skipping`);
      return Response.json({ skipped: true });
    }

    // Skip non-outflow transactions. Only card purchases (outflows, amount < 0)
    // can carry a card_last_four. Inbound deposits (amount >= 0) — MOBILE
    // DEPOSIT, DEPOSITED OR CASHED CHECK, ACH credit, transfer-in — never have
    // a card. Running the regex extraction and the "card unidentified"
    // SystemAlert on every deposit was producing alert spam.
    if (typeof tx.amount !== 'number' || tx.amount >= 0) {
      console.log(
        `Transaction ${entityId} is not an outflow (amount=${tx.amount}), skipping card extraction`,
      );
      return Response.json({ skipped: true, reason: 'not_outflow' });
    }

    const extracted = extractCardLastFour(tx.description);
    console.log(`Transaction ${entityId}: description="${tx.description}", extracted="${extracted}"`);

    if (extracted) {
      await base44.asServiceRole.entities.BankTransaction.update(entityId, {
        card_last_four: extracted,
      });
      console.log(`Set card_last_four=${extracted} on transaction ${entityId}`);
      return Response.json({ success: true, card_last_four: extracted });
    } else {
      // Fire a SystemAlert for accounting manager to manually assign
      await base44.asServiceRole.entities.SystemAlert.create({
        alert_domain: 'data_integrity',
        alert_type: 'card_unidentified',
        severity: 'warning',
        triggered_at: new Date().toISOString(),
        title: 'Transaction card could not be identified — please assign manually',
        description: `Vendor: ${tx.vendor_name || tx.description || 'Unknown'}, Amount: $${tx.amount}, Date: ${tx.transaction_date}`,
        action_url: '/expense-coding',
        context_key: `card_unidentified_${entityId}`,
        llc_id: tx.llc_id || null,
        facility_id: tx.facility_id || null,
      });
      console.log(`Fired SystemAlert for unidentified card on transaction ${entityId}`);
      return Response.json({ success: true, card_last_four: null, alert_fired: true });
    }
  } catch (error) {
    console.error('parseCardLastFour error:', error.message);
    return Response.json({ error: error.message }, { status: 500 });
  }
});