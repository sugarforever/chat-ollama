import { defineDoc, defineDocFamily } from "@earendil-works/pi-durable";
// Only the fields consumed by the offline v1 importer. No task definitions.
type Goal = {
  id: string;
  originalText: string;
  providerId: string;
  modelId: string;
  createdAt: number;
  deadlineAt: number | null;
  lifecycle: string;
  agreement: {
    objective: string;
    criteria: string[];
    schedule: { timezone: string } | null;
  } | null;
};
type Artifact = { goalId: string; content: string };
type Activity = { summary: string };
type GoalState = { goal: Goal | null; artifacts: number; activities: number };
export const Goals = defineDocFamily<GoalState, null>({
  kind: "app.goal",
  scope: "session",
  family: true,
  version: 1,
  initial: () => ({ goal: null, artifacts: 0, activities: 0 }),
  checkpointWhen: () => true,
});
export const GoalIndex = defineDoc({
  kind: "app.goal-index",
  scope: "session",
  version: 1,
  initial: () => ({ ids: [] as string[] }),
  checkpointWhen: () => true,
});
export const Artifacts = defineDocFamily<{ value: Artifact | null }, null>({
  kind: "app.goal-artifact",
  scope: "session",
  family: true,
  version: 1,
  initial: () => ({ value: null }),
  checkpointWhen: () => true,
});
export const Activities = defineDocFamily<{ value: Activity | null }, null>({
  kind: "app.goal-activity",
  scope: "session",
  family: true,
  version: 1,
  initial: () => ({ value: null }),
  checkpointWhen: () => true,
});
