export const EXAMPLES = [
  "Which berth has the longest average delay?",
  "How many tons of grain were moved?",
  "Which vessels cannot fit in North 2?",
  "Average delay by flag",
  "Which five vessels waited the longest?",
] as const;

/** Fixed question for the load run so the slider measures the queue, not the planner. */
export const LOAD_QUESTION = EXAMPLES[0];
