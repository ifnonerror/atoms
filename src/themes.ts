import { z } from "zod";
import type { DeckData } from "./schema.js";

/** Product presets; serialized in each immutable Deck, not inferred during export. */
export const THEMES = {
  forest: {
    name: "森绿",
    background: "#142218",
    foreground: "#F3F5EE",
    accent: "#CDEC9F",
  },
  paper: {
    name: "纸白",
    background: "#FAF8F2",
    foreground: "#242B24",
    accent: "#325B33",
  },
  midnight: {
    name: "午夜蓝",
    background: "#111D32",
    foreground: "#EFF4FF",
    accent: "#9AC7FF",
  },
} as const satisfies Record<string, DeckData["theme"]>;
export const ThemeId = z.enum(["forest", "paper", "midnight"]);
export type ThemeIdValue = z.infer<typeof ThemeId>;
export function applyTheme(deck: DeckData, themeId: ThemeIdValue): DeckData {
  return { ...deck, theme: { ...THEMES[themeId] } };
}
