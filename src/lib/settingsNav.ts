import { plansBillingTarget } from "../helpers/settingsTargets.js";

export type SettingsSectionType =
  "general" | "hotkeys" | "speechToText" | "llms" | "visionModel" | "privacyData" | "system";

export type SettingsNavGroup = "account" | "aiModels" | "system";

export interface SettingsNavEntry {
  id: SettingsSectionType;
  group: SettingsNavGroup;
}

// The old AI Models sidebar had four items (transcription, meetings,
// intelligence, agentMode) — they now collapse into two: speechToText + llms.
// Legacy deep-links land on the matching sub-tab via LEGACY_SUB_TAB.
// "dictationAgent" (the Home GPU banner) and "noteFormatting" (a note action's
// error toast) are live deep-links, not legacy aliases.
export const SECTION_ALIASES: Record<string, SettingsSectionType> = {
  aiModels: "llms",
  agentConfig: "llms",
  agentMode: "llms",
  dictationAgent: "llms",
  intelligence: "llms",
  meetings: "llms",
  noteFormatting: "llms",
  prompts: "llms",
  transcription: "speechToText",
  uploadTranscription: "speechToText",
  noteRecording: "speechToText",
  softwareUpdates: "system",
  privacy: "privacyData",
  permissions: "privacyData",
  developer: "system",
};

export const LEGACY_SUB_TAB: Record<string, string> = {
  transcription: "dictation",
  uploadTranscription: "upload",
  noteRecording: "noteRecording",
  dictationAgent: "dictationCleanup",
  meetings: "noteFormatting",
  noteFormatting: "noteFormatting",
  intelligence: "dictationCleanup",
  agentMode: "dictationCleanup",
  agentConfig: "dictationCleanup",
  aiModels: "dictationCleanup",
  prompts: "dictationCleanup",
};

export function buildSettingsNav(): SettingsNavEntry[] {
  return [
    { id: "general", group: "account" },
    { id: "hotkeys", group: "account" },
    { id: "speechToText", group: "aiModels" },
    { id: "llms", group: "aiModels" },
    { id: "visionModel", group: "aiModels" },
    { id: "privacyData", group: "system" },
    { id: "system", group: "system" },
  ];
}

export type PlansBillingRequest = { kind: "personal" } | { kind: "workspace"; workspaceId: string };

export function resolveSettingsSection(
  requested: string | undefined,
  available: SettingsNavEntry[]
): SettingsSectionType {
  if (!requested) return "general";
  const section = SECTION_ALIASES[requested] ?? requested;
  if (available.some((entry) => entry.id === section)) return section as SettingsSectionType;
  return "general";
}

export type WorkspacePlanSection = `plansBilling:workspace:${string}`;

// plansBillingTarget is untyped JS (shared with main); this gives openSettingsSection its literal.
export function workspacePlanSection(workspaceId: string): WorkspacePlanSection {
  return plansBillingTarget(workspaceId) as WorkspacePlanSection;
}
