# Telnyx IVR — Complete Implementation Guide for Base44 CRMs

This guide gives you everything you need to replicate this exact IVR system in a new Base44 app. Copy-paste the code, create the entities, and you'll have a working multi-facility IVR call routing system.

---

## Table of Contents

1. [Overview](#overview)
2. [Prerequisites](#prerequisites)
3. [Step 1: Create the Entities](#step-1-create-the-entities)
4. [Step 2: Set the Secret](#step-2-set-the-secret)
5. [Step 3: Create the Backend Functions](#step-3-create-the-backend-functions)
6. [Step 4: Create the Frontend Pages & Components](#step-4-create-the-frontend-pages--components)
7. [Step 5: Register the Webhook in Telnyx](#step-5-register-the-webhook-in-telnyx)
8. [Step 6: Seed Your First Facility](#step-6-seed-your-first-facility)
9. [Step 7: Upload Audio Files to Supabase](#step-7-upload-audio-files-to-supabase)
10. [Testing & Troubleshooting](#testing--troubleshooting)

---

## Overview

**How it works:**
- Someone calls a Telnyx phone number assigned to a facility
- Telnyx fires a webhook to your Base44 backend function
- The function looks up the facility, answers the call, plays a welcome audio, and collects a DTMF digit
- Based on the digit pressed, the call is transferred, hung up, or routed to a submenu
- All config (phone numbers, audio URLs, menu options) lives in Base44 entities
- Audio `.mp3` files are hosted in Supabase Storage (free tier works fine)

**Stack:**
- Base44 (entities + backend functions + frontend)
- Telnyx Call Control API
- Supabase Storage (audio CDN only — no DB)

---

## Prerequisites

- A Base44 app with backend functions enabled
- A Telnyx account with at least one phone number purchased
- A Supabase project (free tier is fine — only used for file storage)
- Audio `.mp3` files for your welcome message and menu options

---

## Step 1: Create the Entities

### Entity 1: `Facility`

Create file `entities/Facility.json`:

```json
{
  "name": "Facility",
  "type": "object",
  "properties": {
    "name": {
      "type": "string",
      "description": "Name of the care home / facility"
    },
    "address": {
      "type": "string",
      "description": "Full address of the facility"
    },
    "administrator_name": {
      "type": "string",
      "description": "Name of the facility administrator"
    },
    "administrator_contact": {
      "type": "string",
      "description": "Phone or email of the administrator"
    },
    "telnyx_number": {
      "type": "string",
      "description": "Primary Telnyx inbound phone number for IVR (E.164 format, e.g. +19166939246)"
    },
    "placement_number": {
      "type": "string",
      "description": "Phone number to route placement calls to"
    },
    "home_number": {
      "type": "string",
      "description": "Phone number to route care home/operations calls to"
    },
    "welcome_audio_url": {
      "type": "string",
      "description": "URL to welcome message audio file (hosted in Supabase)"
    },
    "invalid_option_audio_url": {
      "type": "string",
      "description": "URL to invalid option message audio file (hosted in Supabase)"
    },
    "is_active": {
      "type": "boolean",
      "default": false,
      "description": "Whether the IVR is active for this facility"
    }
  },
  "required": ["name"]
}
```

### Entity 2: `FacilityIvrOption`

Create file `entities/FacilityIvrOption.json`:

```json
{
  "name": "FacilityIvrOption",
  "type": "object",
  "properties": {
    "facility_id": {
      "type": "string",
      "description": "ID of the facility this IVR option belongs to"
    },
    "digit": {
      "type": "string",
      "enum": ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "#"],
      "description": "The digit/key pressed by caller"
    },
    "label": {
      "type": "string",
      "description": "Menu option label (e.g., 'Care Home Operations')"
    },
    "action_type": {
      "type": "string",
      "enum": ["dial", "hangup", "submenu"],
      "description": "Action to perform when digit is pressed"
    },
    "target_phone_number": {
      "type": "string",
      "description": "Phone number to dial (E.164 format) if action_type is 'dial'"
    },
    "audio_url": {
      "type": "string",
      "description": "Supabase audio URL for this specific menu option prompt"
    },
    "order": {
      "type": "number",
      "description": "Display order in menu (1, 2, 3, etc.)"
    },
    "is_active": {
      "type": "boolean",
      "default": true,
      "description": "Whether this option is active"
    }
  },
  "required": ["facility_id", "digit", "label", "action_type"]
}
```

---

## Step 2: Set the Secret

In your Base44 app dashboard, go to **Settings → Secrets** and add:

| Secret Name | Description |
|---|---|
| `TELNYX_API_KEY` | Your Telnyx API key (found in Telnyx portal → API Keys) |

Optionally if using Supabase for audio uploads from the app:

| Secret Name | Description |
|---|---|
| `SUPABASE_URL` | Your Supabase project URL |
| `SUPABASE_KEY` | Your Supabase service role key |

---

## Step 3: Create the Backend Functions

### Function 1: `telnyxIvrHandler` — the main webhook handler

Create file `functions/telnyxIvrHandler.js`:

```javascript
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

const TELNYX_API_KEY = Deno.env.get('TELNYX_API_KEY');
const TELNYX_BASE_URL = 'https://api.telnyx.com/v2';

// Helper to call Telnyx API
async function telnyxRequest(method, path, body = null) {
  const options = {
    method,
    headers: {
      'Authorization': `Bearer ${TELNYX_API_KEY}`,
      'Content-Type': 'application/json',
    },
  };
  if (body) options.body = JSON.stringify(body);
  const res = await fetch(`${TELNYX_BASE_URL}${path}`, options);
  return res;
}

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const payload = await req.json();

    const eventType = payload?.data?.event_type;
    const callControlId = payload?.data?.payload?.call_control_id;
    const callLegId = payload?.data?.payload?.call_leg_id;

    console.log('IVR Event:', eventType, 'call_control_id:', callControlId);

    // ─── CALL INITIATED ───────────────────────────────────────────────
    if (eventType === 'call.initiated') {
      const to = payload?.data?.payload?.to;

      // Find the facility by telnyx_number
      const facilities = await base44.asServiceRole.entities.Facility.filter({ telnyx_number: to });
      const facility = facilities?.[0];

      if (!facility || !facility.is_active) {
        console.log('No active facility found for number:', to);
        // Answer and hang up gracefully
        await telnyxRequest('POST', `/calls/${callControlId}/actions/answer`, {});
        setTimeout(async () => {
          await telnyxRequest('POST', `/calls/${callControlId}/actions/hangup`, {});
        }, 1000);
        return Response.json({ status: 'no_facility' });
      }

      // Answer the call
      await telnyxRequest('POST', `/calls/${callControlId}/actions/answer`, {});

      // Short delay then play welcome audio + gather digit
      setTimeout(async () => {
        const gatherPayload = {
          minimum_digits: 1,
          maximum_digits: 1,
          timeout_millis: 8000,
          inter_digit_timeout_millis: 3000,
          client_state: Buffer.from(JSON.stringify({ facility_id: facility.id })).toString('base64'),
        };

        if (facility.welcome_audio_url) {
          gatherPayload.audio_url = facility.welcome_audio_url;
        } else {
          gatherPayload.speak = {
            payload: `Thank you for calling ${facility.name}. Please press 1 for placement, or press 2 for operations.`,
            voice: 'female',
            language: 'en-US',
          };
        }

        await telnyxRequest('POST', `/calls/${callControlId}/actions/gather_using_audio`, gatherPayload);
      }, 800);

      return Response.json({ status: 'answered' });
    }

    // ─── DTMF RECEIVED ────────────────────────────────────────────────
    if (eventType === 'call.gather.ended') {
      const digit = payload?.data?.payload?.digits;
      const clientStateRaw = payload?.data?.payload?.client_state;

      let facilityId = null;
      if (clientStateRaw) {
        try {
          const decoded = JSON.parse(atob(clientStateRaw));
          facilityId = decoded.facility_id;
        } catch (e) {
          console.error('Failed to decode client_state:', e);
        }
      }

      if (!facilityId) {
        await telnyxRequest('POST', `/calls/${callControlId}/actions/hangup`, {});
        return Response.json({ status: 'no_state' });
      }

      // Look up the IVR option for this digit
      const options = await base44.asServiceRole.entities.FacilityIvrOption.filter({
        facility_id: facilityId,
        digit: digit,
        is_active: true,
      });

      const option = options?.[0];

      if (!option) {
        // Invalid digit — play invalid option audio and re-gather
        const facility = await base44.asServiceRole.entities.Facility.get(facilityId);

        const regatherPayload = {
          minimum_digits: 1,
          maximum_digits: 1,
          timeout_millis: 8000,
          inter_digit_timeout_millis: 3000,
          client_state: Buffer.from(JSON.stringify({ facility_id: facilityId })).toString('base64'),
        };

        if (facility?.invalid_option_audio_url) {
          regatherPayload.audio_url = facility.invalid_option_audio_url;
        } else {
          regatherPayload.speak = {
            payload: 'That is not a valid option. Please try again.',
            voice: 'female',
            language: 'en-US',
          };
        }

        await telnyxRequest('POST', `/calls/${callControlId}/actions/gather_using_audio`, regatherPayload);
        return Response.json({ status: 'invalid_digit' });
      }

      // ── Execute action ──────────────────────────────────────────────

      if (option.action_type === 'dial') {
        // Transfer the call
        await telnyxRequest('POST', `/calls/${callControlId}/actions/transfer`, {
          to: option.target_phone_number,
        });
        return Response.json({ status: 'transferred' });
      }

      if (option.action_type === 'hangup') {
        if (option.audio_url) {
          await telnyxRequest('POST', `/calls/${callControlId}/actions/playback_start`, {
            audio_url: option.audio_url,
          });
          setTimeout(async () => {
            await telnyxRequest('POST', `/calls/${callControlId}/actions/hangup`, {});
          }, 3000);
        } else {
          await telnyxRequest('POST', `/calls/${callControlId}/actions/hangup`, {});
        }
        return Response.json({ status: 'hangup' });
      }

      if (option.action_type === 'submenu') {
        // Play submenu audio and re-gather
        const subGatherPayload = {
          minimum_digits: 1,
          maximum_digits: 1,
          timeout_millis: 8000,
          inter_digit_timeout_millis: 3000,
          client_state: Buffer.from(JSON.stringify({ facility_id: facilityId })).toString('base64'),
        };

        if (option.audio_url) {
          subGatherPayload.audio_url = option.audio_url;
        } else {
          subGatherPayload.speak = {
            payload: option.label,
            voice: 'female',
            language: 'en-US',
          };
        }

        await telnyxRequest('POST', `/calls/${callControlId}/actions/gather_using_audio`, subGatherPayload);
        return Response.json({ status: 'submenu' });
      }
    }

    // ─── CALL HANGUP / OTHER ──────────────────────────────────────────
    if (eventType === 'call.hangup') {
      console.log('Call ended:', callControlId);
      return Response.json({ status: 'hangup_received' });
    }

    console.log('Unhandled event type:', eventType);
    return Response.json({ status: 'unhandled', eventType });

  } catch (error) {
    console.error('IVR Handler Error:', error);
    return Response.json({ error: error.message }, { status: 500 });
  }
});
```

---

### Function 2: `createIvrMenuOptions` — seed default menu options for a facility

Create file `functions/createIvrMenuOptions.js`:

```javascript
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const { facilityId } = await req.json();

    if (!facilityId) {
      return Response.json({ error: 'facilityId is required' }, { status: 400 });
    }

    const defaultOptions = [
      {
        facility_id: facilityId,
        digit: '1',
        label: 'Care Home Operations',
        action_type: 'dial',
        target_phone_number: null, // fill this in after creation
        order: 1,
        is_active: true,
      },
      {
        facility_id: facilityId,
        digit: '2',
        label: 'Placement Department',
        action_type: 'dial',
        target_phone_number: null, // fill this in after creation
        order: 2,
        is_active: true,
      },
    ];

    const created = await base44.asServiceRole.entities.FacilityIvrOption.bulkCreate(defaultOptions);

    return Response.json({ success: true, options: created });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
```

---

### Function 3 (Optional): `getFacilitiesFunction` — fetch all IVR facilities

Create file `functions/getFacilitiesFunction.js`:

```javascript
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.23';

Deno.serve(async (req) => {
  try {
    const base44 = createClientFromRequest(req);
    const { isActive } = await req.json().catch(() => ({}));

    let facilities;
    if (isActive === true) {
      facilities = await base44.asServiceRole.entities.Facility.filter({ is_active: true });
    } else {
      facilities = await base44.asServiceRole.entities.Facility.list();
    }

    return Response.json({ facilities });
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
});
```

---

## Step 4: Create the Frontend Pages & Components

### Page: `TelnyxAudioIvrAdmin` — manage audio URLs for each facility

Create file `pages/TelnyxAudioIvrAdmin.jsx`:

```jsx
import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/components/ui/use-toast';
import { Music, Edit2, Play } from 'lucide-react';

export default function TelnyxAudioIvrAdmin() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [selectedFacility, setSelectedFacility] = useState(null);
  const [editingAudio, setEditingAudio] = useState(null);
  const [audioForm, setAudioForm] = useState({ url: '' });

  const { data: facilities = [], isLoading } = useQuery({
    queryKey: ['facilities-ivr'],
    queryFn: () => base44.entities.Facility.list(),
  });

  const { data: ivrOptions = [] } = useQuery({
    queryKey: ['ivrOptions', selectedFacility?.id],
    queryFn: () => base44.entities.FacilityIvrOption.filter({ facility_id: selectedFacility.id, is_active: true }),
    enabled: !!selectedFacility?.id,
  });

  const updateFacilityMutation = useMutation({
    mutationFn: ({ id, data }) => base44.entities.Facility.update(id, data),
    onSuccess: (_, variables) => {
      qc.invalidateQueries({ queryKey: ['facilities-ivr'] });
      setSelectedFacility(prev => ({ ...prev, ...variables.data }));
      toast({ title: 'Audio URL updated' });
      setEditingAudio(null);
      setAudioForm({ url: '' });
    },
    onError: (err) => toast({ title: 'Error', description: err.message, variant: 'destructive' }),
  });

  const updateIvrOptionMutation = useMutation({
    mutationFn: ({ id, audioUrl }) => base44.entities.FacilityIvrOption.update(id, { audio_url: audioUrl }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['ivrOptions', selectedFacility?.id] });
      toast({ title: 'Option audio updated' });
      setEditingAudio(null);
      setAudioForm({ url: '' });
    },
    onError: (err) => toast({ title: 'Error', description: err.message, variant: 'destructive' }),
  });

  const handleSaveAudio = () => {
    const url = audioForm.url.trim();
    if (!url) return;
    if (editingAudio.type === 'welcome') {
      updateFacilityMutation.mutate({ id: selectedFacility.id, data: { welcome_audio_url: url } });
    } else if (editingAudio.type === 'invalid') {
      updateFacilityMutation.mutate({ id: selectedFacility.id, data: { invalid_option_audio_url: url } });
    } else if (editingAudio.type === 'option') {
      updateIvrOptionMutation.mutate({ id: editingAudio.optionId, audioUrl: url });
    }
  };

  const playAudio = (audioUrl) => {
    if (!audioUrl) return;
    const audio = new Audio(audioUrl);
    audio.play().catch(err => toast({ title: 'Playback error', description: err.message, variant: 'destructive' }));
  };

  const activeFacilities = facilities.filter(f => f.telnyx_number);

  return (
    <div>
      <h1 className="text-2xl font-semibold mb-1">IVR Audio Management</h1>
      <p className="text-sm text-muted-foreground mb-6">Manage audio files for IVR-enabled facilities</p>

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
        {/* Facility List */}
        <Card className="lg:col-span-1">
          <CardHeader><CardTitle className="text-sm">Facilities with IVR</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            {activeFacilities.length === 0 && (
              <p className="text-xs text-muted-foreground">No facilities with a Telnyx number configured.</p>
            )}
            {activeFacilities.map((f) => (
              <button
                key={f.id}
                onClick={() => setSelectedFacility(f)}
                className={`w-full text-left p-2 rounded text-xs transition-colors ${
                  selectedFacility?.id === f.id ? 'bg-primary text-primary-foreground' : 'bg-muted hover:bg-muted/80'
                }`}
              >
                <div className="font-medium truncate">{f.name}</div>
                <div className="opacity-70 truncate">{f.telnyx_number}</div>
              </button>
            ))}
          </CardContent>
        </Card>

        {/* Audio Config */}
        {selectedFacility && (
          <Card className="lg:col-span-3">
            <CardHeader>
              <CardTitle className="text-sm">
                <Music className="w-4 h-4 inline mr-2" />
                {selectedFacility.name} — Audio Configuration
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <AudioRow
                label="Welcome Audio"
                description="Played when the call is answered"
                url={selectedFacility.welcome_audio_url}
                onEdit={() => { setEditingAudio({ type: 'welcome' }); setAudioForm({ url: selectedFacility.welcome_audio_url || '' }); }}
                onPlay={() => playAudio(selectedFacility.welcome_audio_url)}
              />
              <AudioRow
                label="Invalid Option Audio"
                description="Played when an unrecognized digit is pressed"
                url={selectedFacility.invalid_option_audio_url}
                onEdit={() => { setEditingAudio({ type: 'invalid' }); setAudioForm({ url: selectedFacility.invalid_option_audio_url || '' }); }}
                onPlay={() => playAudio(selectedFacility.invalid_option_audio_url)}
              />
              {ivrOptions.length > 0 && (
                <div className="border-t pt-4">
                  <Label className="text-xs font-semibold">IVR Menu Option Audio</Label>
                  <div className="space-y-2 mt-3">
                    {ivrOptions.sort((a, b) => a.order - b.order).map((option) => (
                      <AudioRow
                        key={option.id}
                        label={`Press ${option.digit} — ${option.label}`}
                        url={option.audio_url}
                        onEdit={() => { setEditingAudio({ type: 'option', optionId: option.id }); setAudioForm({ url: option.audio_url || '' }); }}
                        onPlay={() => playAudio(option.audio_url)}
                      />
                    ))}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </div>

      {/* Edit Audio Dialog */}
      <Dialog open={!!editingAudio} onOpenChange={(open) => { if (!open) { setEditingAudio(null); setAudioForm({ url: '' }); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="text-sm">
              {editingAudio?.type === 'welcome' ? 'Edit Welcome Audio' :
               editingAudio?.type === 'invalid' ? 'Edit Invalid Option Audio' : 'Edit IVR Option Audio'}
            </DialogTitle>
          </DialogHeader>
          <div>
            <Label className="text-xs">Supabase Audio URL</Label>
            <Input
              placeholder="https://your-project.supabase.co/storage/v1/object/public/ivr-audio/welcome.mp3"
              value={audioForm.url}
              onChange={(e) => setAudioForm({ url: e.target.value })}
              className="text-xs mt-1"
            />
            <p className="text-xs text-muted-foreground mt-1">
              Upload the MP3 to your Supabase Storage bucket (make it public) and paste the URL here.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => { setEditingAudio(null); setAudioForm({ url: '' }); }}>Cancel</Button>
            <Button size="sm" onClick={handleSaveAudio} disabled={updateFacilityMutation.isPending || updateIvrOptionMutation.isPending}>
              {updateFacilityMutation.isPending || updateIvrOptionMutation.isPending ? 'Saving...' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function AudioRow({ label, description, url, onEdit, onPlay }) {
  return (
    <div className="border rounded-lg p-4 space-y-2">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-xs font-semibold">{label}</p>
          {description && <p className="text-xs text-muted-foreground">{description}</p>}
        </div>
        <Button size="sm" variant="outline" onClick={onEdit} className="h-7 text-xs">
          <Edit2 className="w-3 h-3 mr-1" />Edit
        </Button>
      </div>
      {url ? (
        <div className="flex items-center gap-2">
          <Input readOnly value={url} className="text-xs h-7 bg-muted" />
          <Button size="sm" variant="outline" onClick={onPlay} className="h-7 w-7 p-0 shrink-0">
            <Play className="w-3 h-3" />
          </Button>
        </div>
      ) : (
        <Badge variant="outline" className="text-xs">Not configured</Badge>
      )}
    </div>
  );
}
```

---

### Page: `IvrSystemAdmin` — full IVR management dashboard

Create file `pages/IvrSystemAdmin.jsx`:

```jsx
import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/components/ui/use-toast';
import { useMutation } from '@tanstack/react-query';
import { Phone, Plus, Trash2, Edit2, RefreshCw, CheckCircle, XCircle } from 'lucide-react';

export default function IvrSystemAdmin() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [selectedFacility, setSelectedFacility] = useState(null);
  const [facilityDialog, setFacilityDialog] = useState(false);
  const [optionDialog, setOptionDialog] = useState(null);
  const [facilityForm, setFacilityForm] = useState({});
  const [optionForm, setOptionForm] = useState({});

  const { data: facilities = [], isLoading, refetch } = useQuery({
    queryKey: ['ivr-facilities'],
    queryFn: () => base44.entities.Facility.list(),
  });

  const { data: ivrOptions = [], refetch: refetchOptions } = useQuery({
    queryKey: ['ivr-options', selectedFacility?.id],
    queryFn: () => base44.entities.FacilityIvrOption.filter({ facility_id: selectedFacility.id }),
    enabled: !!selectedFacility?.id,
  });

  const saveFacilityMutation = useMutation({
    mutationFn: (data) => facilityForm.id
      ? base44.entities.Facility.update(facilityForm.id, data)
      : base44.entities.Facility.create(data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['ivr-facilities'] });
      setFacilityDialog(false);
      toast({ title: facilityForm.id ? 'Facility updated' : 'Facility created' });
    },
  });

  const deleteFacilityMutation = useMutation({
    mutationFn: (id) => base44.entities.Facility.delete(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['ivr-facilities'] });
      setSelectedFacility(null);
      toast({ title: 'Facility deleted' });
    },
  });

  const saveOptionMutation = useMutation({
    mutationFn: (data) => optionForm.id
      ? base44.entities.FacilityIvrOption.update(optionForm.id, data)
      : base44.entities.FacilityIvrOption.create({ ...data, facility_id: selectedFacility.id }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['ivr-options', selectedFacility?.id] });
      setOptionDialog(null);
      toast({ title: 'Menu option saved' });
    },
  });

  const deleteOptionMutation = useMutation({
    mutationFn: (id) => base44.entities.FacilityIvrOption.delete(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['ivr-options', selectedFacility?.id] }),
  });

  const seedDefaultsMutation = useMutation({
    mutationFn: () => base44.functions.invoke('createIvrMenuOptions', { facilityId: selectedFacility.id }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['ivr-options', selectedFacility?.id] });
      toast({ title: 'Default options created' });
    },
  });

  const openNewFacility = () => {
    setFacilityForm({ name: '', telnyx_number: '', is_active: false });
    setFacilityDialog(true);
  };

  const openEditFacility = (f) => {
    setFacilityForm({ ...f });
    setFacilityDialog(true);
  };

  const openNewOption = () => {
    setOptionForm({ digit: '1', label: '', action_type: 'dial', target_phone_number: '', is_active: true, order: ivrOptions.length + 1 });
    setOptionDialog('new');
  };

  const openEditOption = (opt) => {
    setOptionForm({ ...opt });
    setOptionDialog('edit');
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold">IVR System</h1>
          <p className="text-sm text-muted-foreground">Manage facility phone routing and menu options</p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => refetch()}><RefreshCw className="w-3.5 h-3.5 mr-1" />Refresh</Button>
          <Button size="sm" onClick={openNewFacility}><Plus className="w-3.5 h-3.5 mr-1" />Add Facility</Button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Facility List */}
        <Card className="lg:col-span-1">
          <CardHeader><CardTitle className="text-sm">Facilities ({facilities.length})</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            {isLoading && <p className="text-xs text-muted-foreground">Loading...</p>}
            {facilities.map((f) => (
              <button
                key={f.id}
                onClick={() => setSelectedFacility(f)}
                className={`w-full text-left p-3 rounded-lg border text-xs transition-colors ${selectedFacility?.id === f.id ? 'bg-primary text-primary-foreground border-primary' : 'hover:bg-muted border-transparent'}`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-medium truncate">{f.name}</span>
                  {f.is_active
                    ? <CheckCircle className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                    : <XCircle className="w-3.5 h-3.5 text-muted-foreground shrink-0" />}
                </div>
                {f.telnyx_number && <div className="opacity-70 mt-0.5 truncate">{f.telnyx_number}</div>}
              </button>
            ))}
          </CardContent>
        </Card>

        {/* Detail Panel */}
        <div className="lg:col-span-2 space-y-4">
          {!selectedFacility ? (
            <Card><CardContent className="py-12 text-center text-sm text-muted-foreground">Select a facility to view details</CardContent></Card>
          ) : (
            <>
              {/* Facility Info */}
              <Card>
                <CardHeader className="flex flex-row items-center justify-between">
                  <div>
                    <CardTitle className="text-base">{selectedFacility.name}</CardTitle>
                    <p className="text-xs text-muted-foreground mt-1">{selectedFacility.telnyx_number || 'No Telnyx number'}</p>
                  </div>
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" onClick={() => openEditFacility(selectedFacility)}>
                      <Edit2 className="w-3.5 h-3.5 mr-1" />Edit
                    </Button>
                    <Button size="sm" variant="destructive" onClick={() => deleteFacilityMutation.mutate(selectedFacility.id)}>
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div><p className="text-muted-foreground">Status</p><Badge className={selectedFacility.is_active ? 'bg-emerald-100 text-emerald-700' : 'bg-gray-100 text-gray-600'}>{selectedFacility.is_active ? 'Active' : 'Inactive'}</Badge></div>
                    <div><p className="text-muted-foreground">Placement #</p><p>{selectedFacility.placement_number || '—'}</p></div>
                    <div><p className="text-muted-foreground">Home #</p><p>{selectedFacility.home_number || '—'}</p></div>
                    <div><p className="text-muted-foreground">Welcome Audio</p><p className="truncate">{selectedFacility.welcome_audio_url ? '✓ Set' : '✗ Missing'}</p></div>
                  </div>
                </CardContent>
              </Card>

              {/* Menu Options */}
              <Card>
                <CardHeader className="flex flex-row items-center justify-between">
                  <CardTitle className="text-sm">Menu Options ({ivrOptions.length})</CardTitle>
                  <div className="flex gap-2">
                    {ivrOptions.length === 0 && (
                      <Button size="sm" variant="outline" onClick={() => seedDefaultsMutation.mutate()} disabled={seedDefaultsMutation.isPending}>
                        Seed Defaults
                      </Button>
                    )}
                    <Button size="sm" onClick={openNewOption}><Plus className="w-3.5 h-3.5 mr-1" />Add Option</Button>
                  </div>
                </CardHeader>
                <CardContent className="space-y-2">
                  {ivrOptions.sort((a, b) => a.order - b.order).map((opt) => (
                    <div key={opt.id} className="flex items-center justify-between p-3 border rounded-lg">
                      <div className="flex items-center gap-3">
                        <div className="w-7 h-7 rounded-full bg-primary/10 text-primary text-xs font-bold flex items-center justify-center">{opt.digit}</div>
                        <div>
                          <p className="text-sm font-medium">{opt.label}</p>
                          <p className="text-xs text-muted-foreground">{opt.action_type}{opt.target_phone_number ? ` → ${opt.target_phone_number}` : ''}</p>
                        </div>
                      </div>
                      <div className="flex gap-1">
                        <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => openEditOption(opt)}><Edit2 className="w-3.5 h-3.5" /></Button>
                        <Button size="icon" variant="ghost" className="h-7 w-7 text-destructive" onClick={() => deleteOptionMutation.mutate(opt.id)}><Trash2 className="w-3.5 h-3.5" /></Button>
                      </div>
                    </div>
                  ))}
                  {ivrOptions.length === 0 && <p className="text-xs text-muted-foreground text-center py-4">No menu options yet. Click "Seed Defaults" or add manually.</p>}
                </CardContent>
              </Card>
            </>
          )}
        </div>
      </div>

      {/* Facility Dialog */}
      <Dialog open={facilityDialog} onOpenChange={setFacilityDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>{facilityForm.id ? 'Edit Facility' : 'Add Facility'}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div><Label>Name *</Label><Input className="mt-1" value={facilityForm.name || ''} onChange={e => setFacilityForm(f => ({ ...f, name: e.target.value }))} /></div>
            <div><Label>Telnyx Number (E.164)</Label><Input className="mt-1" placeholder="+19166939246" value={facilityForm.telnyx_number || ''} onChange={e => setFacilityForm(f => ({ ...f, telnyx_number: e.target.value }))} /></div>
            <div><Label>Placement Routing Number</Label><Input className="mt-1" placeholder="+1..." value={facilityForm.placement_number || ''} onChange={e => setFacilityForm(f => ({ ...f, placement_number: e.target.value }))} /></div>
            <div><Label>Home/Operations Routing Number</Label><Input className="mt-1" placeholder="+1..." value={facilityForm.home_number || ''} onChange={e => setFacilityForm(f => ({ ...f, home_number: e.target.value }))} /></div>
            <div className="flex items-center gap-2">
              <Switch checked={!!facilityForm.is_active} onCheckedChange={v => setFacilityForm(f => ({ ...f, is_active: v }))} id="active-toggle" />
              <Label htmlFor="active-toggle">IVR Active</Label>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setFacilityDialog(false)}>Cancel</Button>
            <Button onClick={() => saveFacilityMutation.mutate(facilityForm)} disabled={!facilityForm.name || saveFacilityMutation.isPending}>
              {saveFacilityMutation.isPending ? 'Saving...' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Option Dialog */}
      <Dialog open={!!optionDialog} onOpenChange={(v) => { if (!v) setOptionDialog(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>{optionForm.id ? 'Edit Menu Option' : 'Add Menu Option'}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Digit</Label>
                <Select value={optionForm.digit || '1'} onValueChange={v => setOptionForm(f => ({ ...f, digit: v }))}>
                  <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {['0','1','2','3','4','5','6','7','8','9','*','#'].map(d => <SelectItem key={d} value={d}>{d}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Action</Label>
                <Select value={optionForm.action_type || 'dial'} onValueChange={v => setOptionForm(f => ({ ...f, action_type: v }))}>
                  <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="dial">Dial (transfer)</SelectItem>
                    <SelectItem value="hangup">Hang up</SelectItem>
                    <SelectItem value="submenu">Submenu</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div><Label>Label</Label><Input className="mt-1" placeholder="e.g. Placement Department" value={optionForm.label || ''} onChange={e => setOptionForm(f => ({ ...f, label: e.target.value }))} /></div>
            {optionForm.action_type === 'dial' && (
              <div><Label>Transfer To (E.164)</Label><Input className="mt-1" placeholder="+19166939246" value={optionForm.target_phone_number || ''} onChange={e => setOptionForm(f => ({ ...f, target_phone_number: e.target.value }))} /></div>
            )}
            <div><Label>Audio URL (optional)</Label><Input className="mt-1" placeholder="https://...mp3" value={optionForm.audio_url || ''} onChange={e => setOptionForm(f => ({ ...f, audio_url: e.target.value }))} /></div>
            <div><Label>Display Order</Label><Input className="mt-1" type="number" value={optionForm.order || 1} onChange={e => setOptionForm(f => ({ ...f, order: parseInt(e.target.value) }))} /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOptionDialog(null)}>Cancel</Button>
            <Button onClick={() => saveOptionMutation.mutate(optionForm)} disabled={!optionForm.label || saveOptionMutation.isPending}>
              {saveOptionMutation.isPending ? 'Saving...' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
```

---

### Register Routes in `App.jsx`

Add these imports near the top:

```jsx
import TelnyxAudioIvrAdmin from '@/pages/TelnyxAudioIvrAdmin';
import IvrSystemAdmin from '@/pages/IvrSystemAdmin';
```

Add these routes inside your `<Routes>` block:

```jsx
<Route path="/telnyx-audio-ivr" element={<TelnyxAudioIvrAdmin />} />
<Route path="/ivr-system" element={<IvrSystemAdmin />} />
```

---

## Step 5: Register the Webhook in Telnyx

1. Log into the **Telnyx Portal** → go to **Voice → Call Control Applications**
2. Create or edit a Call Control Application
3. Set the **Webhook URL** to:
   ```
   https://api.base44.com/api/apps/YOUR_APP_ID/functions/telnyxIvrHandler
   ```
   *(Find the exact URL in your Base44 dashboard under Code → Functions → telnyxIvrHandler)*
4. Set **Webhook API Version** to `2`
5. Save the application
6. Assign your purchased Telnyx phone number(s) to this Call Control Application

> ⚠️ **Important**: The Telnyx number assigned to the Call Control Application must match exactly what is stored in `Facility.telnyx_number` in E.164 format (e.g. `+19166939246`).

---

## Step 6: Seed Your First Facility

1. Go to `/ivr-system` in your app
2. Click **Add Facility**
3. Fill in:
   - **Name**: Your facility name
   - **Telnyx Number**: The E.164 number (e.g. `+19166939246`)
   - **Placement Routing Number**: Where to send calls pressing "1" (or whichever digit)
   - **Home/Operations Routing Number**: Where to send calls pressing "2"
   - Toggle **IVR Active** to ON
4. Click **Save**
5. Select the facility → Click **Seed Defaults** to generate the default menu options (Press 1 / Press 2)
6. Edit each option to set the correct `target_phone_number`

---

## Step 7: Upload Audio Files to Supabase

### Create the Supabase bucket

1. Go to your Supabase project → **Storage**
2. Create a new bucket called `ivr-audio`
3. Set it to **Public**
4. Upload your `.mp3` files

### Recommended file names

| File | Purpose |
|---|---|
| `welcome.mp3` | "Thank you for calling [Facility Name]. Press 1 for..." |
| `invalid-option.mp3` | "That is not a valid option. Please try again." |
| `press-1-care-home.mp3` | Audio for Press 1 (care home) option |
| `press-2-placement.mp3` | Audio for Press 2 (placement) option |

### Get the public URL

After uploading, click the file → **Copy URL**. It will look like:
```
https://xxxxxxxxxxxx.supabase.co/storage/v1/object/public/ivr-audio/welcome.mp3
```

### Set the URLs in the app

1. Go to `/telnyx-audio-ivr`
2. Select the facility
3. Click **Edit** next to each audio slot
4. Paste the Supabase public URL
5. Click **Save**
6. Click the ▶ button to test playback

---

## Testing & Troubleshooting

### Test the IVR
1. Call your Telnyx number from a real phone
2. You should hear the welcome message
3. Press 1 or 2 — the call should transfer to the configured number
4. Check Base44 → Code → Functions → `telnyxIvrHandler` → Logs for any errors

### Common Issues

| Issue | Fix |
|---|---|
| Call answers but no audio | Check that `welcome_audio_url` is a valid public `.mp3` URL |
| Call doesn't answer | Verify the Call Control Application webhook is pointing to the correct function URL |
| Digit doesn't route | Check `FacilityIvrOption` has matching `digit` and `is_active: true` |
| "No facility found" in logs | Ensure `Facility.telnyx_number` exactly matches the Telnyx number in E.164 format |
| Audio plays but digit collection fails | Supabase audio URL may be redirecting; use a direct `.mp3` URL without redirects |
| Transfer fails | Ensure `target_phone_number` is in E.164 format (e.g. `+19165551234`) |

### Audio Format Requirements
- Format: **MP3**
- Sample rate: **8kHz or 16kHz**
- Channels: **Mono**
- The file must be publicly accessible via HTTPS (no auth required)

---

## Summary Checklist

- [ ] `Facility` entity created
- [ ] `FacilityIvrOption` entity created
- [ ] `TELNYX_API_KEY` secret set
- [ ] `telnyxIvrHandler` function deployed
- [ ] `createIvrMenuOptions` function deployed
- [ ] `TelnyxAudioIvrAdmin` page created and routed
- [ ] `IvrSystemAdmin` page created and routed
- [ ] Telnyx Call Control webhook URL registered
- [ ] Facility record created with `telnyx_number` and `is_active: true`
- [ ] Menu options configured with correct `target_phone_number`
- [ ] Audio files uploaded to Supabase and URLs set in the app
- [ ] Live call test passed ✓

---

*This guide replicates the production IVR system as of April 2026.*