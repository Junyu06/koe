export interface TranscriptionApiKeys {
  openaiApiKey: string;
  groqApiKey: string;
  xaiApiKey: string;
  mistralApiKey: string;
  sarvamApiKey: string;
  geminiApiKey: string;
  tinfoilApiKey: string;
  deepgramApiKey: string;
  assemblyaiApiKey: string;
  elevenlabsApiKey: string;
  cohereApiKey: string;
  openrouterApiKey: string;
  zoomScribeApiKey?: string;
  customTranscriptionApiKey?: string;
}

export function getTranscriptionApiKey(provider: string, keys: TranscriptionApiKeys): string {
  switch (provider) {
    case "openai":
      return keys.openaiApiKey;
    case "groq":
      return keys.groqApiKey;
    case "xai":
      return keys.xaiApiKey;
    case "sarvam":
      return keys.sarvamApiKey;
    case "mistral":
      return keys.mistralApiKey;
    case "gemini":
      return keys.geminiApiKey;
    case "tinfoil":
      return keys.tinfoilApiKey;
    case "deepgram":
      return keys.deepgramApiKey;
    case "assemblyai":
      return keys.assemblyaiApiKey;
    case "elevenlabs":
      return keys.elevenlabsApiKey;
    case "cohere":
      return keys.cohereApiKey;
    case "openrouter":
      return keys.openrouterApiKey;
    case "zoom":
      return keys.zoomScribeApiKey || "";
    case "custom":
      return keys.customTranscriptionApiKey || "";
    default:
      return "";
  }
}
