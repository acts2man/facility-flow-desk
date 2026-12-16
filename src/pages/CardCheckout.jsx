import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/use-toast";
import { splitCards, canCheckIn, receiptProblem, explainCheckoutError, cardDisplayLabel } from "@/lib/cardCheckout";
import { fetchCards, fetchLlcNames, fetchCheckouts, fetchUserNames, startCheckout, returnCard, receiptUrl } from "@/lib/cardCheckoutApi";

const when = (ts) => (ts ? new Date(ts.endsWith("Z") || /[+-]\d\d:?\d\d$/.test(ts) ? ts : ts + "Z").toLocaleString("en-US", { timeZone: "America/Los_Angeles" }) : "");

export default function CardCheckout() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [outCard, setOutCard] = useState(null);
  const [purpose, setPurpose] = useState("");
  const [inRow, setInRow] = useState(null);
  const [files, setFiles] = useState([]);

  const { data: cards = [] } = useQuery({ queryKey: ["card-checkout", "cards"], queryFn: fetchCards });
  const { data: llcNames = {} } = useQuery({ queryKey: ["card-checkout", "llc-names"], queryFn: fetchLlcNames });
  const cardLabel = (c) => cardDisplayLabel(c, llcNames);
  const { data: checkouts = [] } = useQuery({ queryKey: ["card-checkout", "log"], queryFn: fetchCheckouts });
  const ids = checkouts.flatMap((c) => [c.checked_out_by, c.checked_in_by]);
  const { data: names = {} } = useQuery({
    queryKey: ["card-checkout", "names", [...new Set(ids.filter(Boolean))].sort().join(",")],
    queryFn: () => fetchUserNames(ids),
    enabled: ids.length > 0,
  });

  const { onHand, checkedOut } = splitCards(cards, checkouts);
  const cardById = Object.fromEntries(cards.map((c) => [c.id, c]));
  const history = checkouts.filter((c) => c.checked_in_at);

  const refresh = () => qc.invalidateQueries({ queryKey: ["card-checkout"] });
  const fail = (err) => toast({ title: explainCheckoutError(err), variant: "destructive" });

  const checkOut = useMutation({
    mutationFn: () => startCheckout(outCard.id, purpose),
    onSuccess: () => { setOutCard(null); setPurpose(""); refresh(); toast({ title: "Card checked out." }); },
    onError: fail,
  });
  const checkIn = useMutation({
    mutationFn: () => returnCard(inRow.checkout.id, files),
    onSuccess: () => { setInRow(null); setFiles([]); refresh(); toast({ title: "Card checked in." }); },
    onError: fail,
  });

  const openReceipt = async (path) => {
    try { window.open(await receiptUrl(path), "_blank", "noopener"); } catch (e) { fail(e); }
  };
  const problem = files.map(receiptProblem).find(Boolean);

  return (
    <div className="space-y-6 p-4">
      <PageHeader title="Card Checkout" subtitle="Which company cards are on hand, who has the rest, and the receipts when they come back." />

      <Card>
        <CardHeader><CardTitle>On hand ({onHand.length})</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          {onHand.length === 0 && <p className="text-sm text-muted-foreground">No active cards are on hand.</p>}
          {onHand.map((c) => (
            <div key={c.id} className="flex items-center justify-between border rounded p-2">
              <span>{cardLabel(c)}</span>
              <Button size="sm" onClick={() => setOutCard(c)}>Check out</Button>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Checked out ({checkedOut.length})</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          {checkedOut.length === 0 && <p className="text-sm text-muted-foreground">No cards are checked out.</p>}
          {checkedOut.map(({ card, checkout }) => (
            <div key={checkout.id} className="flex items-center justify-between border rounded p-2 gap-2">
              <div>
                <div className="font-medium">{cardLabel(card)}</div>
                <div className="text-sm text-muted-foreground">
                  {names[checkout.checked_out_by] || "…"} · {when(checkout.checked_out_at)} · {checkout.purpose}
                </div>
              </div>
              <Button size="sm" variant="outline" onClick={() => setInRow({ card, checkout })}>Check in</Button>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>History</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          {history.length === 0 && <p className="text-sm text-muted-foreground">Nothing checked in yet.</p>}
          {history.map((h) => (
            <div key={h.id} className="border rounded p-2 text-sm">
              <div className="font-medium">{cardById[h.card_id] ? cardLabel(cardById[h.card_id]) : "Card"} <Badge variant="secondary">returned</Badge></div>
              <div className="text-muted-foreground">
                Out: {names[h.checked_out_by] || "…"}, {when(h.checked_out_at)} · In: {names[h.checked_in_by] || "…"}, {when(h.checked_in_at)} · {h.purpose}
              </div>
              <div className="flex gap-2 flex-wrap mt-1">
                {(h.receipt_paths || []).map((p, i) => (
                  <Button key={p} size="sm" variant="link" className="h-auto p-0" onClick={() => openReceipt(p)}>Receipt {i + 1}</Button>
                ))}
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      <Dialog open={!!outCard} onOpenChange={(o) => { if (!o) { setOutCard(null); setPurpose(""); } }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Check out {outCard ? cardLabel(outCard) : ""}</DialogTitle></DialogHeader>
          <Label htmlFor="co-purpose">What is the card for?</Label>
          <Input id="co-purpose" value={purpose} onChange={(e) => setPurpose(e.target.value)} />
          <DialogFooter>
            <Button disabled={!purpose.trim() || checkOut.isPending} onClick={() => checkOut.mutate()}>Check out</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!inRow} onOpenChange={(o) => { if (!o) { setInRow(null); setFiles([]); } }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Check in {inRow ? cardLabel(inRow.card) : ""}</DialogTitle></DialogHeader>
          <Label htmlFor="ci-files">Receipt (photo or PDF, at least one)</Label>
          <Input id="ci-files" type="file" multiple accept="image/png,image/jpeg,image/webp,application/pdf"
                 onChange={(e) => setFiles(Array.from(e.target.files || []))} />
          {problem && <p className="text-sm text-red-600">{problem}</p>}
          <DialogFooter>
            <Button disabled={!canCheckIn(files) || checkIn.isPending} onClick={() => checkIn.mutate()}>Check in</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
