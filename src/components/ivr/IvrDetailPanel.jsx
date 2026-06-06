import React from 'react';
import { Phone } from 'lucide-react';
import IvrFacilityOverview from './IvrFacilityOverview';
import IvrAudioConfiguration from './IvrAudioConfiguration';
import IvrRoutingNumbers from './IvrRoutingNumbers';

import IvrFlowBuilder from './IvrFlowBuilder';

export default function IvrDetailPanel({ facility, onRefresh }) {
  if (!facility) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-center">
        <Phone className="w-12 h-12 text-muted-foreground/40 mb-3" />
        <p className="text-sm font-medium text-muted-foreground">Select a facility to manage IVR settings</p>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col gap-4 overflow-y-auto">
      <IvrFacilityOverview facility={facility} onUpdate={onRefresh} />
      <IvrFlowBuilder facility={facility} />
      <IvrAudioConfiguration facility={facility} />
      <IvrRoutingNumbers facility={facility} onUpdate={onRefresh} />
    </div>
  );
}