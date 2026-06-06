import React, { useMemo } from 'react';
import IvrFlowNode from './IvrFlowNode';

const START_X = 50;
const START_Y = 50;
const NODE_WIDTH = 140;
const NODE_HEIGHT = 80;
const VERTICAL_SPACING = 120;
const HORIZONTAL_SPACING = 220;

export default function IvrFlowCanvas({ facility, options, onNodeClick, containerRef }) {
  // Calculate node positions
  const nodePositions = useMemo(() => {
    const positions = new Map();

    // Start node
    positions.set('start', { x: START_X, y: START_Y });

    // Option nodes in a row below start
    options.forEach((option, index) => {
      positions.set(option.id, {
        x: START_X + index * HORIZONTAL_SPACING,
        y: START_Y + VERTICAL_SPACING,
      });
    });

    return positions;
  }, [options]);

  const startPos = nodePositions.get('start');
  const optionPositions = options.map((opt) => ({
    ...opt,
    pos: nodePositions.get(opt.id),
  }));

  // Calculate SVG dimensions
  const svgWidth = options.length > 0 ? START_X + (options.length - 1) * HORIZONTAL_SPACING + NODE_WIDTH + 40 : 400;
  const svgHeight = START_Y + VERTICAL_SPACING + NODE_HEIGHT + 40;

  return (
    <div className="relative w-full inline-block min-w-full">
      {/* SVG for connection lines */}
      <svg
        className="absolute inset-0 pointer-events-none"
        width={svgWidth}
        height={svgHeight}
        style={{ background: 'transparent' }}
      >
        {/* Lines from start to options */}
        {optionPositions.map((opt) => (
          <g key={`line-${opt.id}`}>
            {/* Vertical line down from start */}
            <line
              x1={startPos.x + NODE_WIDTH / 2}
              y1={startPos.y + NODE_HEIGHT}
              x2={startPos.x + NODE_WIDTH / 2}
              y2={opt.pos.y - 20}
              stroke="hsl(var(--primary) / 0.3)"
              strokeWidth="2"
            />
            {/* Horizontal line to option */}
            <line
              x1={startPos.x + NODE_WIDTH / 2}
              y1={opt.pos.y - 20}
              x2={opt.pos.x + NODE_WIDTH / 2}
              y2={opt.pos.y - 20}
              stroke="hsl(var(--primary) / 0.3)"
              strokeWidth="2"
            />
            {/* Vertical line down to option */}
            <line
              x1={opt.pos.x + NODE_WIDTH / 2}
              y1={opt.pos.y - 20}
              x2={opt.pos.x + NODE_WIDTH / 2}
              y2={opt.pos.y}
              stroke="hsl(var(--primary) / 0.3)"
              strokeWidth="2"
            />
            {/* Arrow indicator */}
            <circle
              cx={opt.pos.x + NODE_WIDTH / 2}
              cy={opt.pos.y - 25}
              r="3"
              fill="hsl(var(--primary))"
            />
          </g>
        ))}
      </svg>

      {/* Nodes container */}
      <div className="relative" style={{ width: svgWidth, height: svgHeight }}>
        {/* Start Node */}
        <div
          className="absolute"
          style={{
            left: startPos.x,
            top: startPos.y,
            width: NODE_WIDTH,
            height: NODE_HEIGHT,
          }}
        >
          <div className="w-full h-full bg-gradient-to-br from-emerald-100 to-emerald-50 border-2 border-emerald-600 rounded-lg flex flex-col items-center justify-center cursor-default shadow-sm">
            <p className="text-xs font-bold text-emerald-900">Incoming Call</p>
            <p className="text-xs text-emerald-700 mt-1.5">{facility.telnyx_number}</p>
          </div>
        </div>

        {/* Option Nodes */}
        {optionPositions.map((opt) => (
          <div
            key={opt.id}
            className="absolute"
            style={{
              left: opt.pos.x,
              top: opt.pos.y,
              width: NODE_WIDTH,
              height: NODE_HEIGHT,
            }}
          >
            <IvrFlowNode
              option={opt}
              onClick={() => onNodeClick(opt)}
            />
          </div>
        ))}
      </div>
    </div>
  );
}