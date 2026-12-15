import { describe, expect, it } from "vitest";
import { writeDrawingStyle, readDrawingStyles } from "../src/infrastructure/tradingview/drawing-styles";
import {
  defaultFillStyle,
  mergeToolStyles,
  overridesFromStyles,
  parseColor,
  readToolStyles,
  styleFromProperties,
  transparencyForOpacity,
  writeToolStyle,
} from "../src/infrastructure/tradingview/tool-styles";

const memory = () => {
  const bag = new Map<string, unknown>();
  return {
    get<T>(key: string, fallback: T): T {
      return bag.has(key) ? (bag.get(key) as T) : fallback;
    },
    set(key: string, value: unknown) {
      bag.set(key, value);
    },
  };
};

describe("tool color memory", () => {
  it("opens a rectangle at 25% opacity", () => {
    expect(transparencyForOpacity(25)).toBe(75);
    expect(defaultFillStyle().transparency).toBe(75);
    const overrides = overridesFromStyles({});
    expect(overrides["linetoolrectangle.transparency"]).toBe(75);
    expect(overrides["linetoolrectangle.fillBackground"]).toBe(true);
  });

  it("reads the color and the opacity out of the picker", () => {
    const style = styleFromProperties({
      color: "rgba(244, 143, 177, 0.25)",
      backgroundColor: "#f48fb1",
      fillBackground: true,
    });
    expect(style?.color).toBe("#f48fb1");
    expect(style?.transparency).toBe(75);
    expect(parseColor("#abc")?.hex).toBe("#aabbcc");
  });

  it("keeps the opacity when a later edit only changes the color", () => {
    const storage = memory();
    writeToolStyle(storage, "rectangle", { color: "#f48fb1", transparency: 75, fillBackground: true }, 10);
    writeToolStyle(storage, "rectangle", { color: "#2962ff" }, 20);
    expect(readToolStyles(storage).rectangle?.color).toBe("#2962ff");
    expect(readToolStyles(storage).rectangle?.transparency).toBe(75);
    expect(readToolStyles(storage).rectangle?.fillBackground).toBe(true);
  });

  it("keeps the color after it is written", () => {
    const storage = memory();
    writeToolStyle(storage, "rectangle", { color: "#f48fb1", backgroundColor: "#f48fb1", transparency: 75 }, 10);
    expect(readToolStyles(storage).rectangle?.color).toBe("#f48fb1");
    expect(readToolStyles(storage).rectangle?.transparency).toBe(75);
    const overrides = overridesFromStyles(readToolStyles(storage));
    expect(overrides["linetoolrectangle.color"]).toBe("#f48fb1");
    expect(overrides["linetoolrectangle.transparency"]).toBe(75);
  });

  it("keeps the later color when two computers saved the tool", () => {
    const merged = mergeToolStyles(
      { rectangle: { color: "#f48fb1", transparency: 75, at: 10 } },
      { rectangle: { color: "#2962ff", transparency: 75, at: 20 } },
    );
    expect(merged.rectangle?.color).toBe("#2962ff");
  });

  it("does not let a later poll put the factory color back", () => {
    const storage = memory();
    writeDrawingStyle(storage, "rect-1", "XAUUSD", { color: "#f48fb1", transparency: 75 }, { user: true });
    writeDrawingStyle(storage, "rect-1", "XAUUSD", { color: "#ffeb3b", transparency: 0 });
    writeDrawingStyle(storage, "rect-1", "XAUUSD", { color: "#2962ff", transparency: 40 }, { user: true });
    expect(readDrawingStyles(storage)["rect-1"]?.props.color).toBe("#2962ff");
    writeDrawingStyle(storage, "rect-1", "XAUUSD", { color: "#ffeb3b", transparency: 0 });
    expect(readDrawingStyles(storage)["rect-1"]?.props.color).toBe("#2962ff");
    expect(readDrawingStyles(storage)["rect-1"]?.props.transparency).toBe(40);
  });
});
