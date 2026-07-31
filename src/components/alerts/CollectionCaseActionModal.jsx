import React, { useState, useMemo, useEffect } from 'react';
import { base44 } from '@/api/base44Client';
import { useMutation } from '@tanstack/react-query';
import { addDays, format, parseISO } from 'date-fns';
import { AlertTriangle, AlertCircle } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/components/ui/use-toast';
import { resolveLoggedEffort } from '@/lib/collectionEffort';

const RELATIONSHIP_OPTIONS = [
  { value: 'resident', label: 'Resident' },
  { value: 'responsible_party', label: 'Responsible Party' },
  { value: 'billing_contact', label: 'Billing Contact' },
  { value: 'other', label: 'Other' },
];

const OUTCOME_OPTIONS = [
  { value: 'no_commitment', label: 'No Commitment' },
  { value: 'ptp', label: 'Promise to Pay' },
  { value: 'partial_payment', label: 'Partial Payment Agreed' },
  { value: 'disputed', label: 'Disputed' },
  { value: 'referred', label: 'Referred to Responsible Party' },
  { value: 'other', label: 'Other' },
];

const PAYMENT_METHODS = [
  { value: 'check', label: 'Check' },
  { value: 'ach', label: 'ACH' },
  { value: 'cash', label: 'Cash' },
  { value: 'card', label: 'Card' },
  { value: 'money_order', label: 'Money Order' },
];

const DELIVERY_METHODS = [
  { value: 'mailed', label: 'Mailed' },
  { value: 'hand_delivered', label: 'Hand Delivered' },
  { value: 'emailed_pdf', label: 'Emailed PDF' },
];

// This modal's Action Type + Outcome vocabularies are richer than the columns
// they're written to. logCollectionEffort ultimately inserts collection_effort,
// whose contact_method and outcome are guarded by DB check constraints — so the
// UI values must be mapped to the allowed enum before submitting. Labels and the
// modal's own control logic keep their existing values; only the submitted
// values change.
//
// contact_method ∈ phone | text | email | in_person | mail | other | system
const CONTACT_METHOD_BY_ACTION = {
  called: 'phone',
  emailed: 'email',
  sent_letter: 'mail',
  in_person: 'in_person',
  ptp_received: 'phone',      // a promise to pay is normally taken over a call
  payment_received: 'other',  // "payment received" isn't a contact channel
};

// outcome ∈ no_answer | left_voicemail | spoke_to_rp | payment_promised |
//          payment_received | disputed | refused | escalated | bad_contact | other
const OUTCOME_ENUM_BY_MODAL = {
  no_commitment: 'other',           // reached out, no promise — no exact enum
  ptp: 'payment_promised',
  partial_payment: 'payment_received',
  disputed: 'disputed',
  referred: 'other',                // "referred to responsible party" — no enum
  other: 'other',
};

export default function CollectionCaseActionModal({ open, onOpenChange, collectionCase, resident, billingContact, responsibleParty, invoiceNumber, outstandingBalance }) {
  const { toast } = useToast();
  const [actionType, setActionType] = useState(null);
  const [subType, setSubType] = useState(null);
  const [outcome, setOutcome] = useState(null);
  const [deliveryMethod, setDeliveryMethod] = useState(null);
  const [location, setLocation] = useState(null);

  // ── Form fields ─────────────────────────────────────────────────────────
  const [contactName, setContactName] = useState('');
  const [contactRelationship, setContactRelationship] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [notes, setNotes] = useState('');
  const [amountPromised, setAmountPromised] = useState('');
  const [promiseDate, setPromiseDate] = useState('');
  const [amountCollected, setAmountCollected] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('');
  const [paymentReference, setPaymentReference] = useState('');
  const [emailSubject, setEmailSubject] = useState('');
  const [sentToName, setSentToName] = useState('');
  const [sentToAddress, setSentToAddress] = useState('');
  const [disputeReason, setDisputeReason] = useState('');
  const [followUpDate, setFollowUpDate] = useState('');

  // eslint-disable-next-line no-restricted-syntax -- TODO(tz-followup): derive calendar date via todayLA() (src/lib/dateLA.js) or Postgres
  const today = new Date().toISOString().split('T')[0];
  const residentName = resident ? `${resident.first_name} ${resident.last_name}`.trim() : 'Unknown';
  const balanceFormatted = outstandingBalance ? `$${Number(outstandingBalance).toLocaleString('en-US', { minimumFractionDigits: 2 })}` : '$0.00';

  // ── Auto-calculate follow-up date based on action and outcome ───────────
  useMemo(() => {
    if (!actionType) return;

    let calculated;
    if (actionType === 'called') {
      if (subType === 'left_message') {
        calculated = format(addDays(new Date(today), 3), 'yyyy-MM-dd');
      } else if (subType === 'spoke_to_someone') {
        if (outcome === 'ptp' || outcome === 'partial_payment') {
          if (promiseDate) {
            calculated = format(addDays(parseISO(promiseDate), -1), 'yyyy-MM-dd');
          }
        } else {
          calculated = format(addDays(new Date(today), 3), 'yyyy-MM-dd');
        }
      }
    } else if (actionType === 'emailed') {
      calculated = format(addDays(new Date(today), 2), 'yyyy-MM-dd');
    } else if (actionType === 'sent_letter') {
      calculated = format(addDays(new Date(today), 7), 'yyyy-MM-dd');
    } else if (actionType === 'in_person') {
      if (outcome === 'ptp' || outcome === 'partial_payment') {
        if (promiseDate) {
          calculated = format(addDays(parseISO(promiseDate), -1), 'yyyy-MM-dd');
        }
      } else {
        calculated = format(addDays(new Date(today), 3), 'yyyy-MM-dd');
      }
    } else if (actionType === 'ptp_received') {
      if (promiseDate) {
        calculated = format(addDays(parseISO(promiseDate), -1), 'yyyy-MM-dd');
      }
    }

    if (calculated && !followUpDate) {
      setFollowUpDate(calculated);
    }
  }, [actionType, subType, outcome, promiseDate, today, followUpDate]);

  // ── Pre-populate fields when modal opens ─────────────────────────────────
  React.useEffect(() => {
    if (!open) return;

    // Pre-fill email subject
    if (invoiceNumber && resident) {
      setEmailSubject(`Invoice ${invoiceNumber} — ${residentName}`);
    }

    // Pre-fill contact info based on billing contact or RP
    if (billingContact && !contactName) {
      setContactName(billingContact.contact_name || '');
      setContactPhone(billingContact.contact_phone || '');
      setContactEmail(billingContact.contact_email || '');
      setContactRelationship('billing_contact');
    } else if (responsibleParty && !contactName) {
      setContactName(responsibleParty.responsible_party_name || '');
      setContactPhone(responsibleParty.responsible_party_phone || '');
      setContactEmail(responsibleParty.responsible_party_email || '');
      setContactRelationship('responsible_party');
    }
  }, [open, billingContact, responsibleParty, invoiceNumber, resident, residentName, contactName]);

  // ── Save handler ────────────────────────────────────────────────────────
  const saveMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        collection_case_id: collectionCase.id,
        action_type: actionType,
        // Send an explicit, constraint-valid contact_method so the RPC never
        // falls back to the raw action_type (which isn't a valid method).
        contact_method: CONTACT_METHOD_BY_ACTION[actionType] || 'other',
        sub_type: subType,
        contact_name: contactName,
        contact_relationship: contactRelationship,
        contact_phone: contactPhone,
        contact_email: contactEmail,
        // Map the modal's outcome to the DB outcome enum; null stays null.
        outcome: outcome ? (OUTCOME_ENUM_BY_MODAL[outcome] || 'other') : null,
        dispute_reason: disputeReason,
        notes: notes,
        amount_promised: amountPromised ? parseFloat(amountPromised) : null,
        promise_date: promiseDate,
        amount_collected: amountCollected ? parseFloat(amountCollected) : null,
        payment_method: paymentMethod,
        payment_reference: paymentReference,
        follow_up_date: followUpDate,
        // Commit (not a preview): p_dry_run:false so the RPC actually inserts the
        // effort. Omitting it defaults to dry_run:true and records nothing.
        dry_run: false,
      };

      const response = await base44.functions.invoke('logCollectionEffort', payload);
      // Confirm the effort was actually written (not a dry-run / error) before
      // reporting success.
      resolveLoggedEffort(response);
      return response.data;
    },
    onSuccess: (data) => {
      toast({
        title: '✓ Action logged',
        description: followUpDate ? `Follow-up set for ${format(parseISO(followUpDate), 'MMM d, yyyy')}` : 'Collection effort recorded',
      });
      onOpenChange(false);
      resetForm();
    },
    onError: (err) => {
      toast({
        title: 'Error saving action',
        description: err.message,
        variant: 'destructive',
      });
    },
  });

  const resetForm = () => {
    setActionType(null);
    setSubType(null);
    setOutcome(null);
    setDeliveryMethod(null);
    setLocation(null);
    setContactName('');
    setContactRelationship('');
    setContactPhone('');
    setContactEmail('');
    setNotes('');
    setAmountPromised('');
    setPromiseDate('');
    setAmountCollected('');
    setPaymentMethod('');
    setPaymentReference('');
    setEmailSubject('');
    setSentToName('');
    setSentToAddress('');
    setDisputeReason('');
    setFollowUpDate('');
  };

  // ── Validation ──────────────────────────────────────────────────────────
  const isFormValid = () => {
    if (!actionType) return false;

    switch (actionType) {
      case 'called':
        if (!subType) return false;
        if (subType === 'left_message') {
          return !!contactName && !!contactRelationship && !!contactPhone;
        } else {
          return !!contactName && !!contactRelationship && !!outcome && !!notes && (
            outcome !== 'ptp' && outcome !== 'partial_payment' ? true :
            !!amountPromised && !!promiseDate
          ) && (
            outcome !== 'disputed' ? true : !!disputeReason
          );
        }
      case 'emailed':
        return !!contactName && !!contactEmail;
      case 'sent_letter':
        return !!sentToName && !!sentToAddress && !!deliveryMethod;
      case 'in_person':
        return !!contactName && !!contactRelationship && !!location && !!outcome && !!notes && (
          outcome !== 'ptp' && outcome !== 'partial_payment' ? true :
          !!amountPromised && !!promiseDate
        ) && (
          outcome !== 'disputed' ? true : !!disputeReason
        );
      case 'ptp_received':
        return !!contactName && !!contactRelationship && !!amountPromised && !!promiseDate;
      case 'payment_received':
        return !!amountCollected && !!paymentMethod;
      default:
        return false;
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-96 overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Log Collection Action</DialogTitle>
          <DialogDescription>{residentName} — Balance: {balanceFormatted}</DialogDescription>
        </DialogHeader>

        <div className="space-y-6">
          {/* ACTION TYPE SELECTION */}
          <div>
            <Label className="text-sm font-semibold mb-3 block">Action Type *</Label>
            <div className="grid grid-cols-2 gap-2">
              {[
                { value: 'called', label: 'Called' },
                { value: 'emailed', label: 'Emailed' },
                { value: 'sent_letter', label: 'Sent Letter' },
                { value: 'in_person', label: 'In-Person Discussion' },
                { value: 'ptp_received', label: 'Promise to Pay Received' },
                { value: 'payment_received', label: 'Payment Received' },
              ].map(opt => (
                <button
                  key={opt.value}
                  onClick={() => {
                    setActionType(opt.value);
                    setSubType(null);
                    setOutcome(null);
                  }}
                  className={`p-3 text-sm font-medium rounded-lg border-2 transition ${
                    actionType === opt.value
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-muted bg-background hover:border-muted-foreground'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* CALLED SECTION */}
          {actionType === 'called' && (
            <div className="space-y-4 p-4 bg-blue-50 rounded-lg">
              <div>
                <Label className="text-sm font-semibold mb-2 block">Sub-type *</Label>
                <div className="flex gap-4">
                  <label className="flex items-center gap-2">
                    <input
                      type="radio"
                      value="left_message"
                      checked={subType === 'left_message'}
                      onChange={() => setSubType('left_message')}
                      className="cursor-pointer"
                    />
                    <span className="text-sm">Left Message</span>
                  </label>
                  <label className="flex items-center gap-2">
                    <input
                      type="radio"
                      value="spoke_to_someone"
                      checked={subType === 'spoke_to_someone'}
                      onChange={() => setSubType('spoke_to_someone')}
                      className="cursor-pointer"
                    />
                    <span className="text-sm">Spoke to Someone</span>
                  </label>
                </div>
              </div>

              {subType === 'left_message' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <Label className="text-xs">Left message for *</Label>
                      <Input
                        value={contactName}
                        onChange={e => setContactName(e.target.value)}
                        className="mt-1"
                        placeholder="Name"
                      />
                    </div>
                    <div>
                      <Label className="text-xs">Relationship *</Label>
                      <Select value={contactRelationship} onValueChange={setContactRelationship}>
                        <SelectTrigger className="mt-1 h-9 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {RELATIONSHIP_OPTIONS.map(opt => (
                            <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  <div>
                    <Label className="text-xs">Phone number called *</Label>
                    <Input
                      value={contactPhone}
                      onChange={e => setContactPhone(e.target.value)}
                      className="mt-1"
                      placeholder="(916) 555-1234"
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Notes</Label>
                    <Textarea value={notes} onChange={e => setNotes(e.target.value)} className="mt-1 min-h-16" />
                  </div>
                  <div>
                    <Label className="text-xs">Follow-up date</Label>
                    <Input
                      type="date"
                      value={followUpDate}
                      onChange={e => setFollowUpDate(e.target.value)}
                      className="mt-1"
                    />
                  </div>
                </div>
              )}

              {subType === 'spoke_to_someone' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <Label className="text-xs">Who answered *</Label>
                      <Input
                        value={contactName}
                        onChange={e => setContactName(e.target.value)}
                        className="mt-1"
                        placeholder="Name"
                      />
                    </div>
                    <div>
                      <Label className="text-xs">Relationship *</Label>
                      <Select value={contactRelationship} onValueChange={setContactRelationship}>
                        <SelectTrigger className="mt-1 h-9 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {RELATIONSHIP_OPTIONS.map(opt => (
                            <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  <div>
                    <Label className="text-xs">Phone number</Label>
                    <Input value={contactPhone} onChange={e => setContactPhone(e.target.value)} className="mt-1" />
                  </div>
                  <div>
                    <Label className="text-xs">Outcome *</Label>
                    <Select value={outcome} onValueChange={setOutcome}>
                      <SelectTrigger className="mt-1 h-9 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {OUTCOME_OPTIONS.map(opt => (
                          <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-xs">Notes / conversation summary *</Label>
                    <Textarea value={notes} onChange={e => setNotes(e.target.value)} className="mt-1 min-h-16" />
                  </div>

                  {(outcome === 'ptp' || outcome === 'partial_payment') && (
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label className="text-xs">Amount promised *</Label>
                        <Input
                          type="number"
                          min="0"
                          step="0.01"
                          value={amountPromised}
                          onChange={e => setAmountPromised(e.target.value)}
                          className="mt-1"
                        />
                      </div>
                      <div>
                        <Label className="text-xs">Date promised *</Label>
                        <Input
                          type="date"
                          value={promiseDate}
                          onChange={e => setPromiseDate(e.target.value)}
                          className="mt-1"
                        />
                      </div>
                    </div>
                  )}

                  {outcome === 'disputed' && (
                    <div className="space-y-2">
                      <div className="flex items-start gap-2 p-3 bg-red-50 border border-red-200 rounded text-xs text-red-700">
                        <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" />
                        <span>This will escalate to admin immediately</span>
                      </div>
                      <div>
                        <Label className="text-xs">Dispute reason *</Label>
                        <Input
                          value={disputeReason}
                          onChange={e => setDisputeReason(e.target.value)}
                          className="mt-1"
                          placeholder="Explain the dispute..."
                        />
                      </div>
                    </div>
                  )}

                  <div>
                    <Label className="text-xs">Follow-up date</Label>
                    <Input
                      type="date"
                      value={followUpDate}
                      onChange={e => setFollowUpDate(e.target.value)}
                      className="mt-1"
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* EMAILED SECTION */}
          {actionType === 'emailed' && (
            <div className="space-y-3 p-4 bg-blue-50 rounded-lg">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label className="text-xs">Emailed to (name) *</Label>
                  <Input value={contactName} onChange={e => setContactName(e.target.value)} className="mt-1" />
                </div>
                <div>
                  <Label className="text-xs">Email address *</Label>
                  <Input
                    type="email"
                    value={contactEmail}
                    onChange={e => setContactEmail(e.target.value)}
                    className="mt-1"
                  />
                </div>
              </div>
              <div>
                <Label className="text-xs">Subject</Label>
                <Input value={emailSubject} onChange={e => setEmailSubject(e.target.value)} className="mt-1" />
              </div>
              <div>
                <Label className="text-xs">Notes / email summary</Label>
                <Textarea value={notes} onChange={e => setNotes(e.target.value)} className="mt-1 min-h-16" />
              </div>
              <div>
                <Label className="text-xs">Follow-up date</Label>
                <Input
                  type="date"
                  value={followUpDate}
                  onChange={e => setFollowUpDate(e.target.value)}
                  className="mt-1"
                />
              </div>
            </div>
          )}

          {/* SENT LETTER SECTION */}
          {actionType === 'sent_letter' && (
            <div className="space-y-3 p-4 bg-blue-50 rounded-lg">
              <div>
                <Label className="text-xs">Delivery method *</Label>
                <Select value={deliveryMethod} onValueChange={setDeliveryMethod}>
                  <SelectTrigger className="mt-1 h-9 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DELIVERY_METHODS.map(opt => (
                      <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label className="text-xs">Sent to (name) *</Label>
                  <Input value={sentToName} onChange={e => setSentToName(e.target.value)} className="mt-1" />
                </div>
                <div>
                  <Label className="text-xs">Address or email *</Label>
                  <Input value={sentToAddress} onChange={e => setSentToAddress(e.target.value)} className="mt-1" />
                </div>
              </div>
              <div>
                <Label className="text-xs">Notes</Label>
                <Textarea value={notes} onChange={e => setNotes(e.target.value)} className="mt-1 min-h-16" />
              </div>
              <div>
                <Label className="text-xs">Follow-up date</Label>
                <Input
                  type="date"
                  value={followUpDate}
                  onChange={e => setFollowUpDate(e.target.value)}
                  className="mt-1"
                />
              </div>
            </div>
          )}

          {/* IN-PERSON SECTION */}
          {actionType === 'in_person' && (
            <div className="space-y-3 p-4 bg-blue-50 rounded-lg">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label className="text-xs">Who did you speak with *</Label>
                  <Input value={contactName} onChange={e => setContactName(e.target.value)} className="mt-1" />
                </div>
                <div>
                  <Label className="text-xs">Relationship *</Label>
                  <Select value={contactRelationship} onValueChange={setContactRelationship}>
                    <SelectTrigger className="mt-1 h-9 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {RELATIONSHIP_OPTIONS.map(opt => (
                        <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div>
                <Label className="text-xs">Location *</Label>
                <Select value={location} onValueChange={setLocation}>
                  <SelectTrigger className="mt-1 h-9 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="at_facility">At Facility</SelectItem>
                    <SelectItem value="by_phone">By Phone</SelectItem>
                    <SelectItem value="at_office">At Office</SelectItem>
                    <SelectItem value="other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Outcome *</Label>
                <Select value={outcome} onValueChange={setOutcome}>
                  <SelectTrigger className="mt-1 h-9 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {OUTCOME_OPTIONS.map(opt => (
                      <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Notes *</Label>
                <Textarea value={notes} onChange={e => setNotes(e.target.value)} className="mt-1 min-h-16" />
              </div>

              {(outcome === 'ptp' || outcome === 'partial_payment') && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <Label className="text-xs">Amount promised *</Label>
                    <Input
                      type="number"
                      min="0"
                      step="0.01"
                      value={amountPromised}
                      onChange={e => setAmountPromised(e.target.value)}
                      className="mt-1"
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Date promised *</Label>
                    <Input
                      type="date"
                      value={promiseDate}
                      onChange={e => setPromiseDate(e.target.value)}
                      className="mt-1"
                    />
                  </div>
                </div>
              )}

              {outcome === 'disputed' && (
                <div className="space-y-2">
                  <div className="flex items-start gap-2 p-3 bg-red-50 border border-red-200 rounded text-xs text-red-700">
                    <AlertTriangle className="w-4 h-4 mt-0.5 flex-shrink-0" />
                    <span>This will escalate to admin immediately</span>
                  </div>
                  <div>
                    <Label className="text-xs">Dispute reason *</Label>
                    <Input
                      value={disputeReason}
                      onChange={e => setDisputeReason(e.target.value)}
                      className="mt-1"
                      placeholder="Explain the dispute..."
                    />
                  </div>
                </div>
              )}

              <div>
                <Label className="text-xs">Follow-up date</Label>
                <Input
                  type="date"
                  value={followUpDate}
                  onChange={e => setFollowUpDate(e.target.value)}
                  className="mt-1"
                />
              </div>
            </div>
          )}

          {/* PROMISE TO PAY SECTION */}
          {actionType === 'ptp_received' && (
            <div className="space-y-3 p-4 bg-blue-50 rounded-lg">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label className="text-xs">Who made the promise *</Label>
                  <Input value={contactName} onChange={e => setContactName(e.target.value)} className="mt-1" />
                </div>
                <div>
                  <Label className="text-xs">Relationship *</Label>
                  <Select value={contactRelationship} onValueChange={setContactRelationship}>
                    <SelectTrigger className="mt-1 h-9 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {RELATIONSHIP_OPTIONS.map(opt => (
                        <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label className="text-xs">Amount promised *</Label>
                  <Input
                    type="number"
                    min="0"
                    step="0.01"
                    value={amountPromised}
                    onChange={e => setAmountPromised(e.target.value)}
                    className="mt-1"
                  />
                </div>
                <div>
                  <Label className="text-xs">Date promised *</Label>
                  <Input
                    type="date"
                    value={promiseDate}
                    onChange={e => setPromiseDate(e.target.value)}
                    className="mt-1"
                  />
                </div>
              </div>
              <div>
                <Label className="text-xs">Notes</Label>
                <Textarea value={notes} onChange={e => setNotes(e.target.value)} className="mt-1 min-h-16" />
              </div>
              <div>
                <Label className="text-xs">Follow-up date</Label>
                <Input
                  type="date"
                  value={followUpDate}
                  onChange={e => setFollowUpDate(e.target.value)}
                  className="mt-1"
                />
              </div>
            </div>
          )}

          {/* PAYMENT RECEIVED SECTION */}
          {actionType === 'payment_received' && (
            <div className="space-y-3 p-4 bg-blue-50 rounded-lg">
              <div className="flex items-start gap-2 p-3 bg-yellow-50 border border-yellow-200 rounded text-xs text-yellow-700">
                <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" />
                <span>Logging payment will close this collection case</span>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label className="text-xs">Amount collected *</Label>
                  <Input
                    type="number"
                    min="0"
                    step="0.01"
                    value={amountCollected}
                    onChange={e => setAmountCollected(e.target.value)}
                    className="mt-1"
                  />
                </div>
                <div>
                  <Label className="text-xs">Payment method *</Label>
                  <Select value={paymentMethod} onValueChange={setPaymentMethod}>
                    <SelectTrigger className="mt-1 h-9 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PAYMENT_METHODS.map(opt => (
                        <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div>
                <Label className="text-xs">Reference / check number</Label>
                <Input
                  value={paymentReference}
                  onChange={e => setPaymentReference(e.target.value)}
                  className="mt-1"
                  placeholder="e.g., check #12345"
                />
              </div>
              <div>
                <Label className="text-xs">Notes</Label>
                <Textarea value={notes} onChange={e => setNotes(e.target.value)} className="mt-1 min-h-16" />
              </div>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={() => saveMutation.mutate()}
            disabled={!isFormValid() || saveMutation.isPending}
            className="bg-primary hover:bg-primary/90"
          >
            {saveMutation.isPending ? 'Saving...' : 'Save Action'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}