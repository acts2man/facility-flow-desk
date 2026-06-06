import React from 'react';
import { Badge } from '@/components/ui/badge';
import { Phone, Zap } from 'lucide-react';

const ACTION_ICONS = {
  dial: Phone,
  transfer: Phone,
  hangup: Zap,
  submenu: Zap,
};

const ACTION_COLORS = {
  dial: 'bg-blue-100 border-blue-400 text-blue-900',
  transfer: 'bg-blue-100 border-blue-400 text-blue-900',
  hangup: 'bg-red-100 border-red-400 text-red-900',
  submenu: 'bg-purple-100 border-purple-400 text-purple-900',
};

export default function IvrFlowNode({ option, onClick }) {
  const ActionIcon = ACTION_ICONS[option.action_type] || Phone;
  const colorClass = ACTION_COLORS[option.action_type] || 'bg-gray-100 border-gray-400 text-gray-900';

  return (
    <button
      onClick={onClick}
      className={`w-full h-full rounded-lg border-2 transition-all hover:shadow-md active:scale-95 cursor-pointer flex flex-col items-center justify-center p-2 ${colorClass} group hover:border-opacity-100 border-opacity-60`}
    >
      {/* Digit Badge */}
      <Badge className="mb-1 text-xs font-bold bg-primary/80 text-primary-foreground">
        {option.digit}
      </Badge>

      {/* Label */}
      <p className="text-xs font-semibold text-center line-clamp-2 leading-tight">
        {option.label}
      </p>

      {/* Icon */}
      <ActionIcon className="w-3 h-3 mt-1 opacity-70" />

      {/* Target indicator */}
      {option.target_number && (
        <p className="text-xs opacity-70 mt-1 font-mono truncate max-w-full">
          {option.target_number.substring(0, 8)}...
        </p>
      )}
    </button>
  );
}