#!/usr/bin/env node
// Print the scheduled-task prompt: node scripts/agent/routine-prompt.mjs
import { routinePrompt } from "./lib/routinePrompt.mjs";
process.stdout.write(routinePrompt() + "\n");
