export const RESULT_TABS = ["preview", "research", "code", "checks"] as const;
export type ResultTab = (typeof RESULT_TABS)[number];
/** WAI-ARIA horizontal tabs: selection follows focus, wraps at both ends. */
export function nextResultTab(
  current: ResultTab,
  key: string,
): ResultTab | null {
  const index = RESULT_TABS.indexOf(current);
  if (key === "Home") return RESULT_TABS[0];
  if (key === "End") return RESULT_TABS[RESULT_TABS.length - 1];
  if (key !== "ArrowLeft" && key !== "ArrowRight") return null;
  return RESULT_TABS[
    (index + (key === "ArrowRight" ? 1 : -1) + RESULT_TABS.length) %
      RESULT_TABS.length
  ];
}
