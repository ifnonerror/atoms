import React from "react";
import { THEMES, type ThemeIdValue } from "../themes.js";
export function ThemePicker({
  value,
  disabled = false,
  onChange,
}: {
  value: ThemeIdValue | "";
  disabled?: boolean;
  onChange: (value: ThemeIdValue | "") => void;
}) {
  return (
    <label className="theme-choice">
      演示主题
      <select
        aria-label="演示主题"
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as ThemeIdValue | "")}
      >
        <option value="">保持当前 / 自动选择</option>
        {Object.entries(THEMES).map(([id, theme]) => (
          <option key={id} value={id}>
            {theme.name}
          </option>
        ))}
      </select>
      <small>随下次生成或修改保存</small>
    </label>
  );
}
