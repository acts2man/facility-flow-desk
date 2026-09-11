import React, { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import PageHeader from "@/components/PageHeader";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/use-toast";
import { Plus, Pencil, Trash2, AlertCircle, ChevronDown, ChevronUp } from "lucide-react";
import { llcShortName } from "@/lib/llcLabel";

export default function CardholdersManagement() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [selectedLlcForModal, setSelectedLlcForModal] = useState("");
  const [showCardModal, setShowCardModal] = useState(false);
  const [editingCardId, setEditingCardId] = useState(null);
  const [showContactModal, setShowContactModal] = useState(false);
  const [editingContactId, setEditingContactId] = useState(null);
  const [expandedCards, setExpandedCards] = useState({});
  const [selectedCardForContact, setSelectedCardForContact] = useState(null);

  // Fetch all LLCs
  const { data: llcs = [] } = useQuery({
    queryKey: ["llcs"],
    queryFn: () => base44.entities.LLC.list(),
  });

  // Fetch all cardholders
  const { data: allCardholders = [] } = useQuery({
    queryKey: ["cardholders"],
    queryFn: () => base44.entities.CardHolder.list(),
  });

  // Fetch all contacts
  const { data: allContacts = [] } = useQuery({
    queryKey: ["cardholder-contacts"],
    queryFn: () => base44.entities.CardHolderContact.list(),
  });

  // Fetch all facilities
  const { data: allFacilities = [] } = useQuery({
    queryKey: ["facilities"],
    queryFn: () => base44.entities.Facility.list(),
  });

  // Group cardholders by LLC, sorted alphabetically by the displayed name (DBA
  // when present, else legal) so the order matches the card titles.
  const cardholdersByLlc = [...llcs].sort((a, b) => llcShortName(a).localeCompare(llcShortName(b))).map(llc => ({
    llc,
    // CLAUDE.md §3 rule 3: records store the canonical custom llc_id (e.g.
    // "LLC-0001"); fall back to entity id for legacy records with null
    // canonical codes that haven't been migrated yet.
    cardholders: allCardholders.filter(ch => ch.llc_id === (llc.llc_id || llc.id))
  }));

  // Total cards across every LLC group — sums the same per-group lists shown
  // below, so it stays accurate as cards are added or removed.
  const totalCards = cardholdersByLlc.reduce((sum, g) => sum + g.cardholders.length, 0);

  // Card form state
  const [cardFormData, setCardFormData] = useState({
    card_last_four: "",
    card_nickname: "",
    facility_ids: [],
    active: true,
    notes: "",
  });

  // Contact form state
  const [contactFormData, setContactFormData] = useState({
    name: "",
    email: "",
    phone: "",
    notification_email: true,
    notification_sms: false,
  });

  const resetCardForm = () => {
    setCardFormData({
      card_last_four: "",
      card_nickname: "",
      facility_ids: [],
      active: true,
      notes: "",
    });
    setEditingCardId(null);
  };

  const resetContactForm = () => {
    setContactFormData({
      name: "",
      email: "",
      phone: "",
      notification_email: true,
      notification_sms: false,
    });
    setEditingContactId(null);
  };

  const saveCardMutation = useMutation({
    mutationFn: async () => {
      if (!cardFormData.card_last_four) {
        throw new Error("Card last 4 is required");
      }

      const payload = {
        llc_id: selectedLlcForModal,
        card_last_four: cardFormData.card_last_four,
        card_nickname: cardFormData.card_nickname || null,
        facility_ids: cardFormData.facility_ids.length > 0 ? cardFormData.facility_ids : [],
        active: cardFormData.active,
        notes: cardFormData.notes || null,
      };

      if (editingCardId) {
        await base44.entities.CardHolder.update(editingCardId, payload);
      } else {
        await base44.entities.CardHolder.create(payload);
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["cardholders"] });
      toast({ title: editingCardId ? "Updated" : "Created", description: "Card saved" });
      setShowCardModal(false);
      resetCardForm();
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const saveContactMutation = useMutation({
    mutationFn: async () => {
      if (!contactFormData.name || !contactFormData.email) {
        throw new Error("Name and email are required");
      }

      const payload = {
        cardholder_id: selectedCardForContact,
        name: contactFormData.name,
        email: contactFormData.email,
        phone: contactFormData.phone || null,
        notification_email: contactFormData.notification_email,
        notification_sms: contactFormData.notification_sms,
        active: true,
      };

      if (editingContactId) {
        await base44.entities.CardHolderContact.update(editingContactId, payload);
      } else {
        await base44.entities.CardHolderContact.create(payload);
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["cardholder-contacts"] });
      toast({ title: editingContactId ? "Updated" : "Created", description: "Contact saved" });
      setShowContactModal(false);
      resetContactForm();
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const deactivateCardMutation = useMutation({
    mutationFn: async (id) => {
      await base44.entities.CardHolder.update(id, { active: false });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["cardholders"] });
      toast({ title: "Deactivated" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const deleteCardMutation = useMutation({
    mutationFn: async (id) => {
      await base44.entities.CardHolder.delete(id);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["cardholders"] });
      toast({ title: "Deleted" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const deleteContactMutation = useMutation({
    mutationFn: async (id) => {
      await base44.entities.CardHolderContact.delete(id);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["cardholder-contacts"] });
      toast({ title: "Contact removed" });
    },
    onError: (err) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  const handleEditCard = (card) => {
    setSelectedLlcForModal(card.llc_id);
    setCardFormData({
      card_last_four: card.card_last_four,
      card_nickname: card.card_nickname || "",
      facility_ids: card.facility_ids || [],
      active: card.active !== false,
      notes: card.notes || "",
    });
    setEditingCardId(card.id);
    setShowCardModal(true);
  };

  const handleAddCard = (llcId) => {
    setSelectedLlcForModal(llcId);
    resetCardForm();
    setShowCardModal(true);
  };

  const handleEditContact = (contact) => {
    setContactFormData({
      name: contact.name,
      email: contact.email,
      phone: contact.phone || "",
      notification_email: contact.notification_email !== false,
      notification_sms: contact.notification_sms !== false,
    });
    setSelectedCardForContact(contact.cardholder_id);
    setEditingContactId(contact.id);
    setShowContactModal(true);
  };

  const handleAddContact = (cardId) => {
    setSelectedCardForContact(cardId);
    resetContactForm();
    setShowContactModal(true);
  };

  const toggleCardExpanded = (cardId) => {
    setExpandedCards(prev => ({ ...prev, [cardId]: !prev[cardId] }));
  };

  const getFacilityNames = (facilityIds) => {
    return facilityIds
      .map(id => allFacilities.find(f => f.id === id)?.name)
      .filter(Boolean)
      .join(", ");
  };

  const getCardContacts = (cardId) => {
    return allContacts.filter(c => c.cardholder_id === cardId);
  };

  return (
    <>
      <PageHeader
        title={`Card Holders · ${totalCards} total`}
        description="Manage corporate cards and their notification contacts"
      />

      <Alert className="mb-6 bg-blue-50 border-blue-200">
        <AlertDescription className="text-blue-800">
          Each card can have multiple contacts. When a matching transaction is imported, all active contacts are notified.
        </AlertDescription>
      </Alert>

      {/* Grouped by LLC */}
      <div className="space-y-6">
        {cardholdersByLlc.map(group => (
          <Card key={group.llc.id}>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>{llcShortName(group.llc)} ({group.cardholders.length})</CardTitle>
              <Button
                onClick={() => handleAddCard(group.llc.llc_id || group.llc.id)}
                size="sm"
                className="gap-2"
              >
                <Plus className="w-4 h-4" />
                Add Card
              </Button>
            </CardHeader>
            <CardContent>
              <div className="space-y-2">
                {group.cardholders.map(card => {
                  const isExpanded = expandedCards[card.id];
                  const contacts = getCardContacts(card.id);

                  return (
                    <div key={card.id} className="border rounded-lg overflow-hidden">
                      {/* Card Row */}
                      <div className={`p-4 border-b cursor-pointer transition-colors ${!card.active ? "opacity-50 bg-muted/20" : "hover:bg-muted/30"}`}
                        onClick={() => toggleCardExpanded(card.id)}>
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-3 flex-1">
                            <ChevronDown className={`w-4 h-4 text-muted-foreground transition-transform ${isExpanded ? "rotate-180" : ""}`} />
                            <div className="flex-1">
                              <h4 className="font-semibold">{card.card_nickname || `Card ending in ${card.card_last_four}`}</h4>
                              <p className="text-xs text-muted-foreground">
                                Card ending in {card.card_last_four} · {contacts.length} contact{contacts.length !== 1 ? 's' : ''}
                              </p>
                              {card.facility_ids?.length > 0 && (
                                <p className="text-xs text-muted-foreground mt-1">Facilities: {getFacilityNames(card.facility_ids)}</p>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            {!card.active && <Badge className="bg-gray-100 text-gray-800">Inactive</Badge>}
                            <div onClick={e => e.stopPropagation()} className="flex gap-1">
                              <Button variant="outline" size="sm" onClick={() => handleEditCard(card)} className="gap-1.5">
                                <Pencil className="w-3.5 h-3.5" />Edit
                              </Button>
                              {card.active ? (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => deactivateCardMutation.mutate(card.id)}
                                  disabled={deactivateCardMutation.isPending}
                                  className="text-amber-600 hover:text-amber-700"
                                >
                                  Deactivate
                                </Button>
                              ) : (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => base44.entities.CardHolder.update(card.id, { active: true }).then(() => qc.invalidateQueries({ queryKey: ["cardholders"] }))}
                                  className="text-green-600 hover:text-green-700"
                                >
                                  Reactivate
                                </Button>
                              )}
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => deleteCardMutation.mutate(card.id)}
                                disabled={deleteCardMutation.isPending}
                                className="text-red-600 hover:text-red-700"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </Button>
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* Expanded Contacts Section */}
                      {isExpanded && (
                        <div className="bg-muted/20 p-4 space-y-3">
                          <div className="flex items-center justify-between">
                            <h5 className="font-medium text-sm">Contacts ({contacts.length})</h5>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => handleAddContact(card.id)}
                              className="gap-1.5 text-xs"
                            >
                              <Plus className="w-3 h-3" />
                              Add Contact
                            </Button>
                          </div>

                          {contacts.length === 0 ? (
                            <p className="text-xs text-muted-foreground py-2">No contacts yet</p>
                          ) : (
                            <div className="space-y-2">
                              {contacts.map(contact => (
                                <div key={contact.id} className="bg-card border rounded p-3 flex items-center justify-between">
                                  <div className="flex-1 min-w-0">
                                    <p className="font-medium text-sm">{contact.name}</p>
                                    <p className="text-xs text-muted-foreground">{contact.email}</p>
                                    {contact.phone && (
                                      <p className="text-xs text-muted-foreground">{contact.phone}</p>
                                    )}
                                    <div className="flex gap-1.5 mt-2">
                                      {contact.notification_email && (
                                        <Badge variant="outline" className="text-xs">Email 📧</Badge>
                                      )}
                                      {contact.notification_sms && (
                                        <Badge variant="outline" className="text-xs">SMS 📱</Badge>
                                      )}
                                      {!contact.active && (
                                        <Badge className="bg-gray-100 text-gray-800 text-xs">Inactive</Badge>
                                      )}
                                    </div>
                                  </div>
                                  <div className="flex gap-1 ml-2 shrink-0">
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      onClick={() => handleEditContact(contact)}
                                      className="gap-1"
                                    >
                                      <Pencil className="w-3 h-3" />
                                    </Button>
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      onClick={() => deleteContactMutation.mutate(contact.id)}
                                      disabled={deleteContactMutation.isPending}
                                      className="text-red-600 hover:text-red-700"
                                    >
                                      <Trash2 className="w-3 h-3" />
                                    </Button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>
        ))}

        {allCardholders.length === 0 && (
          <Card>
            <CardContent className="py-12 text-center">
              <AlertCircle className="w-8 h-8 mx-auto mb-2 opacity-30" />
              <p className="text-muted-foreground">No cards yet. Create one from any LLC section above.</p>
            </CardContent>
          </Card>
        )}
      </div>

      {/* Card Modal */}
      <Dialog open={showCardModal} onOpenChange={setShowCardModal}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{editingCardId ? "Edit" : "Add"} Card</DialogTitle>
          </DialogHeader>

          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label>Card Last 4 Digits *</Label>
                <Input
                  value={cardFormData.card_last_four}
                  onChange={e => setCardFormData({ ...cardFormData, card_last_four: e.target.value.slice(-4) })}
                  placeholder="1234"
                  maxLength="4"
                  className="mt-1"
                />
              </div>
              <div>
                <Label>Card Nickname</Label>
                <Input
                  value={cardFormData.card_nickname}
                  onChange={e => setCardFormData({ ...cardFormData, card_nickname: e.target.value })}
                  placeholder="Ops Card"
                  className="mt-1"
                />
              </div>
            </div>

            <div>
              <Label>Facilities Using This Card</Label>
              <div className="mt-2 space-y-2">
                {allFacilities.filter(f => {
                  // PR #53 made selectedLlcForModal hold the canonical custom code
                  // (e.g. "LLC-0001") rather than the LLC entity id. Match by
                  // canonical-or-entity-id on both sides of the comparison so
                  // legacy records (Facility.llc_id may still be entity id until
                  // the canonicalization wipe-and-rebuild completes) keep filtering
                  // correctly.
                  const llc = llcs.find(l => (l.llc_id || l.id) === selectedLlcForModal);
                  return llc && (f.llc_id === llc.llc_id || f.llc_id === llc.id);
                }).map(f => (
                  <label key={f.id} className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={cardFormData.facility_ids.includes(f.id)}
                      onChange={e => {
                        if (e.target.checked) {
                          setCardFormData({ ...cardFormData, facility_ids: [...cardFormData.facility_ids, f.id] });
                        } else {
                          setCardFormData({ ...cardFormData, facility_ids: cardFormData.facility_ids.filter(id => id !== f.id) });
                        }
                      }}
                      className="w-4 h-4 rounded"
                    />
                    <span className="text-sm">{f.name}</span>
                  </label>
                ))}
              </div>
            </div>

            <div>
              <Label>Notes</Label>
              <textarea
                value={cardFormData.notes}
                onChange={e => setCardFormData({ ...cardFormData, notes: e.target.value })}
                placeholder="Optional notes..."
                className="w-full h-16 border rounded-md p-2 text-sm mt-1"
              />
            </div>

            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={cardFormData.active}
                onChange={e => setCardFormData({ ...cardFormData, active: e.target.checked })}
                className="w-4 h-4 rounded"
              />
              <span className="text-sm">Active</span>
            </label>

            <DialogFooter>
              <Button variant="outline" onClick={() => setShowCardModal(false)}>Cancel</Button>
              <Button onClick={() => saveCardMutation.mutate()} disabled={saveCardMutation.isPending}>
                {editingCardId ? "Update" : "Create"}
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>

      {/* Contact Modal */}
      <Dialog open={showContactModal} onOpenChange={setShowContactModal}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{editingContactId ? "Edit" : "Add"} Contact</DialogTitle>
          </DialogHeader>

          <div className="space-y-4">
            <div>
              <Label>Name *</Label>
              <Input
                value={contactFormData.name}
                onChange={e => setContactFormData({ ...contactFormData, name: e.target.value })}
                placeholder="John Doe"
                className="mt-1"
              />
            </div>

            <div>
              <Label>Email *</Label>
              <Input
                type="email"
                value={contactFormData.email}
                onChange={e => setContactFormData({ ...contactFormData, email: e.target.value })}
                placeholder="john@example.com"
                className="mt-1"
              />
            </div>

            <div>
              <Label>Phone</Label>
              <Input
                value={contactFormData.phone}
                onChange={e => setContactFormData({ ...contactFormData, phone: e.target.value })}
                placeholder="+1 (555) 123-4567"
                className="mt-1"
              />
            </div>

            <div className="space-y-2">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={contactFormData.notification_email}
                  onChange={e => setContactFormData({ ...contactFormData, notification_email: e.target.checked })}
                  className="w-4 h-4 rounded"
                />
                <span className="text-sm">Send receipt requests via email</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={contactFormData.notification_sms}
                  onChange={e => setContactFormData({ ...contactFormData, notification_sms: e.target.checked })}
                  className="w-4 h-4 rounded"
                />
                <span className="text-sm">Send receipt requests via SMS</span>
              </label>
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={() => setShowContactModal(false)}>Cancel</Button>
              <Button onClick={() => saveContactMutation.mutate()} disabled={saveContactMutation.isPending}>
                {editingContactId ? "Update" : "Create"}
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}