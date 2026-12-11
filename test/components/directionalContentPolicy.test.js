const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const repoRoot = path.join(__dirname, "../..");

function source(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
}

test("dynamic prose and identity values keep their own direction", () => {
  const expectations = [
    [
      "src/components/dictation/LiveTranscriptPanel.tsx",
      /<p\s+dir="auto"[\s\S]*?\{shimmerParts\.settled\}/,
    ],
    ["src/components/ui/TranscriptionItem.tsx", /<p\s+dir="auto"[\s\S]*?\{item\.text\}/],
    ["src/components/ui/TranscriptionItem.tsx", /<p\s+dir="auto"[^>]*>\s*\{rawText\}/],
    ["src/components/CommandSearch.tsx", /<p\s+dir="auto"[^>]*>\s*\{transcript\.text\}/],
    [
      "src/components/dictionary/DictionaryWordList.tsx",
      /<span\s+dir="auto"[^>]*>\s*\{row\.word\}/,
    ],
    [
      "src/components/dictionary/DictionaryWordList.tsx",
      /<span\s+dir="auto"[^>]*>\s*\{row\.otherLists > 0[\s\S]*?: row\.badge\}/,
    ],
    [
      "src/components/dictionary/DictionaryListPicker.tsx",
      /<span\s+dir="auto"[^>]*>\s*\{entry\.label\}/,
    ],
    ["src/components/SnippetsView.tsx", /<span\s+dir="auto"[^>]*>\s*\{snippet\.trigger\}/],
    ["src/components/SnippetsView.tsx", /<span\s+dir="auto"[^>]*>\s*\{snippet\.replacement\}/],
    ["src/components/EmailVerificationStep.tsx", /<span\s+dir="ltr"[^>]*>\s*\{email\}/],
    [
      "src/components/SettingsPage.tsx",
      /<p\s+dir="auto"[^>]*>\s*\{user\.name \|\| t\("settingsPage\.account\.user"\)\}/,
    ],
    ["src/components/SettingsPage.tsx", /<bdi dir="ltr">\{user\.email\}<\/bdi>/],
    [
      "src/components/settings/WorkspaceMembersTab.tsx",
      /<p\s+dir="auto"[^>]*>\s*<HighlightMatch\s+text=\{member\.name \|\| member\.email\}/,
    ],
    [
      "src/components/settings/WorkspaceMembersTab.tsx",
      /<p\s+dir="auto"[^>]*>\s*\{request\.name \?\? request\.email\}/,
    ],
  ];

  for (const [file, pattern] of expectations) {
    assert.match(source(file), pattern, `${file} lost its content-direction policy`);
  }
});

test("technical output values remain LTR inside an Arabic document", () => {
  const expectations = [
    ["src/components/DeveloperSection.tsx", /<code\s+dir="ltr"[\s\S]*?\{logPath\}/],
    [
      "src/components/TestConnectionButton.tsx",
      /<code\s+dir="ltr"[^>]*>\s*\{errorInfo\.copyCommand\}/,
    ],
    ["src/components/ui/TechnicalErrorDetails.tsx", /<pre\s+dir="ltr"[\s\S]*?\{text\}/],
    ["src/components/ui/NixOsPasteInfo.tsx", /<div\s+dir="ltr"[\s\S]*?<pre/],
    ["src/components/ui/CopyableCommand.tsx", /<div\s+dir="ltr"[\s\S]*?\{command\}/],
    [
      "src/components/settings/WorkspaceBillingCard.tsx",
      /<span\s+dir="ltr"[^>]*>\s*\{seatsUsed\} \/ \{seatsTotal\}/,
    ],
    [
      "src/components/settings/WorkspaceMembersTab.tsx",
      /<bdi dir="ltr">\s*<HighlightMatch text=\{member\.email\}/,
    ],
    [
      "src/components/settings/WorkspaceInvitationsTab.tsx",
      /<bdi dir="ltr">\{invitation\.email\}<\/bdi>/,
    ],
    [
      "src/components/EnterpriseProviderConfig.tsx",
      /<select\s+dir="ltr"\s+value=\{store\.bedrockRegion\}/,
    ],
    [
      "src/components/EnterpriseProviderConfig.tsx",
      /<select\s+dir="ltr"\s+value=\{store\.vertexLocation\}/,
    ],
    ["src/components/ui/SidebarModal.tsx", /<span\s+dir="ltr"[\s\S]*?v\{version\}/],
    ["src/components/ui/ModelCardList.tsx", /<span\s+dir="ltr"[\s\S]*?\{model\.label\}/],
    [
      "src/components/onboarding/ProviderSetupStep.tsx",
      /<span\s+dir="ltr">\s*\{models\.find\([^{}]*?=== (\w+)\)\?\.name \?\? \1\}\s*<\/span>/,
    ],
    [
      "src/components/onboarding/RequiredModelDownloadStep.tsx",
      /<span\s+dir="ltr"[\s\S]*?\{info\?\.name \?\? modelId\}/,
    ],
    ["src/components/TranscriptionModelPicker.tsx", /<p\s+dir="ltr"[^>]*>\s*\{gpuFailReason\}/],
  ];

  for (const [file, pattern] of expectations) {
    assert.match(source(file), pattern, `${file} lost its LTR technical-output isolation`);
  }
});

test("localized sentences isolate technical interpolations without changing word order", () => {
  const expectations = [
    [
      "src/components/ControlPanel.tsx",
      /<BidiInterpolatedText[\s\S]*?updateRequiredByOrg\.description[\s\S]*?value=\{policyMinAppVersion\}/,
    ],
    [
      "src/components/settings/HotkeysSection.tsx",
      /<BidiInterpolatedText[\s\S]*?hyprlandConfigWriteWarningDescription[\s\S]*?value=\{hyprlandConfigStatus\.path\}/,
    ],
    [
      "src/components/settings/HotkeysSection.tsx",
      /<BidiInterpolatedText[\s\S]*?resetToDefault[\s\S]*?value=\{formatHotkeyLabel\(effectiveDefaultHotkey\)\}/,
    ],
    [
      "src/components/settings/HotkeysSection.tsx",
      /<BidiInterpolatedText[\s\S]*?gnomeHoldReleaseHint[\s\S]*?value=\{formatHotkeyLabel\(gnomeHoldReleaseKey\)\}/,
    ],
    [
      "src/components/settings/SystemUpdates.tsx",
      /<BidiInterpolatedText[\s\S]*?updates\.whatsNew[\s\S]*?value=\{updateInfo\?\.version\}/,
    ],
  ];

  for (const [file, pattern] of expectations) {
    const text = source(file);
    assert.match(text, pattern, `${file} lost a bidi-isolated technical interpolation`);
    assert.match(text, /BIDI_VALUE_TOKEN/, `${file} must interpolate with the stable marker`);
  }
});

test("direction-sensitive transient motion mirrors in RTL", () => {
  assert.match(
    source("src/components/dictation/LiveTranscriptPanel.tsx"),
    /pointer-events-none translate-x-2 rtl:-translate-x-2 opacity-0/,
    "LiveTranscriptPanel controls must retreat toward the document end"
  );
});

test("user-authored names and previews detect direction at their display boundary", () => {
  const expectations = [
    ["src/components/DictionaryView.tsx", /<span\s+dir="auto"[^>]*>\s*\{agentName\}/],
    ["src/components/notes/CreateSpaceDialog.tsx", /<span\s+dir="auto"[^>]*>\s*\{item\.name\}/],
    ["src/components/notes/CreateSpaceDialog.tsx", /<p\s+dir="auto"[^>]*>\s*\{workspace\.name\}/],
    ["src/components/notes/SpaceMembersTable.tsx", /<span\s+dir="auto"[^>]*>\s*\{member\.name\}/],
    ["src/components/notes/SpaceMembersTable.tsx", /<span\s+dir="auto"[^>]*>\s*\{team\.name\}/],
    ["src/components/notes/SpaceMembersTable.tsx", /<span\s+dir="auto"[^>]*>\s*\{row\.teamName\}/],
    // The page shows the name only in its input.
    [
      "src/components/settings/WorkspaceGeneralSection.tsx",
      /<Input\s+id=\{nameId\}\s+dir="auto"\s+value=\{name\}/,
    ],
  ];

  for (const [file, pattern] of expectations) {
    assert.match(source(file), pattern, `${file} lost a dynamic-content direction boundary`);
  }
});
