import React, { useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { checkMemoLine } from "@/lib/adminCertificates";

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older browsers / blocked clipboard: fall back to a hidden textarea.
    const el = document.createElement("textarea");
    el.value = text;
    el.style.position = "fixed";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    document.body.removeChild(el);
    return ok;
  }
}

/** The check memo line for one certificate, with a copy button. The payee name on the check is the LEGAL name. */
export default function CheckMemo({ person, certificate }) {
  const [copied, setCopied] = useState(false);
  const memo = checkMemoLine(certificate.cert_number, person.dob);
  const copy = async () => {
    if (!memo.text) return;
    if (await copyText(memo.text)) { setCopied(true); setTimeout(() => setCopied(false), 2000); }
  };
  return (
    <div className="rounded-md border bg-muted/30 p-3" data-testid="check-memo">
      <div className="text-xs text-muted-foreground mb-1">Check memo line · legal name: {person.legal_name}</div>
      {memo.text ? (
        <div className="flex items-center gap-3">
          <code className="text-sm font-mono">{memo.text}</code>
          <Button size="sm" variant="outline" className="gap-1.5" onClick={copy} aria-label="Copy memo line">
            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}{copied ? "Copied" : "Copy"}
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">Add the {memo.missing.join(" and ")} to build the memo line.</p>
      )}
    </div>
  );
}
