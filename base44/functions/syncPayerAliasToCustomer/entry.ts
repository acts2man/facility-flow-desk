import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

const PAYER_TYPE_MAP = {
  government: "medi_cal",
  insurance:  "insurance",
  private:    "private_pay",
  other:      "other",
};

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const payload = await req.json();

    const alias = payload?.data;
    if (!alias?.alias || !alias?.canonical) {
      return Response.json({ skipped: true, reason: "Missing alias or canonical" });
    }

    // Check if a customer already exists for this canonical key
    const existing = await base44.asServiceRole.entities.AccountingCustomer.filter({
      canonical_key: alias.canonical,
    });

    if (existing && existing.length > 0) {
      return Response.json({ skipped: true, reason: "Customer already exists", canonical: alias.canonical });
    }

    const payer_type = PAYER_TYPE_MAP[alias.category] || "other";

    await base44.asServiceRole.entities.AccountingCustomer.create({
      name: alias.alias,
      canonical_key: alias.canonical,
      payer_type,
      is_active: true,
    });

    return Response.json({ success: true, created: alias.alias });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});