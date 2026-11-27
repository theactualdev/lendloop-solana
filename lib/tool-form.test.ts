import { describe, expect, it } from "vitest";
import { DESCRIPTION_MAX, NAME_MAX, NAME_MIN, hasErrors, lamportsToSolText, solToLamports, validateTool } from "./tool-form";

const ok = { name: "Pole saw", category: "garden", condition: "good", description: "Reaches 4 m.", deposit: "0.05" };

describe("validateTool", () => {
  it("mirrors the Convex limits", () => {
    expect([NAME_MIN, NAME_MAX, DESCRIPTION_MAX]).toEqual([2, 60, 280]);
  });
  it("accepts valid input and an empty description", () => {
    expect(validateTool(ok)).toEqual({});
    expect(hasErrors(validateTool({ ...ok, description: "" }))).toBe(false);
  });
  it("trims before measuring the name", () => {
    expect(validateTool({ ...ok, name: "  a  " }).name).toBeDefined();
    expect(validateTool({ ...ok, name: "  ab  " }).name).toBeUndefined();
    expect(validateTool({ ...ok, name: "   " }).name).toBeDefined();
  });
  it("cleans the name the way the server does before measuring it", () => {
    expect(validateTool({ ...ok, name: "\u0000a\u0007" }).name).toBeDefined();
    expect(validateTool({ ...ok, name: "a\u0000b" }).name).toBeUndefined();
    expect(validateTool({ ...ok, name: "\t\n" }).name).toBeDefined();
  });
  it("name bounds are 2 and 60", () => {
    expect(validateTool({ ...ok, name: "a" }).name).toBeDefined();
    expect(validateTool({ ...ok, name: "a".repeat(60) }).name).toBeUndefined();
    expect(validateTool({ ...ok, name: "a".repeat(61) }).name).toBeDefined();
  });
  it("description is at most 280 after trimming", () => {
    expect(validateTool({ ...ok, description: "x".repeat(280) }).description).toBeUndefined();
    expect(validateTool({ ...ok, description: "x".repeat(281) }).description).toBeDefined();
    expect(validateTool({ ...ok, description: `  ${"x".repeat(280)}  ` }).description).toBeUndefined();
  });
  it("category and condition must come from the constants", () => {
    expect(validateTool({ ...ok, category: "" }).category).toBeDefined();
    expect(validateTool({ ...ok, category: "toys" }).category).toBeDefined();
    expect(validateTool({ ...ok, condition: "mint" }).condition).toBeDefined();
    expect(validateTool({ ...ok, condition: "" }).condition).toBeDefined();
    expect(validateTool({ ...ok, category: "power_tools", condition: "worn" })).toEqual({});
  });
  it("reports every bad field at once", () => {
    const errors = validateTool({ name: "", category: "x", condition: "y", description: "z".repeat(300), deposit: "0" });
    expect(Object.keys(errors).sort()).toEqual(["category", "condition", "deposit", "description", "name"]);
    expect(hasErrors(errors)).toBe(true);
  });
});

describe("deposit", () => {
  const base = { name: "Drill", category: "power_tools", condition: "good", description: "" };
  it("0.001 to 2 SOL is fine; outside, empty or not a number is an error", () => {
    for (const deposit of ["0.05", "0.001", "2", " 1.5 "]) expect(validateTool({ ...base, deposit }).deposit, deposit).toBeUndefined();
    for (const deposit of ["0", "0.0009", "2.5", "", "abc", "-1", "1e3", "0.1234567891"]) {
      expect(validateTool({ ...base, deposit }).deposit, deposit).toBe("Use 0.001 to 2 SOL.");
    }
  });
  it("SOL text to lamports, exactly, up to 9 decimals", () => {
    expect(solToLamports("0.05")).toBe(50_000_000);
    expect(solToLamports("1")).toBe(1_000_000_000);
    expect(solToLamports(".5")).toBe(500_000_000);
    expect(solToLamports("0.123456789")).toBe(123_456_789);
    expect(solToLamports("0.1234567891")).toBeNull();
    expect(solToLamports("1,5")).toBeNull();
  });
  it("lamports back to SOL text for the edit form", () => {
    expect(lamportsToSolText(50_000_000)).toBe("0.05");
    expect(lamportsToSolText(1_000_000_000)).toBe("1");
    expect(lamportsToSolText(123_456_789)).toBe("0.123456789");
  });
});
