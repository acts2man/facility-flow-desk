import React from 'react';
import { Check } from 'lucide-react';

export default function WizardProgress({ currentStep, totalSteps, steps }) {
  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        {steps.map((step, index) => {
          const isCompleted = step.id < currentStep;
          const isActive = step.id === currentStep;

          return (
            <React.Fragment key={step.id}>
              {/* Step Circle */}
              <div
                className={`flex items-center justify-center w-8 h-8 rounded-full transition-all ${
                  isCompleted
                    ? 'bg-emerald-600 text-white'
                    : isActive
                      ? 'bg-primary text-primary-foreground ring-2 ring-primary/30'
                      : 'bg-muted text-muted-foreground'
                }`}
              >
                {isCompleted ? (
                  <Check className="w-4 h-4" />
                ) : (
                  <span className="text-xs font-semibold">{step.id}</span>
                )}
              </div>

              {/* Connector Line */}
              {index < steps.length - 1 && (
                <div
                  className={`flex-1 h-1 mx-2 rounded transition-all ${
                    isCompleted ? 'bg-emerald-600' : 'bg-muted'
                  }`}
                />
              )}
            </React.Fragment>
          );
        })}
      </div>

      {/* Step Labels */}
      <div className="flex justify-between gap-2">
        {steps.map((step) => (
          <div key={step.id} className="flex-1 text-center">
            <p className="text-xs font-medium text-foreground">{step.title}</p>
          </div>
        ))}
      </div>
    </div>
  );
}