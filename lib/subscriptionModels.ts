import type { ModelInfo } from "../types";
import type { SubscriptionProviderId } from "./subscriptionHost";

/**
 * The choices in the model menu that a plan pays for, beside the OpenRouter models of
 * data/models-registry.json5. They are kept out of that catalog because they exist only
 * where the host can run the provider's program, and the person has chosen that plan (see
 * setPlanInUse).
 */
export interface SubscriptionModelInfo extends ModelInfo {
  subscriptionProvider: SubscriptionProviderId;
  /**
   * The OpenRouter model of the same family. A tool that is not offered on that model, because
   * the family is not good at the tool's job, is not offered on this one either.
   */
  sameFamilyAs: string;
}

export const SUBSCRIPTION_MODELS: readonly SubscriptionModelInfo[] = [
  {
    id: "subscription/chatgpt",
    subscriptionProvider: "chatgpt",
    sameFamilyAs: "openai/gpt-image-2.5-sunburst",
    // Codex names the model that made each image, and offers no other.
    name: "GPT Image 2",
    description:
      "Made by ChatGPT through the Codex program on this computer. You cannot choose the size or the quality.",
    choosesOutputSize: true,
    // An edit that names no shape comes back in its picture's own. Asked in words for the nearest
    // shape of the list below, it is redrawn to that.
    keepsSourceShape: true,
    // Codex takes no shape, so the prompt asks for one of these in words.
    supportedAspectRatios: ["2:3", "3:4", "9:16", "1:1", "4:3", "3:2", "16:9", "21:9"],
    // The limit of Codex's image tool, which counts the image being edited.
    maxInputImages: 5,
  },
  {
    id: "subscription/google",
    subscriptionProvider: "google",
    sameFamilyAs: "google/gemini-nano-banana-3",
    // Antigravity does not say which image model it uses.
    name: "Google Antigravity",
    description:
      "Made by Google through the Antigravity program on this computer. Images are about 1000 pixels wide, and cannot have a transparent background.",
    choosesOutputSize: true,
    // As for the OpenRouter model of this family (see keepsSourceShape there). An edit through
    // Antigravity of a 1536x1024 picture came back 1248x832.
    keepsSourceShape: true,
    supportedAspectRatios: ["9:16", "2:3", "3:4", "4:5", "1:1", "5:4", "4:3", "3:2", "16:9"],
  },
];

export const getSubscriptionModel = (
  modelId: string | null | undefined,
): SubscriptionModelInfo | null =>
  SUBSCRIPTION_MODELS.find((model) => model.id === (modelId ?? "").trim()) ?? null;

let planInUse: SubscriptionProviderId | null = null;

/**
 * Say which plan the person makes images with, or null for OpenRouter. The workspace does. The
 * tools then offer that plan's model and no other, or OpenRouter's models and no plan's.
 */
export const setPlanInUse = (provider: SubscriptionProviderId | null) => {
  planInUse = provider;
};

export const getPlanInUse = (): SubscriptionProviderId | null => planInUse;
