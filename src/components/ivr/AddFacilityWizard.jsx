import React, { useState, useMemo } from 'react';
import { useMutation, useQueryClient, useQuery } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/components/ui/use-toast';
import { ChevronRight, ChevronLeft, Plus } from 'lucide-react';
import WizardStep1BasicInfo from './wizard/WizardStep1BasicInfo';
import WizardStep2Routing from './wizard/WizardStep2Routing';
import WizardStep3Audio from './wizard/WizardStep3Audio';
import WizardStep4Confirm from './wizard/WizardStep4Confirm';
import WizardProgress from './wizard/WizardProgress';

const STEPS = [
  { id: 1, title: 'Basic Information', description: 'Facility name and Telnyx number' },
  { id: 2, title: 'Routing Setup', description: 'Configure routing numbers' },
  { id: 3, title: 'Audio Setup', description: 'Upload welcome and menu audio' },
  { id: 4, title: 'Confirm', description: 'Review and create' },
];

export default function AddFacilityWizard({ open, onOpenChange }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [currentStep, setCurrentStep] = useState(1);
  const [formData, setFormData] = useState({
    // Step 1
    name: '',
    telnyx_number: '',
    // Step 2
    placement_number: '',
    home_number: '',
    // Step 3
    welcome_audio_url: '',
    invalid_option_audio_url: '',
  });
  const [errors, setErrors] = useState({});

  const { data: existingFacilities = [] } = useQuery({
    queryKey: ['facilities-for-validation'],
    queryFn: async () => {
      const res = await base44.functions.invoke('getFacilitiesFunction', { isActive: false });
      return res.data.facilities || [];
    },
  });

  const createFacilityMutation = useMutation({
    mutationFn: async (data) => {
      return await base44.functions.invoke('createFacilityWithDefaultsFunction', data);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['ivr-facilities'] });
      qc.invalidateQueries({ queryKey: ['facilities-for-validation'] });
      toast({ title: 'Facility created successfully!' });
      handleClose();
    },
    onError: (err) => toast({ title: 'Error', description: err.message, variant: 'destructive' }),
  });

  const handleClose = () => {
    setCurrentStep(1);
    setFormData({
      name: '',
      telnyx_number: '',
      placement_number: '',
      home_number: '',
      welcome_audio_url: '',
      invalid_option_audio_url: '',
    });
    setErrors({});
    onOpenChange(false);
  };

  const handleNext = () => {
    if (validateStep(currentStep)) {
      setCurrentStep(currentStep + 1);
      window.scrollTo(0, 0);
    }
  };

  const handlePrev = () => {
    setCurrentStep(currentStep - 1);
    window.scrollTo(0, 0);
  };

  const validateStep = (step) => {
    const newErrors = {};

    if (step === 1) {
      if (!formData.name.trim()) {
        newErrors.name = 'Facility name is required';
      }
      if (!formData.telnyx_number.trim()) {
        newErrors.telnyx_number = 'Telnyx number is required';
      } else {
        const e164Regex = /^\+[1-9]\d{1,14}$/;
        const cleaned = formData.telnyx_number.replace(/\D/g, '');
        if (!e164Regex.test(`+${cleaned}`) && !e164Regex.test(`+1${cleaned}`)) {
          newErrors.telnyx_number = 'Invalid E.164 format (e.g., +19165551234)';
        }
      }
      // Check uniqueness
      if (existingFacilities.some((f) => f.telnyx_number === formData.telnyx_number)) {
        newErrors.telnyx_number = 'This Telnyx number is already in use';
      }
    }

    if (step === 2) {
      // Validate routing numbers if provided
      const e164Regex = /^\+[1-9]\d{1,14}$/;
      ['placement_number', 'home_number'].forEach((field) => {
        if (formData[field]) {
          const cleaned = formData[field].replace(/\D/g, '');
          if (cleaned && !e164Regex.test(`+${cleaned}`) && !e164Regex.test(`+1${cleaned}`)) {
            newErrors[field] = 'Invalid E.164 format';
          }
        }
      });
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = () => {
    if (!validateStep(4)) return;

    createFacilityMutation.mutate({
      name: formData.name,
      telnyx_number: formData.telnyx_number,
      placement_number: formData.placement_number || null,
      home_number: formData.home_number || null,
      welcome_audio_url: formData.welcome_audio_url || null,
      invalid_option_audio_url: formData.invalid_option_audio_url || null,
    });
  };

  const canProceed = useMemo(() => {
    if (currentStep === 1) {
      return formData.name.trim() && formData.telnyx_number.trim();
    }
    return true;
  }, [currentStep, formData]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Plus className="w-5 h-5" />
            Add New Facility
          </DialogTitle>
          <DialogDescription>
            {STEPS[currentStep - 1].description}
          </DialogDescription>
        </DialogHeader>

        {/* Progress Indicator */}
        <WizardProgress currentStep={currentStep} totalSteps={STEPS.length} steps={STEPS} />

        {/* Step Content */}
        <div className="space-y-6 py-4">
          {currentStep === 1 && (
            <WizardStep1BasicInfo
              formData={formData}
              setFormData={setFormData}
              errors={errors}
            />
          )}

          {currentStep === 2 && (
            <WizardStep2Routing
              formData={formData}
              setFormData={setFormData}
              errors={errors}
            />
          )}

          {currentStep === 3 && (
            <WizardStep3Audio
              formData={formData}
              setFormData={setFormData}
            />
          )}

          {currentStep === 4 && (
            <WizardStep4Confirm formData={formData} />
          )}
        </div>

        {/* Navigation */}
        <DialogFooter className="flex items-center justify-between gap-3">
          <Button
            variant="outline"
            onClick={handlePrev}
            disabled={currentStep === 1}
          >
            <ChevronLeft className="w-4 h-4 mr-1" />
            Back
          </Button>

          <div className="text-xs text-muted-foreground">
            Step {currentStep} of {STEPS.length}
          </div>

          {currentStep < STEPS.length ? (
            <Button onClick={handleNext} disabled={!canProceed}>
              Next
              <ChevronRight className="w-4 h-4 ml-1" />
            </Button>
          ) : (
            <Button
              onClick={handleSubmit}
              disabled={createFacilityMutation.isPending}
              className="min-w-[120px]"
            >
              {createFacilityMutation.isPending ? 'Creating...' : 'Create Facility'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}