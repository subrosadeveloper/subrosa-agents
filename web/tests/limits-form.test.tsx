import { describe, it, expect } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import { mocks, renderAt } from "./util";
import { checkLimit } from "../src/limits";

describe("R5 limits form", () => {
  it("pure checks follow D7 and the 10 USD minimum", () => {
    expect(checkLimit("order", "9.99")).toMatch(/minimum/);
    expect(checkLimit("order", "10")).toBeNull();
    expect(checkLimit("order", "2500")).toBeNull();
    expect(checkLimit("order", "2500.01")).toMatch(/cap/);
    expect(checkLimit("gross", "25000")).toBeNull();
    expect(checkLimit("gross", "25001")).toMatch(/cap/);
    expect(checkLimit("gross", "abc")).toMatch(/number/);
  });
  it("the form refuses out-of-range values and disables save", () => {
    renderAt("/mandate", mocks.connected);
    const save = screen.getByRole("button", { name: "Save mandate" });
    expect(save).toBeEnabled();
    fireEvent.change(screen.getByLabelText(/Per order/), { target: { value: "2600" } });
    expect(screen.getByText(/launch cap is 2,500/)).toBeInTheDocument();
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Per order/), { target: { value: "5" } });
    expect(screen.getByText(/minimum is 10/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Per order/), { target: { value: "100" } });
    fireEvent.change(screen.getByLabelText(/Gross exposure/), { target: { value: "30000" } });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Gross exposure/), { target: { value: "25000" } });
    expect(save).toBeEnabled();
  });
  it("template bounds mirror the parser", () => {
    renderAt("/mandate", mocks.connected);
    fireEvent.change(screen.getByLabelText(/Hedge ratio/), { target: { value: "0.1" } });
    expect(screen.getByText("Use a value from 0.25 to 1.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Drop from high/), { target: { value: "60" } });
    expect(screen.getByText("Use a value from 3 to 50.")).toBeInTheDocument();
  });
});
